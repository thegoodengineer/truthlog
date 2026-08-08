import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';

describe('VERIFICATION CHECKLIST: shell integration disabled', () => {
  it('activates without crashing and logs a warning when shellIntegration.enabled=false', async () => {
    const config = vscode.workspace.getConfiguration('terminal.integrated.shellIntegration');
    const enabled = config.get<boolean>('enabled');
    console.log('RAW terminal.integrated.shellIntegration.enabled at activation time:', enabled);
    assert.strictEqual(
      enabled,
      false,
      'this test requires the pre-seeded profile setting to already be false'
    );

    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension not found');

    // The real assertion here: activate() runs to completion and returns
    // normally instead of throwing. That IS "no crash" - if this line
    // throws or the process dies, the test (and the whole run) fails.
    const api = ext.isActive ? ext.exports : await ext.activate();
    assert.ok(api, 'activate() should return normally even with shell integration disabled');

    const lines = api.getLogLines();
    console.log('RAW log lines:', JSON.stringify(lines, null, 2));
    assert.ok(
      lines.some((l) => l.includes('shellIntegration.enabled is false')),
      `expected a warning log line about disabled shell integration, got: ${JSON.stringify(lines)}`
    );
  });
});
