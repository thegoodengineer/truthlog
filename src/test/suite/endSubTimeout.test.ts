import * as assert from 'assert';
import { waitAtMost } from '../../recorder';

/**
 * Regression tests for the bug where endSub awaited entry.readDone with no
 * timeout, unlike closeSub's already-bounded wait. A command whose output
 * stream doesn't resolve promptly after the shell reports it finished (e.g.
 * a backgrounded/detached child process keeping the terminal's stream open)
 * would make endSub's handler hang forever, so the command never got
 * recorded despite the shell having already reported a real exit code.
 *
 * waitAtMost is the extracted bounded-wait mechanism both endSub and
 * closeSub now rely on. Forcing a genuine TerminalShellExecution.read() to
 * hang isn't something this test harness can do from outside VS Code's own
 * shell integration implementation, so these tests exercise the mechanism
 * directly instead: a promise that never settles is the exact shape of a
 * stuck read() drain, and proving waitAtMost doesn't hang on one proves
 * endSub can't hang on one either.
 */
describe('waitAtMost (the bounded wait behind endSub and closeSub)', () => {
  it('resolves promptly when the promise settles well before the timeout', async () => {
    const start = Date.now();
    await waitAtMost(Promise.resolve('done'), 5000);
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1000, `expected an already-settled promise to resolve fast, took ${elapsed}ms`);
  });

  it('resolves promptly when the promise rejects well before the timeout', async () => {
    const start = Date.now();
    await waitAtMost(Promise.reject(new Error('read failed')), 5000);
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1000, `expected a rejected promise to resolve fast (not throw), took ${elapsed}ms`);
  });

  it('does not hang forever on a promise that never settles - this is the regression case', async () => {
    const neverSettles = new Promise<void>(() => undefined);
    const start = Date.now();
    await waitAtMost(neverSettles, 300);
    const elapsed = Date.now() - start;
    console.log('RAW elapsed waiting on a never-settling promise (timeoutMs=300):', elapsed);

    assert.ok(
      elapsed < 1000,
      `waitAtMost must return once the timeout elapses instead of hanging forever, took ${elapsed}ms`
    );
    assert.ok(
      elapsed >= 300,
      `waitAtMost must not return before the timeout when the promise hasn't settled, took ${elapsed}ms`
    );
  });

  it('never throws or rejects, even when racing a rejecting promise against the timeout', async () => {
    await assert.doesNotReject(() => waitAtMost(Promise.reject(new Error('boom')), 50));
  });
});
