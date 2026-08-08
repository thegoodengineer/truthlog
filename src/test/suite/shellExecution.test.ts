import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';

describe('TruthLog shell execution capture (checkpoint)', () => {
  it('captures a non-zero exit code from a real "node -e process.exit(1)" run', async function () {
    this.timeout(30000);

    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension "abhijeet.truthlog" was not found');
    if (!ext.isActive) {
      await ext.activate();
    }

    console.log('STEP: creating terminal');
    const terminal = vscode.window.createTerminal({ name: 'truthlog-checkpoint' });

    try {
      console.log('STEP: waiting for shell integration');
      const shellIntegration = await waitForShellIntegration(terminal, 15000);
      assert.ok(
        shellIntegration,
        'terminal.shellIntegration never became available - is terminal.integrated.shellIntegration.enabled on?'
      );
      console.log('STEP: shell integration acquired');

      const endEventPromise = new Promise<vscode.TerminalShellExecutionEndEvent>((resolve) => {
        const disposable = vscode.window.onDidEndTerminalShellExecution((e) => {
          console.log('STEP: onDidEndTerminalShellExecution fired for some terminal, matches ours:', e.terminal === terminal);
          if (e.terminal === terminal) {
            disposable.dispose();
            resolve(e);
          }
        });
      });
      const startEventPromise = new Promise<void>((resolve) => {
        const disposable = vscode.window.onDidStartTerminalShellExecution((e) => {
          if (e.terminal === terminal) {
            console.log('STEP: onDidStartTerminalShellExecution fired, commandLine=', JSON.stringify(e.execution.commandLine.value));
            disposable.dispose();
            resolve();
          }
        });
      });

      console.log('STEP: calling shellIntegration.executeCommand');
      const execution = shellIntegration.executeCommand('node -e "process.exit(1)"');
      console.log('RAW commandLine.value:', JSON.stringify(execution.commandLine.value));

      console.log('STEP: awaiting start event (10s cap)');
      await Promise.race([startEventPromise, new Promise((r) => setTimeout(r, 10000))]);

      console.log('STEP: awaiting end event (20s cap)');
      const endEvent = await Promise.race([
        endEventPromise,
        new Promise<undefined>((r) => setTimeout(() => r(undefined), 20000)),
      ]);

      console.log('STEP: awaits resolved, endEvent defined:', endEvent !== undefined);
      assert.ok(endEvent, 'onDidEndTerminalShellExecution never fired within 20s');

      console.log('RAW onDidEndTerminalShellExecution.exitCode:', endEvent.exitCode);

      assert.strictEqual(endEvent.exitCode, 1, `expected exitCode 1, got ${String(endEvent.exitCode)}`);
    } catch (err) {
      console.error('TEST THREW:', err);
      throw err;
    } finally {
      terminal.dispose();
    }
  });
});

function waitForShellIntegration(
  terminal: vscode.Terminal,
  timeoutMs: number
): Promise<vscode.TerminalShellIntegration | undefined> {
  if (terminal.shellIntegration) {
    return Promise.resolve(terminal.shellIntegration);
  }
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      disposable.dispose();
      resolve(undefined);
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
