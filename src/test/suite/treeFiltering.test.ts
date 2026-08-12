import * as assert from 'assert';
import * as vscode from 'vscode';
import { ExecutionStore } from '../../store';
import { TruthLogTreeProvider } from '../../treeProvider';
import type { Execution } from '../../types';

/**
 * An in-memory stand-in for ExtensionContext.workspaceState, so these tests can
 * exercise the store and tree in isolation instead of mutating the real
 * workspace state the recording suites assert against.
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

function execution(command: string, exitCode: number | undefined): Execution {
  const startedAt = Date.now();
  return {
    id: `${command}-${startedAt}`,
    command,
    cwd: undefined,
    exitCode,
    startedAt,
    endedAt: startedAt + 5,
    output: '',
    truncated: false,
  };
}

describe('sidebar failures-only filter', () => {
  function build(): { store: ExecutionStore; treeProvider: TruthLogTreeProvider } {
    const store = new ExecutionStore(fakeContext());
    return { store, treeProvider: new TruthLogTreeProvider(store) };
  }

  function children(treeProvider: TruthLogTreeProvider): Execution[] {
    return treeProvider.getChildren() as Execution[];
  }

  it('shows everything when the filter is off', () => {
    const { store, treeProvider } = build();
    store.add(execution('passing', 0));
    store.add(execution('failing', 1));
    store.add(execution('unknown', undefined));

    assert.strictEqual(children(treeProvider).length, 3);
  });

  it('shows only non-zero exits when the filter is on', () => {
    const { store, treeProvider } = build();
    store.add(execution('passing', 0));
    store.add(execution('failing', 1));
    store.add(execution('also-failing', 127));

    treeProvider.toggleFailuresOnly();
    assert.strictEqual(treeProvider.isFailuresOnly(), true);

    const visible = children(treeProvider);
    assert.deepStrictEqual(
      visible.map((e) => e.command).sort(),
      ['also-failing', 'failing']
    );
  });

  it('hides unknown-exit-code entries when the filter is on', () => {
    const { store, treeProvider } = build();
    store.add(execution('unknown', undefined));
    store.add(execution('failing', 1));

    treeProvider.toggleFailuresOnly();

    const visible = children(treeProvider);
    assert.deepStrictEqual(
      visible.map((e) => e.command),
      ['failing'],
      'an unknown exit code is not a failure and must not be listed as one'
    );
  });

  it('toggles back to showing everything', () => {
    const { store, treeProvider } = build();
    store.add(execution('unknown', undefined));

    treeProvider.toggleFailuresOnly();
    assert.strictEqual(children(treeProvider).length, 0);

    treeProvider.toggleFailuresOnly();
    assert.strictEqual(treeProvider.isFailuresOnly(), false);
    assert.strictEqual(children(treeProvider).length, 1);
  });
});
