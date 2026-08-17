import * as assert from 'assert';
import { appendBounded } from '../../extension';

describe('bounded log buffer', () => {
  it('keeps everything below the cap', () => {
    const lines: string[] = [];
    for (let i = 0; i < 10; i++) {
      appendBounded(lines, `line ${i}`, 100);
    }
    assert.strictEqual(lines.length, 10);
    assert.strictEqual(lines[0], 'line 0');
  });

  it('stops growing at the cap and keeps the newest lines', () => {
    const lines: string[] = [];
    for (let i = 0; i < 250; i++) {
      appendBounded(lines, `line ${i}`, 100);
    }
    assert.strictEqual(lines.length, 100, 'must not grow past the cap');
    assert.strictEqual(lines[99], 'line 249', 'the newest line must survive');
    assert.strictEqual(lines[0], 'line 150', 'the oldest lines are the ones dropped');
  });

  it('holds at exactly the cap', () => {
    const lines: string[] = [];
    for (let i = 0; i < 100; i++) {
      appendBounded(lines, `line ${i}`, 100);
    }
    assert.strictEqual(lines.length, 100);

    appendBounded(lines, 'one more', 100);
    assert.strictEqual(lines.length, 100);
    assert.strictEqual(lines[99], 'one more');
  });

  it('recovers if the buffer somehow starts over the cap', () => {
    // Defensive: a smaller cap applied to an already-long buffer must trim all
    // the way down in one go, not one line per call.
    const lines = Array.from({ length: 500 }, (_, i) => `old ${i}`);
    appendBounded(lines, 'new', 10);
    assert.strictEqual(lines.length, 10);
    assert.strictEqual(lines[9], 'new');
  });
});
