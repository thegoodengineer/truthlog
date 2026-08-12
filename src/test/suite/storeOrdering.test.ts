import * as assert from 'assert';
import * as vscode from 'vscode';
import { ExecutionStore } from '../../store';
import type { Execution } from '../../types';

/**
 * An in-memory stand-in for ExtensionContext.workspaceState, so these tests can
 * exercise the store in isolation instead of mutating the real workspace state
 * the recording suites assert against.
 */
function fakeContext(): vscode.ExtensionContext {
  const data = new Map<string, unknown>();
  const memento = {
    get: (key: string, defaultValue?: unknown) => (data.has(key) ? data.get(key) : defaultValue),
    update: async (key: string, value: unknown) => {
      data.set(key, value);
    },
    keys: () => [...data.keys()],
    setKeysForSync: () => undefined,
  };
  return { workspaceState: memento } as unknown as vscode.ExtensionContext;
}

function execution(command: string, startedAt: number): Execution {
  return {
    id: `${command}-${startedAt}`,
    command,
    cwd: undefined,
    exitCode: 0,
    startedAt,
    endedAt: startedAt + 1,
    output: '',
    truncated: false,
  };
}

describe('history ordering', () => {
  it('keeps the list newest first when records arrive out of order', () => {
    const store = new ExecutionStore(fakeContext());

    // The recorder finalizes a record only once its output has drained, so a
    // slow-draining older command can be handed to the store after a faster
    // newer one.
    store.add(execution('second', 2000));
    store.add(execution('first', 1000));
    store.add(execution('third', 3000));

    assert.deepStrictEqual(
      store.getAll().map((e) => e.command),
      ['third', 'second', 'first']
    );
  });

  it('trims the oldest entry, not merely the last one added', async () => {
    const config = vscode.workspace.getConfiguration('truthlog');
    const originalMax = config.get<number>('maxEntries');
    await config.update('maxEntries', 2, vscode.ConfigurationTarget.Global);
    try {
      const store = new ExecutionStore(fakeContext());
      store.add(execution('newest', 3000));
      store.add(execution('oldest', 1000));
      store.add(execution('middle', 2000));

      assert.deepStrictEqual(
        store.getAll().map((e) => e.command),
        ['newest', 'middle']
      );
    } finally {
      await config.update('maxEntries', originalMax, vscode.ConfigurationTarget.Global);
    }
  });

  it('places same-millisecond entries most recently recorded first', () => {
    const store = new ExecutionStore(fakeContext());
    store.add(execution('a', 1000));
    store.add(execution('b', 1000));

    assert.deepStrictEqual(
      store.getAll().map((e) => e.command),
      ['b', 'a']
    );
  });
});
