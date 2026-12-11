import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= globalThis;
const { restMs, AIError } = await import('../js/ai.js');

test('a limit with a wait from the service rests only that long', () => {
  assert.equal(restMs(new AIError('x', 'limit', 12)), 12500);
});

test('a limit without a wait rests the fixed time', () => {
  assert.equal(restMs(new AIError('x', 'limit')), 10 * 60 * 1000);
});

test('other errors do not rest', () => {
  assert.equal(restMs(new AIError('x', 'other')), 0);
  assert.equal(restMs(new AIError('x', 'busy')), 90 * 1000);
});
