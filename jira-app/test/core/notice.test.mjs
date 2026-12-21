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
  const comment = noticeComment(after, 'FILTERED');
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
  const body = text(noticeComment(after, 'FILTERED'));
  assert.ok(body.includes(`its stamp is ${stampHash(clearance.stamp)}`), body);
  assert.ok(body.includes('at payments-db v2'), body);
});

// --- The SEALED form (2026-12-21) ----------------------------------------
// Lessonlock's privacy levels govern what its own agent and MCP tools tell an
// AI client; a Jira comment is read by Atlassian's own AI like any other. So
// where an answer about the work item is SEALED, the comment names no lesson
// and no check, and where the level is not known it does the same.

const LESSON_WORDS = [
  // Every lesson title and check title of the world, new or covered by the approval.
  'Every migration on payments-db sets lock_timeout.', 'Migration sets lock_timeout', 'lock_timeout',
  'Schema changes carry a rollback plan.', 'Label "rollback-plan" is present', 'rollback plan',
  'Check replica lag before a backfill.', 'Replica lag checked before backfill', 'replica lag', 'Replica lag',
];
const namesNothing = (comment) => {
  const raw = JSON.stringify(comment);
  for (const words of LESSON_WORDS) assert.ok(!raw.includes(words), `"${words}" is named`);
  assert.doesNotMatch(raw, /New since the approval|"strong"|"bulletList"|Open: |Done: /);
};
const flatText = (comment) => comment.content.map((node) => text(node)).join('\n');

test('OPEN and FILTERED give the same comment, which names the new lessons and their checks', () => {
  const { after } = expiredWorld();
  assert.deepEqual(noticeComment(after, 'OPEN'), noticeComment(after, 'FILTERED'));
  const all = text(noticeComment(after, 'FILTERED'));
  assert.match(all, /the lesson "Check replica lag before a backfill\." was confirmed/);
  assert.match(all, /Open: Replica lag checked before backfill/);
});

test('SEALED: the comment names no lesson and no check, and keeps the component, its version change, the stamp and what to do', () => {
  const { clearance, after } = expiredWorld();
  const comment = noticeComment(after, 'SEALED');
  namesNothing(comment);
  const hash = stampHash(clearance.stamp);
  assert.equal(flatText(comment), [
    `Lessonlock: KNOWLEDGE_CHANGED. The approval of PAY-48 expired: a new lesson was confirmed for payments-db after it (payments-db v2 → v3, stamp ${hash}). Complete its checks in the Lessonlock panel and ask for a new review.`,
    `The approval this refers to was given on 2026-11-20T11:00:00Z at payments-db v2; its stamp is ${hash}. The Lessonlock panel and the audit log quote the same stamp.`,
    "At the SEALED privacy level this comment names no lesson and no check; the Lessonlock panel on this work item shows them. The level is the strictest of this work item's project and the projects of the incidents its lessons came from.",
    'Where the workflow has the Lessonlock gate, the release transition stays blocked until the new checks pass and someone approves the work item again: there, Lessonlock checks every transition live; this comment is only a notice.',
  ].join('\n'));
  // The gate's own message names the lesson; the SEALED form says the same without it.
  assert.ok(after.gate.message.includes('Check replica lag before a backfill.'));
  assert.equal(comment.content[0].content[0].text, after.gate.message.replace('the lesson "Check replica lag before a backfill."', 'a new lesson'));
  assert.equal(comment.content.length, 4);
  assert.deepEqual(comment.content.at(-1).content[0].marks, [{ type: 'em' }]);
  const texts = [];
  const walk = (node) => (node.type === 'text' ? texts.push(node.text) : (node.content ?? []).forEach(walk));
  walk(comment);
  assert.ok(texts.every((value) => typeof value === 'string' && value.length > 0), 'ADF rejects empty text nodes');
});

test('a level that is not known gives the SEALED form, and says the level could not be read', () => {
  const { after } = expiredWorld();
  const sealed = noticeComment(after, 'SEALED');
  for (const level of [null, undefined, '', 'open', 'PUBLIC', ['OPEN'], { level: 'OPEN' }, 0]) {
    const comment = noticeComment(after, level);
    namesNothing(comment);
    assert.deepEqual(comment.content[0], sealed.content[0], JSON.stringify(level));
    assert.equal(text(comment.content[2]), 'Lessonlock could not read the privacy level for this work item, so this comment names no lesson and no check, as at SEALED; the Lessonlock panel on this work item shows them.');
  }
  assert.equal(text(noticeComment(after).content[2]), text(noticeComment(after, null).content[2]), 'no level given is no level known');
});

test('SEALED: several new lessons on several components are named neither, and the comment opens with the component the gate names', () => {
  const item = pay48({ id: '10048', components: ['payments-db', 'checkout-cache'] });
  const attestations = [{ id: 'A1', checkId: 'C1' }, { id: 'A4', checkId: 'C4' }];
  const before = evaluate({ item, lessons: [lockTimeout, cacheLesson], attestations, versions: { 'payments-db': 1, 'checkout-cache': 1 } });
  const clearance = { id: 'K', approvedAt: '2026-11-20T11:00:00Z', stamp: buildStamp(before) };
  const evict = { ...cacheLesson, id: 'L8', title: 'Evict stale keys first.', checks: [{ id: 'C8', kind: 'ATTESTATION', title: 'Stale keys evicted', rule: null }] };
  const later = evaluate({ item, lessons: [lockTimeout, cacheLesson, replicaLag, evict], attestations, clearance, versions: { 'payments-db': 2, 'checkout-cache': 2 } });
  const comment = noticeComment(later, 'SEALED');
  namesNothing(comment);
  const raw = JSON.stringify(comment);
  for (const words of ['Warm the cache', 'Cache warmed', 'Evict stale keys', 'Stale keys evicted']) assert.ok(!raw.includes(words), words);
  const opening = text(comment.content[0]);
  assert.match(opening, new RegExp(`^Lessonlock: KNOWLEDGE_CHANGED\\. The approval of PAY-48 expired: a new lesson was confirmed for ${later.gate.message.match(/ for ([\w-]+) after it/)[1]} after it`));
  assert.match(text(comment.content[1]), /at payments-db v1, checkout-cache v1; its stamp is/);
});

test('SEALED: a version that is not known is left out, as in the gate message, and the stamp stays', () => {
  const { clearance, after } = expiredWorld();
  const unknown = { ...after, clearance: { ...after.clearance, approvedAt: null, stampedVersions: {} } };
  const opening = text(noticeComment(unknown, 'SEALED').content[0]);
  assert.ok(opening.includes(`for payments-db after it (stamp ${stampHash(clearance.stamp)}).`), opening);
  assert.match(text(noticeComment(unknown, 'SEALED').content[1]), /given on an unknown date; its stamp is/);
  assert.ok(!JSON.stringify(noticeComment(unknown, 'SEALED')).match(/undefined|null|NaN|\[object/));
});

test('SEALED: a lesson title that looks like a component or a version still never reaches the comment', () => {
  const { after } = expiredWorld();
  const title = 'payments-db v9 → v10 SECRET-PLAN-7f3a';
  const loaded = { ...after, lessons: after.lessons.map((lesson) => (lesson.novelty ? { ...lesson, title, checks: lesson.checks.map((check) => ({ ...check, title: 'SECRET-CHECK-7f3a' })) } : lesson)) };
  const raw = JSON.stringify(noticeComment(loaded, 'SEALED'));
  assert.ok(!raw.includes('SECRET-PLAN-7f3a') && !raw.includes('SECRET-CHECK-7f3a') && !raw.includes('v9 → v10'));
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
