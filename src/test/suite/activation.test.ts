import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';

describe('TruthLog activation', () => {
  it('activates and logs to the output channel', async () => {
    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension "abhijeet.truthlog" was not found');

    const api = ext.isActive ? ext.exports : await ext.activate();
    assert.ok(api, 'activate() did not return a test API');

    const lines = api.getLogLines();
    // eslint-disable-next-line no-console
    console.log('RAW OUTPUT CHANNEL LINES:', JSON.stringify(lines, null, 2));

    assert.ok(
      lines.some((l) => l.includes('TruthLog activated')),
      `expected an activation log line, got: ${JSON.stringify(lines)}`
    );
  });
});
