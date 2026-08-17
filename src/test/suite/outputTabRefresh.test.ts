import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TruthLogTestApi } from '../../extension';
import type { Execution } from '../../types';

function syntheticExecution(marker: string): Execution {
  const startedAt = Date.now();
  return {
    id: `output-refresh-${startedAt}`,
    command: `echo ${marker}`,
    cwd: undefined,
    exitCode: 0,
    startedAt,
    endedAt: startedAt + 10,
    output: `${marker}\n`,
    truncated: false,
  };
}

async function waitForText(
  doc: vscode.TextDocument,
  needle: string,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (doc.getText().includes(needle)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return doc.getText().includes(needle);
}

describe('open output tab after the entry leaves history', function () {
  this.timeout(30000);

  it('re-reads and says the execution is gone instead of showing stale content', async () => {
    const ext = vscode.extensions.getExtension<TruthLogTestApi>('abhijeet.truthlog');
    assert.ok(ext, 'extension not found');
    const api = ext.isActive ? ext.exports : await ext.activate();

    const marker = 'truthlog-stale-tab-marker';
    const execution = syntheticExecution(marker);
    api.store.add(execution);

    const uri = vscode.Uri.parse(`truthlog-output:/${execution.id}.log`);
    const doc = await vscode.workspace.openTextDocument(uri);

    assert.ok(
      doc.getText().includes(marker),
      `expected the opened document to show the execution output, got: ${doc.getText().slice(0, 200)}`
    );

    api.store.clear();

    const refreshed = await waitForText(doc, 'no longer in history', 10000);
    console.log('RAW document text after clear:', JSON.stringify(doc.getText().slice(0, 200)));

    assert.ok(
      refreshed,
      `expected the open tab to re-read after the entry left history, still showing: ${doc
        .getText()
        .slice(0, 200)}`
    );
    assert.ok(
      !doc.getText().includes(marker),
      'the cleared execution output must not still be on screen'
    );
  });
});
