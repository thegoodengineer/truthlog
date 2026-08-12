import * as assert from 'assert';
import { sliceUtf8 } from '../../recorder';

describe('output truncation at the maxOutputBytes boundary', () => {
  it('returns the whole chunk when it fits', () => {
    assert.strictEqual(sliceUtf8('hello', 5), 'hello');
    assert.strictEqual(sliceUtf8('hello', 50), 'hello');
  });

  it('cuts ASCII exactly at the byte budget', () => {
    assert.strictEqual(sliceUtf8('abcdef', 3), 'abc');
  });

  it('does not split a multi-byte character', () => {
    // Each of these is 3 UTF-8 bytes, so a 4-byte budget lands mid-character.
    const text = '日本語';
    const cut = sliceUtf8(text, 4);
    assert.strictEqual(cut, '日');
    assert.ok(!cut.includes('�'), 'must not emit a replacement character');
    assert.ok(Buffer.byteLength(cut, 'utf8') <= 4, 'must stay within the byte budget');
  });

  it('does not split a surrogate pair', () => {
    // A 4-byte emoji: any budget of 4..7 must keep exactly one of them.
    const text = '🔴🟢';
    for (const budget of [4, 5, 6, 7]) {
      const cut = sliceUtf8(text, budget);
      assert.strictEqual(cut, '🔴', `budget ${budget}`);
      assert.ok(!cut.includes('�'), `budget ${budget} emitted a replacement character`);
    }
  });

  it('returns empty rather than a broken character when nothing whole fits', () => {
    assert.strictEqual(sliceUtf8('🔴', 3), '');
    assert.strictEqual(sliceUtf8('日', 2), '');
    assert.strictEqual(sliceUtf8('abc', 0), '');
  });

  it('always returns a true prefix of the input', () => {
    const text = 'ok ✅ done 日本語 🔴 end';
    const total = Buffer.byteLength(text, 'utf8');
    for (let budget = 0; budget <= total; budget++) {
      const cut = sliceUtf8(text, budget);
      assert.ok(text.startsWith(cut), `budget ${budget} produced a non-prefix: ${JSON.stringify(cut)}`);
      assert.ok(
        Buffer.byteLength(cut, 'utf8') <= budget,
        `budget ${budget} exceeded the byte budget`
      );
    }
  });
});
