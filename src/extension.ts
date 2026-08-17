import * as vscode from 'vscode';
import { createRecorder } from './recorder';
import { ExecutionStore } from './store';
import { TruthLogTreeProvider } from './treeProvider';
import type { Execution } from './types';

let outputChannel: vscode.OutputChannel | undefined;
const logLines: string[] = [];

function log(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`;
  logLines.push(line);
  outputChannel?.appendLine(line);
}

const OUTPUT_VIEWER_SCHEME = 'truthlog-output';

/**
 * Returned from activate() so integration tests can observe internal state
 * without needing a way to read back OutputChannel contents (VS Code has no
 * public API for that). Not used by end users.
 */
export interface TruthLogTestApi {
  getLogLines(): readonly string[];
  store: ExecutionStore;
  treeProvider: TruthLogTreeProvider;
  /** Exposed only so integration tests can verify persistence directly. */
  context: vscode.ExtensionContext;
}

const SHELL_INTEGRATION_NOTIFIED_KEY = 'truthlog.shellIntegrationNotified';

/**
 * TruthLog cannot record anything without shell integration. Warn once
 * (persisted so it doesn't nag every activation) rather than silently
 * recording nothing, per the spec's "do not silently record garbage" rule.
 */
function checkShellIntegrationEnabled(context: vscode.ExtensionContext): void {
  const enabled = vscode.workspace
    .getConfiguration('terminal.integrated.shellIntegration')
    .get<boolean>('enabled', true);

  if (enabled) {
    return;
  }

  log('WARNING terminal.integrated.shellIntegration.enabled is false; TruthLog cannot record anything.');

  if (context.globalState.get<boolean>(SHELL_INTEGRATION_NOTIFIED_KEY, false)) {
    return;
  }
  void context.globalState.update(SHELL_INTEGRATION_NOTIFIED_KEY, true);

  void vscode.window
    .showWarningMessage(
      'TruthLog cannot record terminal commands because shell integration is disabled. ' +
        'TruthLog only works with terminal.integrated.shellIntegration.enabled turned on.',
      'Enable Shell Integration'
    )
    .then((choice) => {
      if (choice === 'Enable Shell Integration') {
        void vscode.workspace
          .getConfiguration('terminal.integrated.shellIntegration')
          .update('enabled', true, vscode.ConfigurationTarget.Global);
      }
    });
}

function isShellIntegrationGloballyEnabled(): boolean {
  return vscode.workspace
    .getConfiguration('terminal.integrated.shellIntegration')
    .get<boolean>('enabled', true);
}

/**
 * The global enabled/disabled setting isn't the whole story: VS Code's shell
 * integration is documented as out of scope for cmd.exe specifically (it has
 * no way to surface a previous command's exit code to the prompt at all), so
 * a terminal can have the setting ON and still never activate integration.
 * Watches newly-opened terminals and warns once per window session if shell
 * integration never shows up for one, naming cmd.exe explicitly when that's
 * the detected cause instead of leaving the user to guess why the sidebar
 * stays empty.
 */
function watchForMissingShellIntegration(): vscode.Disposable[] {
  const pendingChecks = new Map<vscode.Terminal, ReturnType<typeof setTimeout>>();
  let warnedThisSession = false;

  function clearPending(terminal: vscode.Terminal): void {
    const timeout = pendingChecks.get(terminal);
    if (timeout) {
      clearTimeout(timeout);
      pendingChecks.delete(terminal);
    }
  }

  const openSub = vscode.window.onDidOpenTerminal((terminal: vscode.Terminal) => {
    if (!isShellIntegrationGloballyEnabled() || terminal.shellIntegration) {
      return; // already covered by the global warning, or already active
    }
    const timeout = setTimeout(() => {
      pendingChecks.delete(terminal);
      if (terminal.shellIntegration) {
        return; // became available just before the check ran
      }
      const shellType = terminal.state.shell;
      log(
        `WARNING shell integration did not activate for terminal "${terminal.name}" ` +
          `(detected shell: ${shellType ?? 'unknown'}); TruthLog cannot record commands run in it.`
      );
      if (warnedThisSession) {
        return;
      }
      warnedThisSession = true;
      const message =
        shellType === 'cmd'
          ? "TruthLog can't record commands in this terminal: VS Code's shell integration does not " +
            'support cmd.exe. Open a new terminal with PowerShell, bash, zsh, or fish instead.'
          : "TruthLog can't record commands in this terminal - shell integration never activated " +
            `(detected shell: ${shellType ?? 'unknown'}). Try a different terminal profile.`;
      void vscode.window.showWarningMessage(message);
    }, 5000);
    pendingChecks.set(terminal, timeout);
  });

  const changeSub = vscode.window.onDidChangeTerminalShellIntegration(
    (e: vscode.TerminalShellIntegrationChangeEvent) => clearPending(e.terminal)
  );
  const closeSub = vscode.window.onDidCloseTerminal((terminal: vscode.Terminal) => clearPending(terminal));

  // Disposing the subscriptions stops new checks being scheduled but says
  // nothing about the ones already in flight: a timer armed seconds before
  // deactivation would still fire, log against a torn-down channel and pop a
  // warning about an extension that is no longer running. Cancel them.
  const pendingCleanup = new vscode.Disposable(() => {
    for (const timeout of pendingChecks.values()) {
      clearTimeout(timeout);
    }
    pendingChecks.clear();
  });

  return [openSub, changeSub, closeSub, pendingCleanup];
}

function formatDurationLong(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  return `${(ms / 1000).toFixed(2)}s`;
}

function idFromUri(uri: vscode.Uri): string {
  return uri.path.replace(/^\/+/, '').replace(/\.log$/, '');
}

function uriForExecution(id: string): vscode.Uri {
  return vscode.Uri.parse(`${OUTPUT_VIEWER_SCHEME}:/${id}.log`);
}

/**
 * Backs the "click to open output" viewer. Uses FileSystemProvider registered
 * with { isReadonly: true } rather than TextDocumentContentProvider: the
 * latter is documented as producing a "readonly TextDocument", but an
 * integration test proved TextEditor.edit() still succeeds against it (the
 * readonly guarantee there is weaker than it sounds). A readonly
 * FileSystemProvider sets FilePermission.Readonly at the model level, which
 * genuinely rejects edits - verified the same way, by trying to edit one.
 */
class OutputFileSystemProvider implements vscode.FileSystemProvider {
  private readonly _onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this._onDidChangeFile.event;

  /**
   * Ids this provider has actually served content for, which is the set that
   * can have a stale document open against it. Bounded: an id is dropped as
   * soon as it leaves the store, and while it is in the store it is bounded by
   * truthlog.maxEntries.
   */
  private readonly served = new Set<string>();

  constructor(private readonly store: ExecutionStore) {}

  /**
   * A recorded execution never changes once stored, so the only content change
   * that can happen is an entry leaving history, via Clear History or the
   * maxEntries trim. Without firing here, VS Code has no reason to call
   * readFile again and an open tab keeps showing an execution that is gone.
   *
   * Fires Changed rather than Deleted on purpose: readFile already answers for
   * a missing id with "no longer in history", so the tab re-reads and says so,
   * which is more useful than having the editor yanked out from under someone
   * who was reading it. It also keeps this honest in the way the rest of the
   * codebase is, by explaining the absence instead of just presenting stale
   * content as current.
   */
  refreshRemoved(): void {
    const events: vscode.FileChangeEvent[] = [];
    for (const id of this.served) {
      if (this.store.getById(id) === undefined) {
        events.push({ type: vscode.FileChangeType.Changed, uri: uriForExecution(id) });
        this.served.delete(id);
      }
    }
    if (events.length > 0) {
      this._onDidChangeFile.fire(events);
    }
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  stat(uri: vscode.Uri): vscode.FileStat {
    const content = this.readFile(uri);
    return {
      type: vscode.FileType.File,
      ctime: 0,
      mtime: 0,
      size: content.byteLength,
      permissions: vscode.FilePermission.Readonly,
    };
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }

  createDirectory(): void {
    throw vscode.FileSystemError.NoPermissions('TruthLog output is read-only');
  }

  readFile(uri: vscode.Uri): Uint8Array {
    const id = idFromUri(uri);
    this.served.add(id);
    const execution = this.store.getById(id);
    const text = execution
      ? renderOutputDocument(execution)
      : `TruthLog: execution "${id}" is no longer in history (history was cleared or trimmed).`;
    return Buffer.from(text, 'utf8');
  }

  writeFile(): void {
    throw vscode.FileSystemError.NoPermissions('TruthLog output is read-only');
  }

  delete(): void {
    throw vscode.FileSystemError.NoPermissions('TruthLog output is read-only');
  }

  rename(): void {
    throw vscode.FileSystemError.NoPermissions('TruthLog output is read-only');
  }
}

function renderOutputDocument(execution: Execution): string {
  const exitText = execution.exitCode === undefined ? 'unknown' : String(execution.exitCode);
  const durationText =
    execution.endedAt !== undefined
      ? formatDurationLong(execution.endedAt - execution.startedAt)
      : 'unknown (still running?)';
  const header = [
    `$ ${execution.command}`,
    `cwd:         ${execution.cwd ?? 'unknown'}`,
    `exit code:   ${exitText}`,
    `started:     ${new Date(execution.startedAt).toLocaleString()}`,
    `duration:    ${durationText}`,
    `truncated:   ${execution.truncated ? `yes (capped at truthlog.maxOutputBytes)` : 'no'}`,
    '─'.repeat(60),
  ].join('\n');
  return `${header}\n${execution.output}`;
}

/**
 * Wraps renderOutputDocument()'s existing header+output formatting in a
 * fenced code block, so pasting it into a chat with an AI agent (the
 * motivating use case: pasting back the ground truth to correct a false
 * claim) renders as a single readable block instead of losing its layout to
 * markdown reflow.
 */
function renderAsMarkdown(execution: Execution): string {
  return '```\n' + renderOutputDocument(execution) + '\n```';
}

function executionIdFromCommandArg(arg: unknown): string | undefined {
  if (typeof arg === 'string') {
    return arg;
  }
  if (typeof arg === 'object' && arg !== null && typeof (arg as { id?: unknown }).id === 'string') {
    return (arg as { id: string }).id;
  }
  return undefined;
}

export function activate(context: vscode.ExtensionContext): TruthLogTestApi {
  outputChannel = vscode.window.createOutputChannel('TruthLog');
  context.subscriptions.push(outputChannel);

  log('TruthLog activated');

  checkShellIntegrationEnabled(context);
  context.subscriptions.push(...watchForMissingShellIntegration());

  const store = new ExecutionStore(context, log);
  const treeProvider = new TruthLogTreeProvider(store);

  const treeView = vscode.window.createTreeView('truthlog.history', {
    treeDataProvider: treeProvider,
  });
  context.subscriptions.push(treeView);

  // Read-only virtual filesystem backing the "click to open output" view.
  const outputProvider = new OutputFileSystemProvider(store);
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(OUTPUT_VIEWER_SCHEME, outputProvider, {
      isReadonly: true,
    })
  );
  // Clearing or trimming history has to reach any tab already open on an entry
  // that just disappeared, or it keeps rendering content that is no longer
  // there to back it.
  context.subscriptions.push(store.onDidChange(() => outputProvider.refreshRemoved()));

  context.subscriptions.push(
    vscode.commands.registerCommand('truthlog.openOutput', async (id: unknown) => {
      if (typeof id !== 'string') {
        log(`WARNING truthlog.openOutput called without a valid id: ${JSON.stringify(id)}`);
        return;
      }
      const uri = uriForExecution(id);
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: true });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('truthlog.copyAsMarkdown', async (arg: unknown) => {
      const id = executionIdFromCommandArg(arg);
      if (id === undefined) {
        log(`WARNING truthlog.copyAsMarkdown called without a valid execution: ${JSON.stringify(arg)}`);
        return;
      }
      const execution = store.getById(id);
      if (!execution) {
        log(`WARNING truthlog.copyAsMarkdown: execution "${id}" is no longer in history.`);
        void vscode.window.showWarningMessage(
          'TruthLog: that execution is no longer in history (it was cleared or trimmed).'
        );
        return;
      }
      await vscode.env.clipboard.writeText(renderAsMarkdown(execution));
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('truthlog.clear', () => {
      store.clear();
      log('History cleared via truthlog.clear');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('truthlog.toggleFailuresOnly', () => {
      treeProvider.toggleFailuresOnly();
      log(`Failures-only filter set to ${treeProvider.isFailuresOnly()}`);
    })
  );

  const recorderSubs = createRecorder({
    onExecutionRecorded: (execution: Execution) => {
      store.add(execution);
      log(
        `END command=${JSON.stringify(execution.command)} exitCode=${
          execution.exitCode === undefined ? 'unknown' : execution.exitCode
        } durationMs=${execution.endedAt !== undefined ? execution.endedAt - execution.startedAt : 'n/a'} truncated=${execution.truncated}`
      );
    },
  });
  context.subscriptions.push(...recorderSubs);

  return {
    getLogLines: () => logLines.slice(),
    store,
    treeProvider,
    context,
  };
}

export function deactivate(): void {
  outputChannel = undefined;
}
