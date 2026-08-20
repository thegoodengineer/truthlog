import * as assert from 'assert';
import * as vscode from 'vscode';
import { ExecutionStore } from '../../store';
import type { Execution } from '../../types';

interface CountingContext {
  context: vscode.ExtensionContext;
  updateCount(): number;
  stored(): Execution[] | undefined;
}

/**
 * In-memory Memento stand-in that counts writes, so these tests can assert how
 * often the store persists without touching the real workspaceState the
 * recording suites rely on.
 */
function countingContext(): CountingContext {
  const data = new Map<string, unknown>();
  let updates = 0;
  const memento = {
    get: (key: string, defaultValue?: unknown) => (data.has(key) ? data.get(key) : defaultValue),
    update: async (key: string, value: unknown) => {
      updates++;
      data.set(key, value);
    },
    keys: () => [...data.keys()],
    setKeysForSync: () => undefined,
  };
  return {
    context: { workspaceState: memento } as unknown as vscode.ExtensionContext,
    updateCount: () => updates,
    stored: () => data.get('truthlog.executions') as Execution[] | undefined,
  };
}

function execution(command: string, startedAt: number): Execution {
  return {
    id: `${command}-${startedAt}`,
    command,
    cwd: undefined,
    exitCode: 0,
    startedAt,
    endedAt: startedAt + 1,
    output: 'x',
    truncated: false,
  };
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('persistence is debounced', function () {
  this.timeout(20000);

  it('collapses a burst of commands into a single write', async () => {
    const ctx = countingContext();
    const store = new ExecutionStore(ctx.context);

    for (let i = 0; i < 10; i++) {
      store.add(execution(`cmd-${i}`, 1000 + i));
    }

    assert.strictEqual(
      ctx.updateCount(),
      0,
      'adding must not write on the synchronous path of the command'
    );

    await delay(1500);

    assert.strictEqual(ctx.updateCount(), 1, '10 commands in a burst should cost one write');
    assert.strictEqual(ctx.stored()?.length, 10, 'and that write must contain every entry');

    store.dispose();
  });

  it('does not let a queued write wait past the interval during sustained activity', async () => {
    const ctx = countingContext();
    const store = new ExecutionStore(ctx.context);

    // A resetting debounce would starve persistence here, never writing while
    // commands keep arriving. This one must keep writing at a steady rate.
    for (let i = 0; i < 12; i++) {
      store.add(execution(`steady-${i}`, 2000 + i));
      await delay(200);
    }
    await delay(1500);

    const writes = ctx.updateCount();
    assert.ok(writes >= 2, `expected steady writes during sustained activity, got ${writes}`);
    assert.ok(writes < 12, `expected far fewer writes than commands, got ${writes}`);
    assert.strictEqual(ctx.stored()?.length, 12, 'the final write must hold everything');

    store.dispose();
  });

  it('writes immediately on clear', async () => {
    const ctx = countingContext();
    const store = new ExecutionStore(ctx.context);
    store.add(execution('before-clear', 3000));

    store.clear();
    await delay(50);

    assert.ok(ctx.updateCount() >= 1, 'clearing should reach disk without waiting for the debounce');
    assert.deepStrictEqual(ctx.stored(), [], 'and it should have written the empty history');

    store.dispose();
  });

  it('flushes a queued write on dispose', async () => {
    const ctx = countingContext();
    const store = new ExecutionStore(ctx.context);
    store.add(execution('pending-at-shutdown', 4000));
    assert.strictEqual(ctx.updateCount(), 0);

    store.dispose();
    await delay(50);

    assert.strictEqual(ctx.updateCount(), 1, 'a window closing must not lose the queued write');
    assert.strictEqual(ctx.stored()?.length, 1);
  });
});
