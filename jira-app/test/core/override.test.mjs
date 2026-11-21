import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import { OUTPUTS, outputFor } from '../../src/core/companion.js';
import { answerFor, DECISIONS } from '../../src/core/disclosure.js';
import { approvalDecision, buildStamp, CODES, evaluate, OVERRIDABLE } from '../../src/core/evaluate.js';
import { InputError } from '../../src/core/input.js';
import { isOverridden, overrideComment, overrideDecision, parseOverrideReason, standingOverride } from '../../src/core/override.js';
import { lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const override = (extra = {}) => ({
  id: 'O1',
  grantedBy: '557058:admin',
  reason: 'Hotfix for the outage, reviewed on the call',
  code: CODES.CHECKS_OPEN,
  versions: { 'payments-db': 2 },
  grantedAt: '2026-11-20T11:00:00.000Z',
  expiresAt: '2026-11-21T11:00:00.000Z',
  consumedAt: null,
  revokedAt: null,
  ...extra,
});
const attested = [{ id: 'A1', checkId: 'C1' }];

// The five blocks an override may lift, each produced the usual way.
const blocks = () => {
  const before = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', stamp: buildStamp(before) };
  return {
    [CODES.CHECKS_OPEN]: { item: pay48({ id: '10048' }), lessons: [lockTimeout] },
    [CODES.APPROVAL_MISSING]: { item: pay48({ id: '10048' }), lessons: [lockTimeout], attestations: attested },
    [CODES.KNOWLEDGE_CHANGED]: { item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance },
    [CODES.SCOPE_CHANGED]: {
      item: pay48({ id: '10048', components: ['payments-db', 'cache'] }),
      lessons: [lockTimeout, rollbackPlan, { ...replicaLag, components: ['cache'] }],
      attestations: attested,
      clearance,
    },
    [CODES.EVIDENCE_CHANGED]: { item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: [{ id: 'A2', checkId: 'C1' }], clearance },
  };
};

test('a standing override lets each kind of block through once, as OVERRIDDEN, and keeps what it overrode', () => {
  for (const [code, input] of Object.entries(blocks())) {
    assert.equal(evaluate(input).gate.code, code, `fixture for ${code}`);
    const evaluation = evaluate({ ...input, override: override() });
    assert.equal(evaluation.gate.code, CODES.OVERRIDDEN, code);
    assert.equal(evaluation.gate.pass, true);
    assert.equal(evaluation.gate.overridden, code);
    assert.match(evaluation.gate.message, new RegExp(`PAY-48 passes once: a project admin overrode the block \\(${code}\\) for one transition, until 2026-11-21T11:00:00.000Z\\.`));
    assert.deepEqual(evaluation.override, { id: 'O1', expiresAt: '2026-11-21T11:00:00.000Z' });
    assert.equal(isOverridden(evaluation), true);
    // The checks and the approval are what they were: still no approving with open checks.
    if (code === CODES.CHECKS_OPEN) assert.equal(approvalDecision({ evaluation, reviewer: 'r', assignee: null }).code, CODES.CHECKS_OPEN);
  }
  assert.equal(OVERRIDABLE.size, 5);
  // Nothing to override: a pass stays what it is, the override unused.
  const none = evaluate({ item: pay48({ components: [] }), lessons: [lockTimeout], override: override() });
  assert.equal(none.gate.code, CODES.NO_LESSONS);
  assert.equal(none.override, null);
});

test('an override stands until it is used, revoked or lapses, or the team learns something', () => {
  const versions = { 'payments-db': 2 };
  assert.equal(standingOverride(override(), versions, NOW).override.id, 'O1');
  assert.equal(standingOverride(null, versions, NOW).override, null);
  const why = (extra, now = NOW, current = versions) => standingOverride(override(extra), current, now).reason;
  assert.equal(why({ consumedAt: '2026-11-20T11:30:00.000Z' }), 'USED');
  assert.equal(why({ revokedAt: '2026-11-20T11:30:00.000Z' }), 'REVOKED');
  assert.equal(why({}, Date.parse('2026-11-21T11:00:00Z')), 'EXPIRED');
  assert.equal(why({ expiresAt: 'not a time' }), 'EXPIRED');
  assert.equal(why({}, NOW, { 'payments-db': 3 }), 'KNOWLEDGE_CHANGED');
  // A component added since counts when it has lessons, not when it has none.
  assert.equal(why({}, NOW, { 'payments-db': 2, cache: 1 }), 'KNOWLEDGE_CHANGED');
  assert.equal(why({}, NOW, { 'payments-db': 2, cache: 0 }), null);
});

test('who may override: a project admin, with the setting on, on a block, once, not on their own work item', () => {
  const blocked = evaluate(blocks()[CODES.CHECKS_OPEN]);
  const base = { enabled: true, isProjectAdmin: true, admin: 'a', assignee: 'b', allowSelfApproval: false, evaluation: blocked, standing: null };
  assert.deepEqual(overrideDecision(base), { ok: true, code: null });
  assert.equal(overrideDecision({ ...base, enabled: false }).code, 'OVERRIDE_DISABLED');
  assert.equal(overrideDecision({ ...base, isProjectAdmin: false }).code, 'NOT_PROJECT_ADMIN');
  assert.equal(overrideDecision({ ...base, standing: override() }).code, 'OVERRIDE_STANDING');
  assert.equal(overrideDecision({ ...base, assignee: 'a' }).code, 'SELF_APPROVAL_NOT_ALLOWED');
  assert.equal(overrideDecision({ ...base, assignee: 'a', allowSelfApproval: true }).ok, true);
  const passes = evaluate({ item: pay48({ components: [] }), lessons: [] });
  assert.equal(overrideDecision({ ...base, evaluation: passes }).code, 'NOT_BLOCKED');
  const unreadable = { ...blocked, gate: { pass: false, code: CODES.CHECKS_UNVERIFIABLE } };
  assert.equal(overrideDecision({ ...base, evaluation: unreadable }).code, 'NOT_BLOCKED');
});

test('the reason is required and kept as typed', () => {
  assert.equal(parseOverrideReason('  Hotfix for the outage  '), 'Hotfix for the outage');
  for (const bad of ['', 'too short', 'x'.repeat(2001), null]) {
    assert.throws(() => parseOverrideReason(bad), InputError, String(bad).slice(0, 20));
  }
  const comment = JSON.stringify(overrideComment('Hotfix for the outage', '2026-11-21T11:00:00.000Z'));
  assert.match(comment, /Lessonlock block overridden for one transition: /);
  assert.match(comment, /Hotfix for the outage/);
  assert.match(comment, /lapses at 2026-11-21T11:00:00.000Z/);
});

test('outside: AI answers name the code, never the reason; Bitbucket keeps the merge blocked; the audit log reads', () => {
  const evaluation = evaluate({ ...blocks()[CODES.APPROVAL_MISSING], override: override() });
  for (const [decision, level] of [[DECISIONS.SENT, 'OPEN'], [DECISIONS.MINIMIZED, 'SEALED']]) {
    const answer = answerFor({ decision, evaluation, level });
    assert.match(answer, /OVERRIDDEN/, decision);
    assert.doesNotMatch(answer, /Hotfix|557058/, decision);
  }
  assert.equal(OUTPUTS[CODES.OVERRIDDEN], 'overridden');
  assert.equal(outputFor(CODES.OVERRIDDEN), 'overridden');
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, /- key: overridden\n\s+statusCode: 200\n\s+contentType: application\/json\n\s+body: '\{"code":"OVERRIDDEN","pass":false\}'/);
  const line = (action, detail) => describeAudit({ action, actor: action === 'OVERRIDE_USED' ? null : 'a', detail }).detail;
  assert.equal(
    line('OVERRIDE_GRANTED', { key: 'PAY-48', code: 'CHECKS_OPEN', reason: 'Hotfix for the outage', versions: { 'payments-db': 2 }, expiresAt: '2026-11-21T11:00:00.000Z', comment: true }),
    'over CHECKS_OPEN; reason: Hotfix for the outage; at payments-db v2; until 2026-11-21T11:00:00.000Z; comment posted',
  );
  assert.equal(line('OVERRIDE_USED', { key: 'PAY-48', code: 'CHECKS_OPEN', from: '10003', to: '10005' }), 'CHECKS_OPEN let through; transition 10003 → 10005');
  assert.equal(line('OVERRIDE_REVOKED', { key: 'PAY-48' }), 'before it was used');
  assert.equal(
    describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'allowProjectAdminOverride', value: true } }).detail,
    'Overrides of a block by project admins allowed',
  );
});

test('a reason of zero-width characters, or padded with them, is too short; control and text-direction characters are refused', () => {
  const ZW = '\u200b';
  for (const bad of [ZW.repeat(20), `${ZW}${' '.repeat(12)}${ZW}`, `${ZW}Hotfix${ZW}`]) {
    assert.throws(() => parseOverrideReason(bad), /at least 10 characters/, JSON.stringify(bad));
  }
  for (const bad of ['Hotfix for the \u202Eoutage now', 'Hotfix for the outage\u0007 now', 'Hotfix for the \u2066outage\u2069 now']) {
    assert.throws(() => parseOverrideReason(bad), /control or text-direction characters/, JSON.stringify(bad));
  }
  // Zero-width characters inside an otherwise long enough reason stay as typed; tabs and line breaks are allowed.
  assert.equal(parseOverrideReason(`Hotfix for${ZW} the outage`), `Hotfix for${ZW} the outage`);
  assert.equal(parseOverrideReason('Hotfix for the outage:\n\tsee the incident'), 'Hotfix for the outage:\n\tsee the incident');
});
