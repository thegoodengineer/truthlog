import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';

/**
 * Real-world case that motivated this: VS Code's shell integration is
 * documented as out of scope for cmd.exe (no way to surface a previous
 * command's exit code to the prompt at all), so a cmd.exe terminal never
 * fires onDidStartTerminalShellExecution/onDidEndTerminalShellExecution even
 * with terminal.integrated.shellIntegration.enabled = true. TruthLog should
 * notice and say so instead of leaving the sidebar silently empty.
 */
describe('cmd.exe shell integration detection', function () {
  this.timeout(20000);

  it('warns once shell integration never activates for a real cmd.exe terminal', async function () {
    if (process.platform !== 'win32') {
      // There is no cmd.exe to open elsewhere: the terminal falls back to the
      // platform default, shell integration activates normally, and the
      // absence of a warning says nothing about the detection this covers.
      this.skip();
    }

    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension not found');
    const api = ext.isActive ? ext.exports : await ext.activate();

    const before = api.getLogLines().length;

    const terminal = vscode.window.createTerminal({ name: 'truthlog-cmdexe-test', shellPath: 'cmd.exe' });
    try {
      // The watcher's own timeout is 5s; wait past it.
      await new Promise((resolve) => setTimeout(resolve, 7000));

      const newLines = api.getLogLines().slice(before);
      console.log('RAW new log lines after opening a cmd.exe terminal:', JSON.stringify(newLines, null, 2));

      assert.ok(
        newLines.some((l) => l.includes('shell integration did not activate')),
        `expected a "shell integration did not activate" warning, got: ${JSON.stringify(newLines)}`
      );
      assert.ok(
        newLines.some((l) => l.toLowerCase().includes('cmd')),
        `expected the detected shell to be identified as cmd, got: ${JSON.stringify(newLines)}`
      );
    } finally {
      terminal.dispose();
    }
  });
});
