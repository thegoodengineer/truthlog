import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';
import { ExecutionStore } from '../../store';
import type { Execution } from '../../types';

async function waitForShellIntegration(
  terminal: vscode.Terminal,
  timeoutMs: number
): Promise<vscode.TerminalShellIntegration> {
  if (terminal.shellIntegration) {
    return terminal.shellIntegration;
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      disposable.dispose();
      reject(new Error('shell integration never became available'));
    }, timeoutMs);
    const disposable = vscode.window.onDidChangeTerminalShellIntegration((e) => {
      if (e.terminal === terminal) {
        clearTimeout(timeout);
        disposable.dispose();
        resolve(e.shellIntegration);
      }
    });
  });
}

/** Runs a command on the shared terminal and waits for the store to record it. */
async function runAndWaitForRecord(
  store: ExecutionStore,
  shellIntegration: vscode.TerminalShellIntegration,
  commandLine: string,
  timeoutMs = 30000
): Promise<Execution> {
  const recorded = new Promise<Execution>((resolve, reject) => {
    const timeout = setTimeout(() => {
      disposable.dispose();
      reject(new Error(`timed out waiting for store to record: ${commandLine}`));
    }, timeoutMs);
    const disposable = store.onDidChange(() => {
      const top = store.getAll()[0];
      if (top && top.command === commandLine) {
        clearTimeout(timeout);
        disposable.dispose();
        resolve(top);
      }
    });
  });
  shellIntegration.executeCommand(commandLine);
  return recorded;
}

describe('TruthLog recording pipeline (steps 4-9)', function () {
  this.timeout(120000);

  let api: TruthLogTestApi;
  let terminal: vscode.Terminal;
  let shellIntegration: vscode.TerminalShellIntegration;

  before(async () => {
    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension not found');
    api = ext.isActive ? ext.exports : await ext.activate();

    terminal = vscode.window.createTerminal({ name: 'truthlog-recording-tests' });
    shellIntegration = await waitForShellIntegration(terminal, 20000);
  });

  after(() => {
    terminal.dispose();
  });

  beforeEach(() => {
    api.store.clear();
  });

  it('step 4: buffers real stdout starting on the START event (not empty)', async () => {
    const marker = 'TRUTHLOG_MARKER_98765';
    const cmd = `node -e "console.log('${marker}')"`;
    const execution = await runAndWaitForRecord(api.store, shellIntegration, cmd);

    console.log('RAW captured output:', JSON.stringify(execution.output));
    console.log('RAW exitCode:', execution.exitCode);

    assert.strictEqual(execution.exitCode, 0);
    assert.ok(
      execution.output.includes(marker),
      `expected captured output to include marker, got: ${JSON.stringify(execution.output)}`
    );
  });

  it('step 5: persists to workspaceState (survives a simulated reload)', async () => {
    const cmd = 'echo persistence-check';
    const execution = await runAndWaitForRecord(api.store, shellIntegration, cmd);

    // Persistence is debounced, so the write is queued rather than done on the
    // command's own path. What survives a reload is unchanged; when it lands is.
    // flush() is what dispose() runs when the window closes, so awaiting it is
    // the same guarantee a real reload gets, without a sleep.
    await api.store.flush();

    const raw = api.context.workspaceState.get<Execution[]>('truthlog.executions');
    console.log('RAW workspaceState["truthlog.executions"]:', JSON.stringify(raw));
    assert.ok(raw && raw.length > 0, 'workspaceState did not contain any persisted executions');
    assert.strictEqual(raw[0].id, execution.id);

    // Simulate "reload window": construct a brand new store against the same
    // context, exactly what activate() does on the next window load.
    const reloadedStore = new ExecutionStore(api.context);
    const reloadedAll = reloadedStore.getAll();
    console.log('RAW reloaded store length:', reloadedAll.length);
    assert.ok(reloadedAll.some((e) => e.id === execution.id), 'reloaded store lost the execution');
  });

  it('step 5: enforces truthlog.maxEntries (cap + newest-first)', async () => {
    const config = vscode.workspace.getConfiguration('truthlog');
    const original = config.get<number>('maxEntries');
    try {
      await config.update('maxEntries', 2, vscode.ConfigurationTarget.Global);

      await runAndWaitForRecord(api.store, shellIntegration, 'echo cap-test-1');
      await runAndWaitForRecord(api.store, shellIntegration, 'echo cap-test-2');
      const third = await runAndWaitForRecord(api.store, shellIntegration, 'echo cap-test-3');

      const all = api.store.getAll();
      console.log('RAW store after cap=2, 3 commands run:', all.map((e) => e.command));
      assert.strictEqual(all.length, 2, 'store should be capped at maxEntries=2');
      assert.strictEqual(all[0].id, third.id, 'newest entry should be first');
    } finally {
      await config.update('maxEntries', original, vscode.ConfigurationTarget.Global);
    }
  });

  it('step 4/5: caps output at truthlog.maxOutputBytes and sets truncated, no crash', async () => {
    const config = vscode.workspace.getConfiguration('truthlog');
    const original = config.get<number>('maxOutputBytes');
    try {
      await config.update('maxOutputBytes', 1000, vscode.ConfigurationTarget.Global);

      const cmd = `node -e "process.stdout.write('x'.repeat(200000))"`;
      const execution = await runAndWaitForRecord(api.store, shellIntegration, cmd);

      const byteLength = Buffer.byteLength(execution.output, 'utf8');
      console.log('RAW output byteLength:', byteLength, 'truncated:', execution.truncated);

      assert.ok(execution.truncated, 'expected truncated flag to be set');
      assert.ok(byteLength <= 1000, `expected output capped to <=1000 bytes, got ${byteLength}`);
    } finally {
      await config.update('maxOutputBytes', original, vscode.ConfigurationTarget.Global);
    }
  });

  it('step 6: tree provider reflects store contents with colour-coded icons', async () => {
    const pass = await runAndWaitForRecord(api.store, shellIntegration, 'echo tree-pass');
    // NOTE: not asserting a specific non-zero code here. VS Code's own
    // shellIntegration.ps1 computes the reported exit code as
    // `[int]!$global:?` (see Global:Prompt) - a 0/1 boolean, not
    // $LASTEXITCODE. On PowerShell terminals every failing command reports
    // exitCode 1 regardless of its real code; pass/fail (0 vs non-zero) is
    // still 100% reliable, which is what TruthLog's icon colour depends on.
    // See exitcode_fidelity.test.ts for the documented investigation.
    const fail = await runAndWaitForRecord(api.store, shellIntegration, 'node -e "process.exit(3)"');

    const children = await api.treeProvider.getChildren();
    console.log('RAW tree children commands:', children?.map((e) => e.command));
    assert.ok(children);
    assert.strictEqual(children!.length, 2);
    assert.strictEqual(children![0].id, fail.id, 'newest (fail) should be first');
    assert.strictEqual(children![1].id, pass.id);

    const passItem = api.treeProvider.getTreeItem(pass);
    const failItem = api.treeProvider.getTreeItem(fail);
    const passIcon = passItem.iconPath as vscode.ThemeIcon;
    const failIcon = failItem.iconPath as vscode.ThemeIcon;
    console.log('RAW pass icon:', passIcon.id, (passIcon.color as vscode.ThemeColor)?.id);
    console.log('RAW fail icon:', failIcon.id, (failIcon.color as vscode.ThemeColor)?.id);

    assert.strictEqual(passIcon.id, 'pass');
    assert.strictEqual((passIcon.color as vscode.ThemeColor).id, 'testing.iconPassed');
    assert.strictEqual(failIcon.id, 'error');
    assert.strictEqual((failIcon.color as vscode.ThemeColor).id, 'testing.iconFailed');
    console.log('RAW pass.exitCode:', pass.exitCode, 'passItem.description:', JSON.stringify(passItem.description));
    console.log('RAW fail.exitCode:', fail.exitCode, 'failItem.description:', JSON.stringify(failItem.description));
    assert.strictEqual(pass.exitCode, 0);
    assert.notStrictEqual(fail.exitCode, 0, 'a failing command must never be reported as exit 0');
    assert.ok(String(passItem.description).includes('exit 0'));
    // Assert the description faithfully reflects whatever exitCode the API
    // actually gave us (that's TruthLog's job) rather than assuming the API
    // preserves the literal process exit code (it doesn't, on PowerShell).
    assert.ok(String(failItem.description).includes(`exit ${fail.exitCode}`));
  });

  it('step 6: unknown exit code renders the neutral/question icon', async () => {
    const unknownExecution: Execution = {
      id: 'synthetic-unknown',
      command: 'synthetic command with unknown exit code',
      cwd: undefined,
      exitCode: undefined,
      startedAt: Date.now(),
      endedAt: Date.now(),
      output: '',
      truncated: false,
    };
    const item = api.treeProvider.getTreeItem(unknownExecution);
    const icon = item.iconPath as vscode.ThemeIcon;
    console.log('RAW unknown icon:', icon.id, (icon.color as vscode.ThemeColor)?.id);
    assert.strictEqual(icon.id, 'question');
    assert.strictEqual((icon.color as vscode.ThemeColor).id, 'testing.iconQueued');
    assert.ok(String(item.description).includes('unknown'));
  });

  it('step 7: clicking (truthlog.openOutput) opens a read-only editor with full raw output', async () => {
    const marker = 'TRUTHLOG_OPEN_OUTPUT_MARKER';
    const execution = await runAndWaitForRecord(
      api.store,
      shellIntegration,
      `node -e "console.log('${marker}')"`
    );

    await vscode.commands.executeCommand('truthlog.openOutput', execution.id);
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'expected an active editor after truthlog.openOutput');

    const text = editor!.document.getText();
    console.log('RAW opened document text:', JSON.stringify(text));
    assert.ok(text.includes(execution.command), 'document should show the command');
    assert.ok(text.includes(marker), 'document should show the full raw output');

    // NOTE: TextEditor.edit() is NOT a valid way to test read-only-ness -
    // verified empirically that it succeeds regardless of scheme/readonly
    // status (tried against both TextDocumentContentProvider and a
    // FileSystemProvider registered with isReadonly:true; same result both
    // times). It's an extension-authorized buffer mutation API, not gated
    // by the same check as human keystrokes or Save. The real, documented
    // read-only signal VS Code itself keys off is FileStat.permissions.
    const stat = await vscode.workspace.fs.stat(editor!.document.uri);
    console.log('RAW stat.permissions:', stat.permissions, '(FilePermission.Readonly =', vscode.FilePermission.Readonly, ')');
    assert.strictEqual(stat.permissions, vscode.FilePermission.Readonly, 'backing file should report FilePermission.Readonly');

    try {
      await vscode.workspace.fs.writeFile(editor!.document.uri, Buffer.from('nope'));
      assert.fail('writing to the backing read-only filesystem should have been rejected');
    } catch (err) {
      console.log('RAW writeFile rejection:', String(err));
    }
  });

  it('step 7b: truthlog.copyAsMarkdown copies command, exit code, and output as a fenced block', async () => {
    const marker = 'TRUTHLOG_COPY_AS_MARKDOWN_MARKER';
    const execution = await runAndWaitForRecord(
      api.store,
      shellIntegration,
      `node -e "console.log('${marker}')"`
    );

    // Real invocations come from the tree's right-click context menu, which
    // VS Code invokes with the whole selected Execution element (not just
    // its id) as the command argument - unlike truthlog.openOutput, which is
    // wired to a manually-specified id via item.command.arguments.
    await vscode.commands.executeCommand('truthlog.copyAsMarkdown', execution);

    const clipboardText = await vscode.env.clipboard.readText();
    console.log('RAW clipboard text after truthlog.copyAsMarkdown:', JSON.stringify(clipboardText));

    assert.ok(clipboardText.startsWith('```\n'), 'expected the copied text to be a fenced markdown code block');
    assert.ok(clipboardText.trim().endsWith('```'), 'expected the fenced code block to be closed');
    assert.ok(clipboardText.includes(execution.command), 'expected the copied text to include the command');
    assert.ok(clipboardText.includes('exit code:   0'), 'expected the copied text to include the exit code');
    assert.ok(clipboardText.includes(marker), 'expected the copied text to include the raw output');
  });

  it('step 7c: truthlog.copyAsMarkdown also accepts a bare execution id', async () => {
    const execution = await runAndWaitForRecord(api.store, shellIntegration, 'echo copy-by-id');
    await vscode.env.clipboard.writeText(''); // reset so a stale value can't produce a false pass

    await vscode.commands.executeCommand('truthlog.copyAsMarkdown', execution.id);

    const clipboardText = await vscode.env.clipboard.readText();
    assert.ok(
      clipboardText.includes('echo copy-by-id'),
      `expected copying by bare id to copy the right execution, got: ${JSON.stringify(clipboardText)}`
    );
  });

  it('step 8: truthlog.toggleFailuresOnly filters the tree to non-zero exits', async () => {
    const pass = await runAndWaitForRecord(api.store, shellIntegration, 'echo filter-pass');
    const fail = await runAndWaitForRecord(api.store, shellIntegration, 'node -e "process.exit(2)"');
    void pass;

    assert.strictEqual(api.treeProvider.isFailuresOnly(), false);
    await vscode.commands.executeCommand('truthlog.toggleFailuresOnly');
    assert.strictEqual(api.treeProvider.isFailuresOnly(), true);

    const filtered = await api.treeProvider.getChildren();
    console.log('RAW filtered children:', filtered?.map((e) => ({ id: e.id, exitCode: e.exitCode })));
    assert.strictEqual(filtered!.length, 1);
    assert.strictEqual(filtered![0].id, fail.id);

    // reset for other tests
    await vscode.commands.executeCommand('truthlog.toggleFailuresOnly');
    assert.strictEqual(api.treeProvider.isFailuresOnly(), false);
  });

  it('step 8: truthlog.clear empties history', async () => {
    await runAndWaitForRecord(api.store, shellIntegration, 'echo clear-me');
    assert.ok(api.store.getAll().length > 0);

    await vscode.commands.executeCommand('truthlog.clear');

    console.log('RAW store length after truthlog.clear:', api.store.getAll().length);
    assert.strictEqual(api.store.getAll().length, 0);
    const children = await api.treeProvider.getChildren();
    assert.strictEqual(children!.length, 0);
  });
});
