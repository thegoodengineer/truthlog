import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';
import type { Execution } from '../../types';

const FAILING_TEST_FIXTURE = path.resolve(__dirname, '..', 'fixtures', 'failing.test.js');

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

/**
 * Runs a command and waits for TruthLog's store to actually record it,
 * rather than for the raw onDidEndTerminalShellExecution event.
 *
 * Those are not the same moment: recorder.ts's END handler still has to
 * finish waiting on entry.readDone (bounded, but not zero) before it calls
 * store.add(), and this suite's own listener for the raw event is registered
 * after recorder.ts's, so it always resolves first regardless. Checking
 * api.store.getAll() immediately after the raw event resolves was a latent
 * race this file had from the start; it happened to resolve in the store's
 * favor often enough not to notice until the bounded-wait timing changed
 * enough to expose it consistently. Every assertion below now reads from the
 * recorded Execution (which carries exitCode itself) instead of a
 * separately-captured end event.
 */
async function runAndWaitForRecord(
  store: TruthLogTestApi['store'],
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

describe('VERIFICATION CHECKLIST', function () {
  this.timeout(120000);

  let api: TruthLogTestApi;
  let terminal: vscode.Terminal;
  let shellIntegration: vscode.TerminalShellIntegration;

  before(async () => {
    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension not found');
    api = ext.isActive ? ext.exports : await ext.activate();
    terminal = vscode.window.createTerminal({ name: 'truthlog-checklist' });
    shellIntegration = await waitForShellIntegration(terminal, 20000);
  });

  after(() => {
    terminal.dispose();
  });

  it('echo hello -> exit 0', async () => {
    const recorded = await runAndWaitForRecord(api.store, shellIntegration, 'echo hello');
    console.log('RAW echo hello exitCode:', recorded.exitCode);
    assert.strictEqual(recorded.exitCode, 0);
  });

  it('node -e "process.exit(1)" -> exit 1', async () => {
    const recorded = await runAndWaitForRecord(
      api.store,
      shellIntegration,
      'node -e "process.exit(1)"'
    );
    console.log('RAW process.exit(1) exitCode:', recorded.exitCode);
    assert.strictEqual(recorded.exitCode, 1);
  });

  it('a real failing test suite -> non-zero exit, output contains failure text', async () => {
    // node's built-in test runner, no extra dependency needed.
    const recorded = await runAndWaitForRecord(
      api.store,
      shellIntegration,
      `node --test "${FAILING_TEST_FIXTURE}"`
    );
    console.log('RAW failing test suite exitCode:', recorded.exitCode);
    assert.notStrictEqual(recorded.exitCode, 0);
    console.log('RAW failing test suite output snippet:', recorded.output.slice(0, 500));
    assert.ok(
      /fail/i.test(recorded.output),
      'expected captured output to contain failure text from the test runner'
    );
  });

  it('a long-running command -> duration recorded correctly', async function () {
    this.timeout(15000);
    const recorded = await runAndWaitForRecord(
      api.store,
      shellIntegration,
      'node -e "setTimeout(() => process.exit(0), 3000)"'
    );
    console.log('RAW long-running exitCode:', recorded.exitCode);
    assert.strictEqual(recorded.exitCode, 0);
    assert.ok(recorded.endedAt !== undefined);
    const durationMs = recorded.endedAt! - recorded.startedAt;
    console.log('RAW recorded duration ms:', durationMs);
    assert.ok(durationMs >= 2500, `expected recorded duration >= ~3000ms, got ${durationMs}`);
  });

  it('output over 100KB (default maxOutputBytes) -> truncated, no crash', async function () {
    this.timeout(30000);
    const config = vscode.workspace.getConfiguration('truthlog');
    const configuredMax = config.get<number>('maxOutputBytes', 102400);
    assert.strictEqual(configuredMax, 102400, 'this test assumes the default maxOutputBytes');

    const recorded = await runAndWaitForRecord(
      api.store,
      shellIntegration,
      `node -e "process.stdout.write('y'.repeat(150000))"`
    );
    console.log('RAW >100KB command exitCode:', recorded.exitCode);
    assert.strictEqual(recorded.exitCode, 0);
    const byteLength = Buffer.byteLength(recorded.output, 'utf8');
    console.log('RAW recorded output byteLength:', byteLength, 'truncated:', recorded.truncated);
    assert.ok(recorded.truncated, 'expected truncated flag to be set');
    assert.ok(byteLength <= 102400, `expected output capped at 102400 bytes, got ${byteLength}`);
  });

  it('reload window -> history persists (simulated via fresh store against same workspaceState)', async () => {
    await runAndWaitForRecord(api.store, shellIntegration, 'echo reload-check');
    const before = api.store.getAll().length;

    // Persistence is debounced, so the write is queued rather than done on the
    // command's own path. What survives a reload is unchanged; when it lands is.
    // flush() is what dispose() runs when the window closes, so awaiting it here
    // is the same guarantee a real reload gets, without a sleep.
    await api.store.flush();

    const raw = api.context.workspaceState.get<unknown[]>('truthlog.executions');
    console.log('RAW workspaceState entry count before reload:', raw?.length);
    assert.ok(raw && raw.length === before);

    // ExecutionStore's constructor is exactly what activate() calls on the
    // next window load; constructing a fresh one against the same
    // ExtensionContext is what "reload" actually does to this data.
    const { ExecutionStore } = await import('../../store');
    const reloaded = new ExecutionStore(api.context);
    console.log('RAW reloaded store entry count:', reloaded.getAll().length);
    assert.strictEqual(reloaded.getAll().length, before);
  });
});
