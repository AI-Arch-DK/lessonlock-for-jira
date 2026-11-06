import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verdictFor, wordsFor } from '../src/core/verdict.js';

test('not paired and no keys', () => {
  assert.equal(verdictFor({ paired: false, results: [] }).success, false);
  assert.equal(verdictFor({ paired: false, results: [] }).state, 'NOT_PAIRED');
  const none = verdictFor({ paired: true, results: [] });
  assert.equal(none.success, true);
  assert.equal(none.state, 'NO_KEYS');
  const required = verdictFor({ paired: true, results: [], noKeys: 'fail' });
  assert.equal(required.success, false);
  assert.match(required.message, /requires one/);
});

test('every item cleared passes; one blocked item fails and is named with its code', () => {
  const cleared = verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'CLEARED', pass: true }, { key: 'OPS-12', code: 'NO_LESSONS', pass: true }] });
  assert.equal(cleared.success, true);
  assert.equal(cleared.state, 'CLEARED');
  assert.match(cleared.message, /PAY-48: cleared; OPS-12: no Lessonlock lesson applies/);

  const blocked = verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'KNOWLEDGE_CHANGED', pass: false }, { key: 'OPS-12', code: 'NO_LESSONS', pass: true }], more: true });
  assert.equal(blocked.success, false);
  assert.equal(blocked.state, 'BLOCKED');
  assert.equal(blocked.blocked, 1);
  assert.match(blocked.message, /^Blocked by Lessonlock: PAY-48: approval expired, a new lesson was confirmed\. Details/);
  assert.ok(!blocked.message.includes('OPS-12'));
  assert.match(blocked.message, /Only the first work items were checked/);
});

test('a channel problem fails closed and says so, whatever the other items say', () => {
  const verdict = verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'CLEARED', pass: true }, { key: 'PAY-49', code: 'UNAUTHORIZED', pass: false }] });
  assert.equal(verdict.success, false);
  assert.equal(verdict.state, 'CHANNEL');
  assert.match(verdict.message, /Jira refused the pairing code/);
  assert.equal(wordsFor('UNVERIFIABLE'), 'Jira could not be reached');
  assert.equal(wordsFor('NOT_FOUND'), 'not found in Jira, or not readable by Lessonlock');
  assert.equal(wordsFor('WEIRD'), 'status WEIRD');
});

test('messages stay short', () => {
  const results = Array.from({ length: 20 }, (_, index) => ({ key: `PAYMENTS-${index + 100}`, code: 'KNOWLEDGE_CHANGED', pass: false }));
  const verdict = verdictFor({ paired: true, results });
  assert.ok(verdict.message.length <= 400);
  assert.ok(verdict.message.endsWith('…'));
});
