import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalDecision, buildStamp, canonicalStamp, CODES, evaluate, isEmptyValue, revokeDecision, STAMP_HASH_LENGTH, stampHash, unverifiableMessage } from '../../src/core/evaluate.js';
import { cacheLesson, doc, lockTimeout, pay48, paragraph, replicaLag, rollbackPlan } from './fixtures.mjs';

const attested = [{ id: 'A1', checkId: 'C1', attestedAt: '2026-11-20T10:00:00Z' }];

// Approves the item as it is now and returns the clearance a store would save.
const approve = (evaluation, id = 'K1') => ({ id, approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(evaluation) });

test('an item without applicable lessons passes', () => {
  const result = evaluate({ item: pay48({ components: ['frontend'] }), lessons: [lockTimeout, cacheLesson] });
  assert.equal(result.gate.pass, true);
  assert.equal(result.gate.code, CODES.NO_LESSONS);
  assert.deepEqual(result.lessons, []);
});

test('proposed, rejected and retired lessons never apply', () => {
  const states = ['PROPOSED', 'REJECTED', 'RETIRED'].map((state, index) => ({ ...lockTimeout, id: `X${index}`, state }));
  const result = evaluate({ item: pay48(), lessons: states });
  assert.equal(result.gate.code, CODES.NO_LESSONS);
});

test('a lesson does not apply to the incident it was learned from', () => {
  const fromIncident = { ...lockTimeout, source: { issueId: '10002', issueKey: 'PAY-2' } };
  const incident = evaluate({ item: pay48({ id: '10002', key: 'PAY-2' }), lessons: [fromIncident] });
  assert.equal(incident.gate.code, CODES.NO_LESSONS);
  const change = evaluate({ item: pay48({ id: '10003' }), lessons: [fromIncident] });
  assert.equal(change.gate.code, CODES.CHECKS_OPEN);
});

test('open checks block and name the lesson', () => {
  const result = evaluate({ item: pay48({ labels: [] }), lessons: [lockTimeout, rollbackPlan] });
  assert.equal(result.gate.pass, false);
  assert.equal(result.gate.code, CODES.CHECKS_OPEN);
  assert.equal(result.gate.lesson.id, 'L1');
  assert.equal(result.openChecks, 2);
  assert.match(result.gate.message, /^Lessonlock: CHECKS_OPEN\. "Migration sets lock_timeout" from the lesson .* on PAY-48 \(and 1 more\)/);
  assert.equal(result.lessons[1].checks[0].reason, 'LABEL_MISSING');
});

test('all checks pass but nobody approved: APPROVAL_MISSING', () => {
  const result = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: attested });
  assert.equal(result.openChecks, 0);
  assert.equal(result.gate.code, CODES.APPROVAL_MISSING);
  assert.equal(result.clearance.status, 'NONE');
});

test('demo story: approve, then a new lesson expires the approval, then re-review', () => {
  const versions = { 'payments-db': 2 };
  const before = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions });
  const clearance = approve(before);
  assert.deepEqual(clearance.stamp, { components: { 'payments-db': 2 }, lessons: ['L1', 'L2'], attestations: ['A1'] });

  const cleared = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, versions });
  assert.equal(cleared.gate.pass, true);
  assert.equal(cleared.gate.code, CODES.CLEARED);
  assert.equal(cleared.clearance.status, 'VALID');

  // A second incident: the team confirms a third lesson for payments-db.
  const after = evaluate({
    item: pay48(),
    lessons: [lockTimeout, rollbackPlan, replicaLag],
    attestations: attested,
    clearance,
    versions: { 'payments-db': 3 },
  });
  assert.equal(after.gate.pass, false);
  assert.equal(after.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(after.gate.lesson.id, 'L3');
  assert.equal(after.clearance.status, 'EXPIRED');
  assert.match(after.gate.message, new RegExp(`\\(payments-db v2 → v3, stamp ${stampHash(clearance.stamp)}\\)`));
  // Re-review shows only what is new since the approval.
  assert.deepEqual(after.lessons.filter((lesson) => lesson.novelty).map((lesson) => lesson.id), ['L3']);

  // The developer attests the new check and a reviewer approves again.
  const attestedAgain = [...attested, { id: 'A3', checkId: 'C3' }];
  const reviewed = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attestedAgain, clearance, versions: { 'payments-db': 3 } });
  assert.equal(reviewed.gate.code, CODES.KNOWLEDGE_CHANGED, 'still expired until a new approval');
  const decision = approvalDecision({ evaluation: reviewed, reviewer: 'r', assignee: 'a', allowSelfApproval: false });
  assert.deepEqual(decision, { ok: true, code: null, selfApproved: false });
  const renewed = approve(reviewed, 'K2');
  const final = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attestedAgain, clearance: renewed, versions: { 'payments-db': 3 } });
  assert.equal(final.gate.code, CODES.CLEARED);
});

test('a retired lesson does not expire the approval', () => {
  const before = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: attested });
  const clearance = approve(before);
  const after = evaluate({ item: pay48(), lessons: [lockTimeout, { ...rollbackPlan, state: 'RETIRED' }], attestations: attested, clearance });
  assert.equal(after.gate.code, CODES.CLEARED);
});

test('adding a component with lessons after the approval: SCOPE_CHANGED', () => {
  const before = evaluate({ item: pay48(), lessons: [lockTimeout, cacheLesson], attestations: attested });
  const clearance = approve(before);
  const item = pay48({ components: ['checkout-cache', 'payments-db'] });
  const after = evaluate({ item, lessons: [lockTimeout, cacheLesson], attestations: attested, clearance });
  assert.equal(after.gate.code, CODES.SCOPE_CHANGED);
  assert.equal(after.gate.lesson.id, 'L4');
  assert.match(after.gate.message, /component checkout-cache was added/);
});

test('adding a component without lessons keeps the approval', () => {
  const before = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested });
  const clearance = approve(before);
  const after = evaluate({ item: pay48({ components: ['docs', 'payments-db'] }), lessons: [lockTimeout], attestations: attested, clearance });
  assert.equal(after.gate.code, CODES.CLEARED);
});

test('knowledge change wins over scope change and over open checks', () => {
  const before = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested });
  const clearance = approve(before);
  const item = pay48({ components: ['checkout-cache', 'payments-db'] });
  const after = evaluate({ item, lessons: [lockTimeout, cacheLesson, replicaLag], attestations: attested, clearance });
  assert.equal(after.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(after.openChecks, 2);
});

test('re-attesting after the approval: EVIDENCE_CHANGED', () => {
  const before = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested });
  const clearance = approve(before);
  const after = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: [{ id: 'A9', checkId: 'C1' }], clearance });
  assert.equal(after.gate.code, CODES.EVIDENCE_CHANGED);
  assert.equal(after.clearance.status, 'EXPIRED');
});

test('withdrawing an attestation after the approval reopens the check', () => {
  const before = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested });
  const clearance = approve(before);
  const after = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: [], clearance });
  assert.equal(after.gate.code, CODES.CHECKS_OPEN);
  assert.equal(after.clearance.status, 'VALID');
});

test('field rules: non-empty values pass, unknown rules fail closed', () => {
  const fieldLesson = {
    ...lockTimeout,
    checks: [
      { id: 'F1', kind: 'FIELD_RULE', title: 'Rollback plan filled', rule: { type: 'field', fieldId: 'customfield_1' } },
      { id: 'F2', kind: 'FIELD_RULE', title: 'Future rule', rule: { type: 'regex' } },
    ],
  };
  const filled = evaluate({ item: pay48({ fields: { customfield_1: doc(paragraph('Revert migration 42')) } }), lessons: [fieldLesson] });
  assert.equal(filled.lessons[0].checks[0].passed, true);
  assert.equal(filled.lessons[0].checks[1].reason, 'UNKNOWN_RULE');
  const empty = evaluate({ item: pay48({ fields: { customfield_1: doc(paragraph('  ')) } }), lessons: [fieldLesson] });
  assert.equal(empty.lessons[0].checks[0].reason, 'FIELD_EMPTY');
});

test('isEmptyValue', () => {
  for (const value of [null, undefined, '', '  ', [], doc()]) assert.equal(isEmptyValue(value), true);
  for (const value of ['x', ['a'], { value: 'Yes' }, 0, doc(paragraph('x'))]) assert.equal(isEmptyValue(value), false);
});

test('labels compare case-insensitively', () => {
  const result = evaluate({ item: pay48({ labels: ['Rollback-Plan'] }), lessons: [rollbackPlan] });
  assert.equal(result.openChecks, 0);
});

test('approval rules: self-approval, nothing to approve, already cleared', () => {
  const ready = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested });
  assert.deepEqual(approvalDecision({ evaluation: ready, reviewer: 'a', assignee: 'a', allowSelfApproval: false }), { ok: false, code: 'SELF_APPROVAL_NOT_ALLOWED' });
  assert.deepEqual(approvalDecision({ evaluation: ready, reviewer: 'a', assignee: 'a', allowSelfApproval: true }), { ok: true, code: null, selfApproved: true });
  assert.deepEqual(approvalDecision({ evaluation: ready, reviewer: 'a', assignee: null, allowSelfApproval: false }), { ok: true, code: null, selfApproved: false });

  const open = evaluate({ item: pay48(), lessons: [lockTimeout] });
  assert.equal(approvalDecision({ evaluation: open, reviewer: 'r', assignee: 'a' }).code, CODES.CHECKS_OPEN);

  const none = evaluate({ item: pay48({ components: [] }), lessons: [lockTimeout] });
  assert.equal(approvalDecision({ evaluation: none, reviewer: 'r', assignee: 'a' }).code, 'NOTHING_TO_APPROVE');

  const cleared = evaluate({ item: pay48(), lessons: [lockTimeout], attestations: attested, clearance: approve(ready) });
  assert.equal(approvalDecision({ evaluation: cleared, reviewer: 'r', assignee: 'a' }).code, 'ALREADY_CLEARED');
});

test('revoking follows the assignee rule of approving, and nothing else of it', () => {
  assert.deepEqual(revokeDecision({ reviewer: 'a', assignee: 'a', allowSelfApproval: false }), { ok: false, code: 'SELF_APPROVAL_NOT_ALLOWED' });
  assert.deepEqual(revokeDecision({ reviewer: 'a', assignee: 'a', allowSelfApproval: true }), { ok: true, code: null });
  assert.deepEqual(revokeDecision({ reviewer: 'r', assignee: 'a', allowSelfApproval: false }), { ok: true, code: null });
  assert.deepEqual(revokeDecision({ reviewer: 'a', assignee: null, allowSelfApproval: false }), { ok: true, code: null });
  // A switch stored as anything but true counts as off.
  assert.equal(revokeDecision({ reviewer: 'a', assignee: 'a', allowSelfApproval: undefined }).ok, false);
});

test('the fail-closed message names the code and the item', () => {
  assert.match(unverifiableMessage('PAY-48'), /^Lessonlock: CHECKS_UNVERIFIABLE\. The checks on PAY-48/);
});

test('the stamp hash: canonical, short, quoted by the evaluation and the messages', () => {
  const versions = { 'payments-db': 2 };
  const before = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions });
  const clearance = approve(before);
  const hash = stampHash(clearance.stamp);
  assert.match(hash, new RegExp(`^[0-9a-f]{${STAMP_HASH_LENGTH}}$`));
  // Key order does not matter, content does.
  const reordered = { attestations: ['A1'], lessons: ['L1', 'L2'], components: { 'payments-db': 2 } };
  assert.equal(canonicalStamp(reordered), '{"attestations":["A1"],"components":{"payments-db":2},"lessons":["L1","L2"]}');
  assert.equal(stampHash(reordered), hash);
  assert.notEqual(stampHash({ ...clearance.stamp, lessons: ['L1'] }), hash);
  assert.notEqual(stampHash({ ...clearance.stamp, components: { 'payments-db': 3 } }), hash);
  // A stamp that could not be parsed still gets a hash, of the empty stamp.
  assert.equal(stampHash({ components: {}, lessons: [], attestations: [] }), stampHash({ lessons: [], attestations: [], components: {} }));

  const cleared = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, versions });
  assert.equal(cleared.clearance.stampHash, hash);
  assert.deepEqual(cleared.clearance.stampedVersions, { 'payments-db': 2 });
  assert.match(cleared.gate.message, new RegExp(`\\(stamp ${hash}\\)\\.$`));
  assert.equal(evaluate({ item: pay48(), lessons: [lockTimeout] }).clearance.stampHash, undefined, 'no approval, no stamp');
});
