import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';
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

async function waitForStart(terminal: vscode.Terminal, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      sub.dispose();
      reject(new Error('START event never fired'));
    }, timeoutMs);
    const sub = vscode.window.onDidStartTerminalShellExecution((e) => {
      if (e.terminal === terminal) {
        clearTimeout(timeout);
        sub.dispose();
        resolve();
      }
    });
  });
}

async function waitForRecord(
  api: TruthLogTestApi,
  marker: string,
  timeoutMs: number
): Promise<Execution | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = api.store.getAll().find((e) => e.command.includes(marker));
    if (found) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return undefined;
}

/**
 * Closing a terminal while a command is still running fires no end event. That
 * was verified against a real Extension Development Host before this fix: the
 * execution stayed in the recorder's pending map, and the command produced no
 * row at all. This suite is what keeps it from silently going back to that.
 */
describe('a command whose terminal is closed while it runs', function () {
  this.timeout(90000);

  it('is still recorded, with an unknown exit code', async () => {
    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension not found');
    const api = ext.isActive ? ext.exports : await ext.activate();

    const marker = 'truthlog-killed-terminal-marker';
    const terminal = vscode.window.createTerminal({ name: 'truthlog-killed-terminal' });
    const shellIntegration = await waitForShellIntegration(terminal, 20000);

    shellIntegration.executeCommand(
      `node -e "console.log('${marker}'); setTimeout(() => process.exit(0), 60000)"`
    );
    await waitForStart(terminal, 20000);

    // Let it print before the terminal goes away, so there is captured output
    // to keep and not merely a bare row.
    await new Promise((resolve) => setTimeout(resolve, 2000));

    terminal.dispose();

    const recorded = await waitForRecord(api, marker, 20000);
    console.log('RAW record after closing the terminal mid-command:', JSON.stringify(recorded, null, 2));

    assert.ok(
      recorded,
      'a command that was running when its terminal closed must still appear in history'
    );
    assert.strictEqual(
      recorded.exitCode,
      undefined,
      'no exit code was ever reported, so it must read as unknown rather than as a pass or a failure'
    );
    assert.ok(
      recorded.output.includes('terminal closed before this command finished'),
      `expected the record to say why it has no exit code, got: ${JSON.stringify(recorded.output)}`
    );
    assert.ok(recorded.endedAt !== undefined, 'expected an endedAt so the duration renders');
  });
});
