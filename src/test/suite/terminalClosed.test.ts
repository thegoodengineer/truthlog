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

  /**
   * Regression test for the bug where appendCapped's `entry.truncated` guard
   * also silently swallowed TruthLog's own "terminal closed" diagnostic note
   * once a command's real output had already hit truthlog.maxOutputBytes.
   * With a tiny byte cap, the marker output alone exceeds the budget, so
   * entry.truncated is already true by the time the terminal closes - exactly
   * the condition that used to drop the note.
   *
   * Note: there is no regression test here for the equivalent read-error path
   * in drain()'s catch block (also fixed to use appendNote). Triggering a
   * genuine execution.read() failure requires the terminal's underlying
   * stream to error out mid-read, which isn't something this test harness can
   * force from outside VS Code's shell integration implementation - the fix
   * there is the same one-line change (appendCapped -> appendNote) covered by
   * inspection and by this test proving appendNote itself bypasses the guard.
   */
  it('still records the "terminal closed" note even when output was already truncated', async () => {
    const config = vscode.workspace.getConfiguration('truthlog');
    const original = config.get<number>('maxOutputBytes');
    let terminal: vscode.Terminal | undefined;
    try {
      // Small enough that the marker line alone overruns it, so entry.truncated
      // is already true well before the terminal closes.
      await config.update('maxOutputBytes', 16, vscode.ConfigurationTarget.Global);

      const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
      assert.ok(ext, 'extension not found');
      const api = ext.isActive ? ext.exports : await ext.activate();

      const marker = 'truthlog-truncated-then-closed-marker';
      terminal = vscode.window.createTerminal({ name: 'truthlog-truncated-then-closed' });
      const shellIntegration = await waitForShellIntegration(terminal, 20000);

      shellIntegration.executeCommand(
        `node -e "console.log('${marker}'); setTimeout(() => process.exit(0), 60000)"`
      );
      await waitForStart(terminal, 20000);

      // Let drain() consume the marker output and hit the tiny byte cap
      // before the terminal goes away.
      await new Promise((resolve) => setTimeout(resolve, 2000));

      terminal.dispose();

      const recorded = await waitForRecord(api, marker, 20000);
      console.log(
        'RAW record after closing a truncated terminal mid-command:',
        JSON.stringify(recorded, null, 2)
      );

      assert.ok(recorded, 'a truncated command whose terminal closed must still appear in history');
      assert.strictEqual(
        recorded.truncated,
        true,
        'sanity check: the tiny maxOutputBytes cap should have truncated the marker output itself'
      );
      assert.ok(
        recorded.output.includes('terminal closed before this command finished'),
        `expected the close note to survive truncation, got: ${JSON.stringify(recorded.output)}`
      );
    } finally {
      terminal?.dispose();
      await config.update('maxOutputBytes', original, vscode.ConfigurationTarget.Global);
    }
  });
});
