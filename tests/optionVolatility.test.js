import test from 'node:test';
import assert from 'node:assert/strict';
import { usableOptionVolatility } from '../engines/optionVolatility.js';

test('suppresses Yahoo solver fallback IV and preserves fitted values', () => {
  for (const value of [null, 0, 0.00001, 0.000010000000000000003, 0.0312596875, 0.062509375, 0.12500875, 0.2500075, 0.500005]) {
    assert.equal(usableOptionVolatility(value), null);
  }
  assert.equal(usableOptionVolatility(0.2487), 0.2487);
  assert.equal(usableOptionVolatility(0.5), 0.5);
});
