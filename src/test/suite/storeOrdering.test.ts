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

/**
 * Regression tests for the bug where ExecutionStore trusted
 * workspaceState.get<Execution[]>() completely, with no runtime check. A
 * corrupted or unexpectedly-shaped persisted value would crash the first
 * store method that assumed an array (add()'s findIndex/push/splice,
 * treeProvider.getChildren()'s filter/slice) the moment the tree view
 * rendered after activation, with no diagnostic explaining why.
 */
describe('loading persisted history', () => {
  function fakeContextWithSeed(seed: unknown): vscode.ExtensionContext {
    const ctx = fakeContext();
    // fakeContext()'s update() has no await before its Map.set(), so this
    // takes effect synchronously - no need to await it before constructing
    // the store on the next line.
    void ctx.workspaceState.update('truthlog.executions', seed);
    return ctx;
  }

  it('resets to empty and warns when persisted data is not an array', () => {
    const warnings: string[] = [];
    const store = new ExecutionStore(fakeContextWithSeed('not-an-array'), (w) => warnings.push(w));

    assert.deepStrictEqual(store.getAll(), []);
    assert.ok(
      warnings.some((w) => w.includes('reset to empty')),
      `expected a warning explaining the reset, got: ${JSON.stringify(warnings)}`
    );
  });

  it('resets to empty and warns when persisted data is null', () => {
    const warnings: string[] = [];
    const store = new ExecutionStore(fakeContextWithSeed(null), (w) => warnings.push(w));

    assert.deepStrictEqual(store.getAll(), []);
    assert.strictEqual(warnings.length, 1);
  });

  it('resets to empty and warns when persisted data is a non-array object', () => {
    const warnings: string[] = [];
    const store = new ExecutionStore(fakeContextWithSeed({ oops: true }), (w) => warnings.push(w));

    assert.deepStrictEqual(store.getAll(), []);
    assert.strictEqual(warnings.length, 1);
  });

  it('resets to empty and warns when the array contains malformed entries', () => {
    const warnings: string[] = [];
    const store = new ExecutionStore(
      fakeContextWithSeed([{ id: 'x', command: 'echo hi' /* missing required fields */ }]),
      (w) => warnings.push(w)
    );

    assert.deepStrictEqual(store.getAll(), []);
    assert.strictEqual(warnings.length, 1);
  });

  it('does not throw and remains fully usable after a corrupt load', () => {
    const store = new ExecutionStore(fakeContextWithSeed('garbage'));

    assert.doesNotThrow(() => store.add(execution('recovered', 1000)));
    assert.deepStrictEqual(
      store.getAll().map((e) => e.command),
      ['recovered']
    );
  });

  it('loads normally, without warning, when persisted data is well-formed', () => {
    const warnings: string[] = [];
    const store = new ExecutionStore(fakeContextWithSeed([execution('previous', 1000)]), (w) =>
      warnings.push(w)
    );

    assert.deepStrictEqual(
      store.getAll().map((e) => e.command),
      ['previous']
    );
    assert.strictEqual(warnings.length, 0, 'well-formed persisted data should not trigger a warning');
  });
});
