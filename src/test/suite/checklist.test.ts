import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';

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

async function runAndGetEnd(
  terminal: vscode.Terminal,
  shellIntegration: vscode.TerminalShellIntegration,
  commandLine: string
): Promise<vscode.TerminalShellExecutionEndEvent> {
  const endEventPromise = new Promise<vscode.TerminalShellExecutionEndEvent>((resolve) => {
    const disposable = vscode.window.onDidEndTerminalShellExecution((e) => {
      if (e.terminal === terminal) {
        disposable.dispose();
        resolve(e);
      }
    });
  });
  shellIntegration.executeCommand(commandLine);
  return endEventPromise;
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
    const end = await runAndGetEnd(terminal, shellIntegration, 'echo hello');
    console.log('RAW echo hello exitCode:', end.exitCode);
    assert.strictEqual(end.exitCode, 0);
  });

  it('node -e "process.exit(1)" -> exit 1', async () => {
    const end = await runAndGetEnd(terminal, shellIntegration, 'node -e "process.exit(1)"');
    console.log('RAW process.exit(1) exitCode:', end.exitCode);
    assert.strictEqual(end.exitCode, 1);
  });

  it('a real failing test suite -> non-zero exit, output contains failure text', async () => {
    // node's built-in test runner, no extra dependency needed.
    const end = await runAndGetEnd(
      terminal,
      shellIntegration,
      `node --test "${FAILING_TEST_FIXTURE}"`
    );
    console.log('RAW failing test suite exitCode:', end.exitCode);
    assert.notStrictEqual(end.exitCode, 0);

    const recorded = api.store.getAll().find((e) => e.command.includes('--test'));
    assert.ok(recorded, 'expected the failing test-suite run to be recorded');
    console.log('RAW failing test suite output snippet:', recorded!.output.slice(0, 500));
    assert.ok(
      /fail/i.test(recorded!.output),
      'expected captured output to contain failure text from the test runner'
    );
  });

  it('a long-running command -> duration recorded correctly', async function () {
    this.timeout(15000);
    const before = Date.now();
    const end = await runAndGetEnd(terminal, shellIntegration, 'node -e "setTimeout(() => process.exit(0), 3000)"');
    const wallClockMs = Date.now() - before;
    console.log('RAW long-running exitCode:', end.exitCode, 'wall clock ms:', wallClockMs);
    assert.strictEqual(end.exitCode, 0);
    // wall clock around the test itself should be at least ~3s; the actual
    // per-execution duration is verified against store timestamps below.

    const recorded = api.store.getAll().find((e) => e.command.includes('setTimeout'));
    assert.ok(recorded, 'expected the long-running command to be recorded');
    assert.ok(recorded!.endedAt !== undefined);
    const durationMs = recorded!.endedAt! - recorded!.startedAt;
    console.log('RAW recorded duration ms:', durationMs);
    assert.ok(durationMs >= 2500, `expected recorded duration >= ~3000ms, got ${durationMs}`);
  });

  it('output over 100KB (default maxOutputBytes) -> truncated, no crash', async function () {
    this.timeout(30000);
    const config = vscode.workspace.getConfiguration('truthlog');
    const configuredMax = config.get<number>('maxOutputBytes', 102400);
    assert.strictEqual(configuredMax, 102400, 'this test assumes the default maxOutputBytes');

    const end = await runAndGetEnd(
      terminal,
      shellIntegration,
      `node -e "process.stdout.write('y'.repeat(150000))"`
    );
    console.log('RAW >100KB command exitCode:', end.exitCode);
    assert.strictEqual(end.exitCode, 0);

    const recorded = api.store.getAll().find((e) => e.command.includes("'y'.repeat"));
    assert.ok(recorded, 'expected the large-output command to be recorded (no crash)');
    const byteLength = Buffer.byteLength(recorded!.output, 'utf8');
    console.log('RAW recorded output byteLength:', byteLength, 'truncated:', recorded!.truncated);
    assert.ok(recorded!.truncated, 'expected truncated flag to be set');
    assert.ok(byteLength <= 102400, `expected output capped at 102400 bytes, got ${byteLength}`);
  });

  it('reload window -> history persists (simulated via fresh store against same workspaceState)', async () => {
    const end = await runAndGetEnd(terminal, shellIntegration, 'echo reload-check');
    void end;
    const before = api.store.getAll().length;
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
