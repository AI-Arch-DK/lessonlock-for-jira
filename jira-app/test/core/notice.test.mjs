import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStamp, CODES, evaluate, stampHash } from '../../src/core/evaluate.js';
import { noticeComment, noticeDecision, pushWithRetry, stampCovers, stampKeyNeedle } from '../../src/core/notice.js';
import { cacheLesson, lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

const attested = [{ id: 'A1', checkId: 'C1' }];

// PAY-48 approved at payments-db v2, then L3 confirmed: v3.
const expiredWorld = () => {
  const before = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(before) };
  const after = evaluate({
    item: pay48({ id: '10048' }),
    lessons: [lockTimeout, rollbackPlan, replicaLag],
    attestations: attested,
    clearance,
    versions: { 'payments-db': 3 },
  });
  return { clearance, after };
};

const text = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(text).join(' '));

test('the needle finds a component exactly as the stored stamp writes it', () => {
  const { clearance } = expiredWorld();
  const stored = JSON.stringify({ ...clearance.stamp, components: { ...clearance.stamp.components, 'billing "core"': 1 } });
  assert.ok(stored.includes(stampKeyNeedle('payments-db')));
  assert.ok(stored.includes(stampKeyNeedle('billing "core"')));
  assert.ok(!stored.includes(stampKeyNeedle('payments')));
});

test('stampCovers decides on the parsed stamp', () => {
  const stamp = { components: { 'payments-db': 2 }, lessons: ['payments-db'], attestations: [] };
  assert.equal(stampCovers(stamp, ['payments-db']), true);
  assert.equal(stampCovers(stamp, ['checkout-cache', 'payments-db']), true);
  assert.equal(stampCovers({ components: {}, lessons: ['payments-db'] }, ['payments-db']), false);
  assert.equal(stampCovers(null, ['payments-db']), false);
  assert.equal(stampCovers({ components: { constructor: 1 } }, ['toString']), false);
});

test('a new lesson on an approved open item: notify', () => {
  const { after } = expiredWorld();
  assert.equal(after.gate.code, CODES.KNOWLEDGE_CHANGED);
  const decision = noticeDecision({ evaluation: after, clearanceId: 'K1', lessonId: 'L3', statusCategory: 'indeterminate' });
  assert.deepEqual(decision, { notify: true, reason: null });
});

test('no notice for done items, replaced approvals, lessons that did not expire it', () => {
  const { after } = expiredWorld();
  assert.equal(noticeDecision({ evaluation: after, clearanceId: 'K1', lessonId: 'L3', statusCategory: 'done' }).reason, 'ITEM_DONE');
  assert.equal(noticeDecision({ evaluation: after, clearanceId: 'K0', lessonId: 'L3', statusCategory: 'new' }).reason, 'APPROVAL_REPLACED');
  // L1 was in the stamp: confirming it did not expire this approval.
  assert.equal(noticeDecision({ evaluation: after, clearanceId: 'K1', lessonId: 'L1', statusCategory: 'new' }).reason, 'LESSON_NOT_NEW');
  // A lesson for another component never applies here.
  assert.equal(noticeDecision({ evaluation: after, clearanceId: 'K1', lessonId: cacheLesson.id, statusCategory: 'new' }).reason, 'LESSON_NOT_NEW');
});

test('no notice when the approval is still valid or there is none', () => {
  const { clearance } = expiredWorld();
  const valid = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, versions: { 'payments-db': 2 } });
  assert.equal(noticeDecision({ evaluation: valid, clearanceId: 'K1', lessonId: 'L2', statusCategory: 'new' }).reason, 'NOT_EXPIRED');
  const none = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout], versions: { 'payments-db': 1 } });
  assert.equal(noticeDecision({ evaluation: none, clearanceId: 'K1', lessonId: 'L1', statusCategory: 'new' }).reason, 'APPROVAL_REPLACED');
});

test('the lesson learned from this very item does not expire its approval', () => {
  const { clearance } = expiredWorld();
  const own = { ...replicaLag, source: { issueId: '10048', issueKey: 'PAY-48' } };
  const after = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, own], attestations: attested, clearance, versions: { 'payments-db': 3 } });
  assert.equal(noticeDecision({ evaluation: after, clearanceId: 'K1', lessonId: 'L3', statusCategory: 'new' }).reason, 'NOT_EXPIRED');
});

test('a scope change is not a knowledge change: no notice', () => {
  const before = evaluate({ item: pay48({ id: '10048', components: ['checkout-cache'] }), lessons: [cacheLesson], attestations: [{ id: 'A4', checkId: 'C4' }], versions: { 'checkout-cache': 1 } });
  const clearance = { id: 'K2', approvedAt: '2026-11-20T11:00:00Z', stamp: buildStamp(before) };
  const after = evaluate({
    item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'] }),
    lessons: [cacheLesson, lockTimeout],
    attestations: [{ id: 'A4', checkId: 'C4' }],
    clearance,
    versions: { 'checkout-cache': 1, 'payments-db': 1 },
  });
  assert.equal(after.clearance.reason, CODES.SCOPE_CHANGED);
  assert.equal(noticeDecision({ evaluation: after, clearanceId: 'K2', lessonId: 'L1', statusCategory: 'new' }).reason, 'NOT_EXPIRED');
});

test('the comment repeats the gate message and lists only what is new', () => {
  const { after } = expiredWorld();
  const comment = noticeComment(after);
  assert.equal(comment.type, 'doc');
  assert.equal(comment.version, 1);
  const all = text(comment);
  assert.match(all, /^Lessonlock: KNOWLEDGE_CHANGED\. The approval of PAY-48 expired/);
  assert.match(all, /payments-db v2 → v3/);
  assert.match(all, /Check replica lag before a backfill\./);
  assert.match(all, /Open: Replica lag checked before backfill/);
  assert.doesNotMatch(all, /lock_timeout/, 'lessons covered by the approval are not repeated');
  // ADF rejects empty text nodes.
  const texts = [];
  const walk = (node) => (node.type === 'text' ? texts.push(node.text) : (node.content ?? []).forEach(walk));
  walk(comment);
  assert.ok(texts.every((value) => typeof value === 'string' && value.length > 0));
});

test('the comment quotes the stamp of the approval it is about', () => {
  const { clearance, after } = expiredWorld();
  const body = text(noticeComment(after));
  assert.ok(body.includes(`its stamp is ${stampHash(clearance.stamp)}`), body);
  assert.ok(body.includes('at payments-db v2'), body);
});

test('the notice job is enqueued with one retry; a second failure is reported, not thrown', async () => {
  const pusher = (failures) => {
    let calls = 0;
    const push = async () => {
      calls += 1;
      if (calls <= failures) throw new Error('400 Bad Request');
    };
    return { push, calls: () => calls };
  };
  const first = pusher(0);
  assert.deepEqual(await pushWithRetry(first.push, { pauseMs: 0 }), { ok: true, attempts: 1, error: null });
  assert.equal(first.calls(), 1);
  const once = pusher(1);
  assert.deepEqual(await pushWithRetry(once.push, { pauseMs: 0 }), { ok: true, attempts: 2, error: null });
  const always = pusher(5);
  const failed = await pushWithRetry(always.push, { pauseMs: 0 });
  assert.equal(failed.ok, false);
  assert.equal(failed.attempts, 2);
  assert.equal(failed.error.message, '400 Bad Request');
  assert.equal(always.calls(), 2, 'one retry, not more');
});
