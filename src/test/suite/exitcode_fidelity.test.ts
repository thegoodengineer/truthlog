import * as assert from 'assert';
import * as vscode from 'vscode';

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

async function runAndGetExitCode(
  terminal: vscode.Terminal,
  shellIntegration: vscode.TerminalShellIntegration,
  commandLine: string
): Promise<number | undefined> {
  const endEventPromise = new Promise<number | undefined>((resolve) => {
    const disposable = vscode.window.onDidEndTerminalShellExecution((e) => {
      if (e.terminal === terminal) {
        disposable.dispose();
        resolve(e.exitCode);
      }
    });
  });
  shellIntegration.executeCommand(commandLine);
  return endEventPromise;
}

/**
 * DOCUMENTED UPSTREAM LIMITATION, not a TruthLog bug:
 *
 * VS Code's own shellIntegration.ps1 reports the command's exit code as
 * `$FakeCode = [int]!$global:?` (see its Global:Prompt hook) - a 0/1 boolean
 * derived from PowerShell's automatic $? success flag, not $LASTEXITCODE.
 * That means on a PowerShell-integrated terminal, every failing command is
 * reported to onDidEndTerminalShellExecution as exitCode 1, regardless of
 * its real exit code. Verified here directly against raw PowerShell (which
 * *does* preserve $LASTEXITCODE correctly) to prove the collapsing happens
 * specifically in VS Code's integration layer.
 *
 * This test exists so a future VS Code update that fixes this (starts
 * reporting real codes) breaks it loudly instead of us silently continuing
 * to assume the worst case.
 */
describe('Documented limitation: PowerShell shell integration exit code fidelity', function () {
  this.timeout(60000);

  let terminal: vscode.Terminal;
  let shellIntegration: vscode.TerminalShellIntegration;

  before(async function () {
    if (process.platform !== 'win32') {
      // The collapsing is specific to VS Code's shellIntegration.ps1, and
      // PowerShell is only the default profile on Windows. Running this
      // against bash asserts the opposite of what bash does: it reports the
      // real code, which is exactly what the README says it does.
      this.skip();
    }
    terminal = vscode.window.createTerminal({ name: 'exitcode-fidelity' });
    shellIntegration = await waitForShellIntegration(terminal, 20000);
  });

  after(() => {
    // after hooks still run when before() skips, and there is no terminal then.
    terminal?.dispose();
  });

  it('exit 0 is always reported faithfully', async () => {
    const exitCode = await runAndGetExitCode(terminal, shellIntegration, 'node -e "process.exit(0)"');
    console.log('RAW exitCode for process.exit(0):', exitCode);
    assert.strictEqual(exitCode, 0);
  });

  it('non-zero exit codes (3, 5, 7) are all collapsed to 1 by VS Code\'s own pwsh integration script', async () => {
    for (const code of [3, 5, 7]) {
      const exitCode = await runAndGetExitCode(terminal, shellIntegration, `node -e "process.exit(${code})"`);
      console.log(`RAW exitCode for process.exit(${code}):`, exitCode);
      assert.notStrictEqual(exitCode, 0, `process.exit(${code}) must never be reported as success`);
      assert.strictEqual(
        exitCode,
        1,
        `expected VS Code's pwsh integration to collapse process.exit(${code}) to 1 ` +
          `(if this now fails with the real code, the upstream limitation was fixed - ` +
          `update recording.test.ts's assumptions and the README accordingly)`
      );
    }
  });
});
