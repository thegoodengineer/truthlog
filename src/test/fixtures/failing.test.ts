import { test } from 'node:test';
import * as assert from 'node:assert';

// Deliberately-failing fixture for the TruthLog verification checklist item:
// "A real failing test suite -> non-zero, output contains failure text".
test('TruthLog fixture: this test intentionally fails', () => {
  assert.strictEqual(1 + 1, 3, 'intentional failure for TruthLog verification checklist');
});
