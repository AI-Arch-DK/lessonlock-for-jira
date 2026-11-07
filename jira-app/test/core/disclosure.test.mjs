import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAudit } from '../../src/core/audit.js';
import { answerFor, CALLERS, DECISIONS, disclosureFor, minimalSummary, summarize } from '../../src/core/disclosure.js';
import { buildStamp, evaluate } from '../../src/core/evaluate.js';
import { responseLevel } from '../../src/core/privacy.js';
import { lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

const attested = [{ id: 'A1', checkId: 'C1' }];

// PAY-48 approved at v2, then L3 confirmed: KNOWLEDGE_CHANGED with one open check.
const expired = () => {
  const before = evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', stamp: buildStamp(before) };
  return evaluate({ item: pay48(), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, versions: { 'payments-db': 3 } });
};

test('the matrix: Rovo gets less only when SEALED, MCP gets nothing when SEALED', () => {
  const table = Object.fromEntries(['rovo', 'mcp'].map((caller) => [caller, ['OPEN', 'FILTERED', 'SEALED'].map((level) => disclosureFor(caller, level))]));
  assert.deepEqual(table, {
    rovo: ['SENT', 'SENT', 'MINIMIZED'],
    mcp: ['SENT', 'MINIMIZED', 'DENIED'],
  });
  assert.equal(disclosureFor('someone', 'OPEN'), DECISIONS.DENIED);
  assert.equal(disclosureFor(CALLERS.ROVO, 'PUBLIC'), DECISIONS.DENIED);
});

test('the level of an answer: the work item and every lesson source, the strictest wins', () => {
  const levels = { 10: 'OPEN', 20: 'SEALED', 30: 'FILTERED' };
  assert.equal(responseLevel({ itemProjectId: '10', sourceProjectIds: [], levels }), 'OPEN');
  assert.equal(responseLevel({ itemProjectId: '10', sourceProjectIds: ['10', '30'], levels }), 'FILTERED');
  assert.equal(responseLevel({ itemProjectId: '10', sourceProjectIds: ['20'], levels }), 'SEALED', 'a lesson from a SEALED incident project');
  assert.equal(responseLevel({ itemProjectId: '40', sourceProjectIds: [], levels }), 'FILTERED', 'default');
  assert.equal(responseLevel({ itemProjectId: '10', sourceProjectIds: [null], levels }), 'SEALED', 'unreadable source');
  assert.equal(responseLevel({ itemProjectId: null, sourceProjectIds: [], levels }), 'SEALED');
});

test('the full answer is the evaluation the panel shows', () => {
  const evaluation = expired();
  const full = summarize(evaluation);
  assert.equal(full.transition.code, 'KNOWLEDGE_CHANGED');
  assert.equal(full.approval.stamp, evaluation.clearance.stampHash);
  assert.match(full.approval.stamp, /^[0-9a-f]{12}$/);
  assert.deepEqual(full.approval.stampedVersions, { 'payments-db': 2 });
  assert.equal(minimalSummary(evaluation, 'SEALED').approval.stamp, evaluation.clearance.stampHash, 'the hash names nothing, so it is minimized too');
  assert.deepEqual(full.lessons.map((lesson) => lesson.title), [lockTimeout.title, rollbackPlan.title, replicaLag.title]);
  assert.equal(full.lessons[2].newSinceApproval, true);
});

test('the minimized answer has the status and counts, and no names', () => {
  const evaluation = expired();
  const text = answerFor({ decision: DECISIONS.MINIMIZED, evaluation, level: 'SEALED' });
  const minimal = JSON.parse(text);
  assert.deepEqual(minimal, minimalSummary(evaluation, 'SEALED'));
  assert.deepEqual(minimal.transition.allowed, false);
  assert.equal(minimal.transition.code, 'KNOWLEDGE_CHANGED');
  assert.deepEqual(minimal.counts, { lessons: 3, openChecks: 1, newSinceApproval: 1 });
  for (const secret of ['payments-db', 'lock_timeout', 'rollback', 'replica', 'Replica', 'Migration']) {
    assert.ok(!text.includes(secret), `"${secret}" must not appear`);
  }
});

test('the minimized answer says the stamp hash is not withheld, and only when there is one', () => {
  const evaluation = expired();
  const { withheld } = minimalSummary(evaluation, 'SEALED');
  assert.ok(withheld.includes(`stamp hash ${evaluation.clearance.stampHash} names nothing and is not withheld`));
  const noApproval = { ...evaluation, clearance: { ...evaluation.clearance, stampHash: undefined } };
  assert.doesNotMatch(minimalSummary(noApproval, 'SEALED').withheld, /stamp/);
  assert.equal(minimalSummary(noApproval, 'SEALED').approval.stamp, null);
});

test('a denied answer says nothing about the work item but its key and the level', () => {
  const text = answerFor({ decision: DECISIONS.DENIED, evaluation: expired(), level: 'SEALED' });
  assert.match(text, /^Lessonlock does not share anything about PAY-48/);
  assert.doesNotMatch(text, /KNOWLEDGE_CHANGED|payments-db|replica/i);
});

test('audit lines for AI client requests', () => {
  const mcp = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { client: 'mcp', level: 'SEALED', decision: 'DENIED', bytes: 160 } });
  assert.deepEqual(mcp, { label: 'AI client request', detail: 'External AI client (MCP); SEALED; denied; 160 characters', by: 'unnamed' });
  const rovo = describeAudit({ action: 'AI_ACCESS', actor: 'a', detail: { client: 'rovo', level: 'FILTERED', decision: 'SENT', bytes: 900 } });
  assert.equal(rovo.by, 'user');
  assert.match(rovo.detail, /^Rovo agent; FILTERED; full status sent/);
});
