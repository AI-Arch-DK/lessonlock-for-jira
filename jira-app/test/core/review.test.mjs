import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import { confirmationDecision } from '../../src/core/evaluate.js';
import { suggestChecks } from '../../src/core/extract.js';
import { InputError, scanFields } from '../../src/core/input.js';
import {
  approvalToEnd,
  MAX_REASON,
  parseReason,
  reviewDedupeText,
  reviewProposal,
  sendBackComment,
  sendBackDecision,
  standingSendBack,
} from '../../src/core/review.js';

const evaluation = (status, lessons = 1, openChecks = 0) => ({ lessons: Array.from({ length: lessons }, (_, i) => ({ id: `L${i}` })), openChecks, clearance: { status } });
const decide = (overrides = {}) => sendBackDecision({ evaluation: evaluation('NONE'), reviewer: 'rev', assignee: 'dev', allowSelfApproval: false, ...overrides });
const REASON = 'The migration still takes a table lock: set lock_timeout before release.';

test('stretch 7: who may send a work item back — whoever may approve it', () => {
  assert.deepEqual(decide(), { ok: true, code: null });
  assert.deepEqual(decide({ evaluation: evaluation('EXPIRED') }), { ok: true, code: null }, 'an expired approval');
  assert.deepEqual(decide({ evaluation: evaluation('NONE', 1, 2) }), { ok: true, code: null }, 'open checks do not stop it');
  assert.equal(decide({ evaluation: evaluation('VALID') }).code, 'SEND_BACK_APPROVED', 'a current approval is revoked first');
  assert.equal(decide({ evaluation: evaluation('NONE', 0) }).code, 'NOTHING_TO_APPROVE', 'no lessons, no review');
  assert.equal(decide({ reviewer: 'dev' }).code, 'SELF_APPROVAL_NOT_ALLOWED', 'not the assignee');
  assert.deepEqual(decide({ reviewer: 'dev', allowSelfApproval: true }), { ok: true, code: null });
  assert.deepEqual(decide({ assignee: null }), { ok: true, code: null }, 'unassigned: anyone who may edit');
});

test('stretch 7: a send-back ends an expired approval, never a current one', () => {
  const withClearance = (status, id = 'K1') => ({ lessons: [{ id: 'L0' }], openChecks: 0, clearance: { status, id } });
  assert.equal(approvalToEnd(withClearance('EXPIRED')), 'K1', 'the expired approval it judged, by its ID');
  assert.equal(approvalToEnd(withClearance('VALID')), null, 'a current approval is revoked first');
  assert.equal(approvalToEnd({ lessons: [], clearance: { status: 'NONE', reason: null } }), null, 'no approval');
  assert.equal(approvalToEnd(withClearance('EXPIRED', null)), null, 'without an ID nothing is ended');
  assert.equal(approvalToEnd(undefined), null);
});

test('stretch 7: the reason is required, kept word for word', () => {
  assert.equal(parseReason(`  ${REASON}\n`), REASON);
  for (const bad of ['', 'too short', null, 42]) assert.throws(() => parseReason(bad), InputError, String(bad));
  assert.equal(parseReason('x'.repeat(MAX_REASON)).length, MAX_REASON);
  assert.throws(() => parseReason('x'.repeat(MAX_REASON + 1)), /at most 2000 characters/);
});

test('stretch 7: the proposed lesson is the reason, for the work item\'s components', () => {
  const proposal = reviewProposal(REASON, suggestChecks);
  assert.equal(proposal.statement, REASON);
  assert.equal(proposal.excerpt, REASON, 'its quote is the reason word for word');
  assert.equal(proposal.title, REASON);
  assert.ok(proposal.checks.length >= 1);
  assert.equal(reviewProposal('x'.repeat(300), suggestChecks).title.length, 120);
  assert.equal(reviewDedupeText(REASON), `review:${REASON}`);
  // Rule O: the reviewer, its proposer, does not confirm it.
  assert.equal(confirmationDecision({ proposer: 'rev', confirmer: 'rev', allowSelfApproval: false }).code, 'SELF_CONFIRMATION_NOT_ALLOWED');
});

test('stretch 7: a send-back stands until the work item is approved again', () => {
  const sendBack = { reviewer: 'rev', reason: REASON, lessonId: 'L9', sentAt: '2026-11-09T10:00:00.000Z' };
  assert.equal(standingSendBack(null, null), null);
  assert.equal(standingSendBack(sendBack, null), sendBack, 'never approved');
  assert.equal(standingSendBack(sendBack, '2026-11-09T09:00:00.000Z'), sendBack, 'approved before it');
  assert.equal(standingSendBack(sendBack, '2026-11-09T11:00:00.000Z'), null, 'approved after it');
});

test('stretch 7: the reviewer\'s comment and the audit lines', () => {
  const comment = sendBackComment(REASON);
  assert.equal(comment.type, 'doc');
  assert.ok(JSON.stringify(comment).includes(REASON));
  assert.match(JSON.stringify(comment), /can be approved again once this is addressed/);
  const line = (detail) => describeAudit({ action: 'APPROVAL_SENT_BACK', actor: 'rev', detail }).detail;
  assert.equal(line({ reason: REASON, lessonId: 'L9', comment: true }), `reason: ${REASON}; proposed as a lesson; comment posted`);
  assert.equal(line({ reason: REASON, comment: false, personal: ['email'] }), `reason: ${REASON}; the comment could not be posted; possible personal data: email`);
  assert.equal(
    line({ reason: REASON, notProposed: 'NOT_EDITOR', endedApproval: { stamp: 'abc123def456', versions: { 'payments-db': 2 } }, comment: true }),
    `reason: ${REASON}; not proposed as a lesson: the reviewer may not edit the work item; expired approval ended (stamp abc123def456, approved at payments-db v2); comment posted`,
  );
  assert.equal(line({ reason: REASON, endedApproval: {}, comment: true }), `reason: ${REASON}; expired approval ended; comment posted`);
  assert.equal(describeAudit({ action: 'APPROVAL_SENT_BACK', actor: 'rev', detail: {} }).label, 'Sent back from review');
  assert.equal(describeAudit({ action: 'LESSON_PROPOSED', actor: 'rev', detail: { extractor: 'review' } }).detail, 'from a review');
  assert.match(describeAudit({ action: 'LESSON_BLOCKED', actor: 'rev', detail: { path: 'review', kinds: [], fields: ['reason'] } }).detail, /^reason for sending a work item back/);
  // A reason is not a lesson: the entry and the refusal say so (seen live 2026-11-09).
  assert.equal(describeAudit({ action: 'LESSON_BLOCKED', actor: 'rev', detail: { path: 'review' } }).label, 'Reason not stored: it looked like it held a secret');
  assert.equal(describeAudit({ action: 'LESSON_BLOCKED', actor: 'adm', detail: { path: 'override' } }).label, 'Reason not stored: it looked like it held a secret');
  assert.equal(describeAudit({ action: 'LESSON_BLOCKED', actor: 'rev', detail: { path: 'manual' } }).label, 'Lesson not stored: it looked like it held a secret');
  const input = readFileSync(new URL('../../src/resolvers/lessoninput.js', import.meta.url), 'utf8');
  assert.match(input, /review: 'the reason is posted as your comment, shown in the panel, kept in the audit log and may become a lesson'/);
  assert.match(input, /WHY_NO_SECRET\[path\] \?\? WHY_NO_SECRET_IN_A_LESSON/);
  // A reason with a key in it is blocked by the scan before anything is stored.
  const key = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
  assert.deepEqual(scanFields({ reason: `rotate ${key} first` }).fields.secrets, ['reason']);
});

test('stretch 7: the resolver scans before it stores; the gate never reads send-backs', () => {
  const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
  const source = read('resolvers/index.js');
  const sendBack = source.slice(source.indexOf("define('sendBack'"), source.indexOf("define('revoke'"));
  // Visible, and the reviewer passes the admin's rule (decision S3), first.
  assert.ok(sendBack.indexOf('reviewed(context)') >= 0 && sendBack.indexOf('reviewed(context)') < sendBack.indexOf('sendBackDecision('), 'visible and a reviewer first');
  assert.ok(sendBack.indexOf("refuseSecrets({ fields: { reason }, path: 'review'") < sendBack.indexOf('createProposal('));
  assert.ok(sendBack.indexOf('refuseSecrets(') < sendBack.indexOf('addSendBack('));
  // The lesson needs Edit issues, asked before it is proposed.
  assert.ok(sendBack.indexOf('userCanEdit(item.id)') >= 0 && sendBack.indexOf('userCanEdit(item.id)') < sendBack.indexOf('createProposal('));
  assert.match(sendBack, /extractor: 'review'/);
  assert.match(sendBack, /addUserComment\(item\.id, sendBackComment\(reason\)\)/);
  for (const path of ['gate.js', 'service.js', 'core/evaluate.js', 'store/items.js', 'rovo.js']) {
    assert.doesNotMatch(read(path), /review_sendbacks|latestSendBack|sendBack/, path);
  }
});
