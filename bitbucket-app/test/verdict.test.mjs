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
  assert.match(blocked.message, /Only the first 20 work items were checked/);
});

test('a channel problem fails closed and says so, whatever the other items say', () => {
  const verdict = verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'CLEARED', pass: true }, { key: 'PAY-49', code: 'UNAUTHORIZED', pass: false }] });
  assert.equal(verdict.success, false);
  assert.equal(verdict.state, 'CHANNEL');
  assert.match(verdict.message, /Jira did not accept the companion's key \(pair it again from the Jira admin page\)/);
  assert.equal(wordsFor('UNVERIFIABLE'), 'Jira could not be reached');
  assert.equal(wordsFor('NOT_FOUND'), 'not found in Jira, or not readable by Lessonlock');
  assert.equal(wordsFor('UNKNOWN_PROJECT'), 'no such Jira project, so this is not a work item key');
  assert.equal(wordsFor('WEIRD'), 'status WEIRD');
});

test('messages stay short', () => {
  const results = Array.from({ length: 20 }, (_, index) => ({ key: `PAYMENTS-${index + 100}`, code: 'KNOWLEDGE_CHANGED', pass: false }));
  const verdict = verdictFor({ paired: true, results });
  assert.ok(verdict.message.length <= 400);
  assert.ok(verdict.message.endsWith('…'));
});

test('more work items than checked: not cleared, even when the checked ones are', () => {
  const cleared = [{ key: 'PAY-48', code: 'CLEARED', pass: true }];
  const verdict = verdictFor({ paired: true, results: cleared, more: true });
  assert.equal(verdict.success, false);
  assert.equal(verdict.state, 'INCOMPLETE');
  assert.match(verdict.message, /more work items than Lessonlock checks at once \(20\)/);
  const blocked = verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'CHECKS_OPEN', pass: false }], more: true });
  assert.equal(blocked.state, 'BLOCKED');
  assert.match(blocked.message, /Only the first 20 work items were checked/);
});

test('commits not all read: not cleared, and not "no work item" either', () => {
  for (const results of [[], [{ key: 'PAY-48', code: 'CLEARED', pass: true }]]) {
    const verdict = verdictFor({ paired: true, results, commitsComplete: false });
    assert.equal(verdict.success, false);
    assert.equal(verdict.state, 'INCOMPLETE');
    assert.match(verdict.message, /more commits than Lessonlock reads at once \(50\)/);
    assert.ok(verdict.message.length <= 400);
  }
  const blocked = verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'KNOWLEDGE_CHANGED', pass: false }], commitsComplete: false });
  assert.equal(blocked.state, 'BLOCKED');
  assert.match(blocked.message, /Blocked: PAY-48/);
  // A channel problem is still named first.
  assert.equal(verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'UNVERIFIABLE', pass: false }], commitsComplete: false }).state, 'CHANNEL');
  // Everything read and cleared, as before.
  assert.equal(verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'CLEARED', pass: true }], commitsComplete: true }).success, true);
});

test('an override in Jira keeps the pull request blocked, and says why', async () => {
  const { interpret } = await import('../src/core/protocol.js');
  // The Jira app's static output for an override (its manifest).
  const answer = interpret({ status: 200, body: '{"code":"OVERRIDDEN","pass":false}' });
  assert.deepEqual(answer, { code: 'OVERRIDDEN', pass: false });
  const verdict = verdictFor({ paired: true, results: [{ key: 'PAY-48', ...answer }] });
  assert.equal(verdict.success, false);
  assert.equal(verdict.state, 'BLOCKED');
  assert.match(verdict.message, /PAY-48: the block was overridden in Jira for one transition; the merge stays blocked until the work item is approved/);
});
