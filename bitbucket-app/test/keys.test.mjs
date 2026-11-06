import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectKeys, keysIn, MAX_KEYS } from '../src/core/keys.js';

test('keys are found in branch names regardless of case, in texts only in upper case', () => {
  assert.deepEqual(keysIn('feature/pay-48-add-index', { caseless: true }), ['PAY-48']);
  assert.deepEqual(keysIn('PAY-48 Add index; see OPS-12 and pay-49'), ['PAY-48', 'OPS-12']);
  assert.deepEqual(keysIn('version 2.0-1 and ABC-0 and A1-7'), ['A1-7']);
  assert.deepEqual(keysIn(null), []);
});

test('keys from every source, in order of first appearance, without duplicates', () => {
  const { keys, more } = collectKeys({
    branch: 'bugfix/ops-12-lock-timeout',
    title: 'PAY-48 Add index to orders',
    description: 'Fixes OPS-12.\n\nAlso PAY-48 and PAY-50.',
    commitMessages: ['PAY-51: migration', 'typo', 'OPS-12 follow-up'],
  });
  assert.deepEqual(keys, ['OPS-12', 'PAY-48', 'PAY-50', 'PAY-51']);
  assert.equal(more, false);
});

test('at most MAX_KEYS keys are kept and the rest is flagged', () => {
  const description = Array.from({ length: MAX_KEYS + 5 }, (_, index) => `PAY-${index + 1}`).join(' ');
  const { keys, more } = collectKeys({ description });
  assert.equal(keys.length, MAX_KEYS);
  assert.equal(more, true);
});
