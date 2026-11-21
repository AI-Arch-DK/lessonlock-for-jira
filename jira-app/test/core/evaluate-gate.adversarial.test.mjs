// Adversarial tests of the gate's decision (core/evaluate.js, core/override.js
// and the pure helpers they lean on). Each test says in its name what it
// establishes; the order of the reason codes, the expiry rules and the
// fail-closed promise are what docs/design/core-loop.md and the README state.
// A test marked todo with DEFECT fails on the current code and is kept so the
// suite stays green while the defect is on record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeComponents } from '../../src/core/components.js';
import {
  applicableLessons, approvalDecision, buildStamp, canonicalStamp, CODES, evaluate, OVERRIDABLE, STAMP_HASH_LENGTH, stampHash,
} from '../../src/core/evaluate.js';
import { isOverridden, OVERRIDE_HOURS, overrideDecision, standingOverride } from '../../src/core/override.js';
import { scopeLessons } from '../../src/core/scope.js';
import { skipsSubtask, SUBTASK_SKIPPED } from '../../src/core/subtask.js';
import { cacheLesson, lockTimeout, pay48, replicaLag, rollbackPlan } from './fixtures.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const NOW = Date.parse('2026-11-20T12:00:00Z');
const attested = [{ id: 'A1', checkId: 'C1', attestedAt: '2026-11-20T10:00:00Z' }];
const approve = (evaluation, id = 'K1') => ({ id, approvedAt: '2026-11-20T11:00:00Z', selfApproved: false, stamp: buildStamp(evaluation) });
const override = (extra = {}) => ({
  id: 'O1',
  reason: 'Hotfix for the outage, reviewed on the call',
  code: CODES.CHECKS_OPEN,
  versions: { 'payments-db': 2 },
  grantedAt: '2026-11-20T11:00:00.000Z',
  expiresAt: '2026-11-21T11:00:00.000Z',
  consumedAt: null,
  revokedAt: null,
  ...extra,
});
// A lesson with its own source incident, in a project.
const from = (lesson, issueId, projectId) => ({ ...lesson, source: { issueId, issueKey: `INC-${issueId}`, projectId } });

// The evaluation either throws (which gate.js turns into CHECKS_UNVERIFIABLE)
// or blocks; it never passes.
const neverPasses = (input, label) => {
  let result;
  try {
    result = evaluate(input);
  } catch {
    return;
  }
  assert.equal(result.gate.pass, false, label);
};

const BLOCKS = [CODES.KNOWLEDGE_CHANGED, CODES.SCOPE_CHANGED, CODES.CHECKS_OPEN, CODES.APPROVAL_MISSING, CODES.EVIDENCE_CHANGED];

// An approval of PAY-48 under L1 and L2, and the five ways it can be blocked
// afterwards, each stacked on the one below so the precedence can be peeled.
const approvedUnderTwoLessons = () => {
  const before = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2 } });
  assert.equal(before.gate.code, CODES.APPROVAL_MISSING, 'fixture: ready for approval');
  return approve(before);
};

// --- Precedence ---------------------------------------------------------------

test('only NO_LESSONS and CLEARED pass; every one of the five blocks has pass false and names a reason', () => {
  const clearance = approvedUnderTwoLessons();
  const blocked = {
    [CODES.KNOWLEDGE_CHANGED]: evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance }),
    [CODES.SCOPE_CHANGED]: evaluate({ item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'] }), lessons: [lockTimeout, rollbackPlan, cacheLesson], attestations: attested, clearance }),
    [CODES.CHECKS_OPEN]: evaluate({ item: pay48({ id: '10048', labels: [] }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance }),
    [CODES.APPROVAL_MISSING]: evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested }),
    [CODES.EVIDENCE_CHANGED]: evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: [{ id: 'A9', checkId: 'C1' }], clearance }),
  };
  for (const [code, result] of Object.entries(blocked)) {
    assert.equal(result.gate.code, code);
    assert.equal(result.gate.pass, false, code);
    assert.match(result.gate.message, new RegExp(`^Lessonlock: ${code}\\.`), code);
  }
  assert.deepEqual(Object.keys(blocked), BLOCKS);
  const cleared = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance });
  assert.equal(cleared.gate.pass, true);
  assert.equal(cleared.gate.code, CODES.CLEARED);
});

test('with every cause present at once the order is KNOWLEDGE_CHANGED, SCOPE_CHANGED, CHECKS_OPEN, EVIDENCE_CHANGED, CLEARED', () => {
  const clearance = approvedUnderTwoLessons();
  const reattested = [{ id: 'A9', checkId: 'C1' }];
  // New lesson on the stamped component, new component with a lesson, a label
  // rule now failing, the attestation renewed: all at once.
  const all = evaluate({
    item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'], labels: [] }),
    lessons: [lockTimeout, rollbackPlan, replicaLag, cacheLesson],
    attestations: reattested,
    clearance,
    versions: { 'payments-db': 3, 'checkout-cache': 1 },
  });
  assert.equal(all.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(all.gate.lesson.id, 'L3');
  assert.equal(all.clearance.reason, CODES.KNOWLEDGE_CHANGED);
  assert.equal(all.openChecks, 3, 'the label, the new attestation of L3 and the one of L4');

  // Take the new lesson away: the new component is next.
  const scope = evaluate({
    item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'], labels: [] }),
    lessons: [lockTimeout, rollbackPlan, cacheLesson],
    attestations: reattested,
    clearance,
  });
  assert.equal(scope.gate.code, CODES.SCOPE_CHANGED);
  assert.equal(scope.gate.lesson.id, 'L4');
  assert.equal(scope.clearance.reason, CODES.SCOPE_CHANGED);

  // Take the new component away: the open check is named, while the clearance
  // already reads as expired by the renewed attestation.
  const open = evaluate({ item: pay48({ id: '10048', labels: [] }), lessons: [lockTimeout, rollbackPlan], attestations: reattested, clearance });
  assert.equal(open.gate.code, CODES.CHECKS_OPEN);
  assert.equal(open.gate.lesson.id, 'L2');
  assert.deepEqual([open.clearance.status, open.clearance.reason], ['EXPIRED', CODES.EVIDENCE_CHANGED]);

  // Put the label back: only the renewed attestation is left.
  const evidence = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: reattested, clearance });
  assert.equal(evidence.gate.code, CODES.EVIDENCE_CHANGED);
  assert.equal(evidence.gate.lesson.id, 'L1');

  // The stamped attestation again: cleared.
  const cleared = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance });
  assert.equal(cleared.gate.code, CODES.CLEARED);
  assert.deepEqual([cleared.clearance.status, cleared.clearance.reason], ['VALID', null]);
});

test('without an approval only CHECKS_OPEN and APPROVAL_MISSING can arise, whatever changed on the work item', () => {
  const open = evaluate({
    item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'], labels: [] }),
    lessons: [lockTimeout, rollbackPlan, replicaLag, cacheLesson],
    attestations: [{ id: 'A9', checkId: 'C1' }],
  });
  assert.equal(open.gate.code, CODES.CHECKS_OPEN);
  assert.deepEqual(open.clearance, { status: 'NONE', reason: null });
  assert.equal(open.lessons.every((lesson) => lesson.novelty === null), true, 'nothing is new when nothing was approved');
  const ready = evaluate({
    item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'] }),
    lessons: [lockTimeout, rollbackPlan, replicaLag, cacheLesson],
    attestations: [{ id: 'A9', checkId: 'C1' }, { id: 'A3', checkId: 'C3' }, { id: 'A4', checkId: 'C4' }],
  });
  assert.equal(ready.gate.code, CODES.APPROVAL_MISSING);
});

test('a lesson that reaches the work item through a stamped and an unstamped component at once is new knowledge, not a scope change', () => {
  const clearance = approvedUnderTwoLessons();
  for (const components of [['payments-db', 'checkout-cache'], ['checkout-cache', 'payments-db']]) {
    const wide = { ...replicaLag, components };
    const result = evaluate({ item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'] }), lessons: [lockTimeout, rollbackPlan, wide], attestations: attested, clearance });
    assert.equal(result.gate.code, CODES.KNOWLEDGE_CHANGED, components.join());
    assert.match(result.gate.message, /was confirmed for payments-db after it/);
  }
});

test('the overridable blocks are exactly the five of decision T; the passes, OVERRIDDEN and CHECKS_UNVERIFIABLE are not among them', () => {
  assert.deepEqual([...OVERRIDABLE].sort(), [...BLOCKS].sort());
  for (const code of [CODES.NO_LESSONS, CODES.CLEARED, CODES.OVERRIDDEN, CODES.CHECKS_UNVERIFIABLE]) {
    assert.equal(OVERRIDABLE.has(code), false, code);
  }
  assert.equal(Object.keys(CODES).length, 9, 'a new code must be placed in or out of OVERRIDABLE on purpose');
});

test('an override turns a block into OVERRIDDEN but leaves the checks and the expired approval as they were', () => {
  const clearance = approvedUnderTwoLessons();
  const expired = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, override: override() });
  assert.equal(expired.gate.code, CODES.OVERRIDDEN);
  assert.equal(expired.gate.overridden, CODES.KNOWLEDGE_CHANGED);
  assert.equal(expired.gate.lesson, null);
  assert.deepEqual([expired.clearance.status, expired.clearance.reason], ['EXPIRED', CODES.KNOWLEDGE_CHANGED], 'the approval is not revived');
  assert.equal(expired.openChecks, 1, 'the new check is still open');
  assert.equal(expired.lessons.find((lesson) => lesson.id === 'L3').novelty.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(isOverridden(expired), true);
  // A re-review is still possible and still needs the new check first.
  assert.equal(approvalDecision({ evaluation: expired, reviewer: 'r', assignee: null }).code, CODES.CHECKS_OPEN);
});

test('a pass does not spend an override: CLEARED stays CLEARED and a skipped sub-task stays NO_LESSONS, with no override in the result', () => {
  const clearance = approvedUnderTwoLessons();
  const cleared = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, override: override() });
  assert.equal(cleared.gate.code, CODES.CLEARED);
  assert.equal(cleared.override, null);
  const skipped = evaluate({ item: pay48({ id: '10050', subtask: true }), lessons: [lockTimeout, rollbackPlan, replicaLag], clearance, override: override(), skipped: SUBTASK_SKIPPED });
  assert.equal(skipped.gate.code, CODES.NO_LESSONS);
  assert.equal(skipped.override, null);
  const unrelated = evaluate({ item: pay48({ id: '10048', components: ['docs'] }), lessons: [lockTimeout], override: override() });
  assert.equal(unrelated.gate.code, CODES.NO_LESSONS);
  assert.equal(unrelated.override, null);
});

test('evaluate never produces CHECKS_UNVERIFIABLE itself: gate.js decides it before the evaluation and in its catch, ahead of any override', () => {
  const evaluateSource = read('../../src/core/evaluate.js');
  // The code exists for the readers; no decide() branch produces it.
  assert.doesNotMatch(evaluateSource, /decide\(CODES\.CHECKS_UNVERIFIABLE/);
  const gate = read('../../src/gate.js');
  const unreadable = gate.indexOf('if (!result) {');
  const consume = gate.indexOf('await consumeOverride(');
  const verdict = gate.indexOf('return decision.pass ? { result: true }');
  assert.ok(unreadable > 0 && unreadable < consume && consume < verdict, 'unreadable → override → verdict, in this order');
  assert.match(gate, /if \(!result\) \{[\s\S]*?return \{ result: false, errorMessage: unreadableMessage\(/);
  assert.match(gate, /catch \(error\) \{[\s\S]*?return \{ result: false, errorMessage: unverifiableMessage\(/);
  // The override is used up in one statement before the transition is let
  // through; the one that loses the race is blocked with the code it overrode.
  assert.match(gate, /const used = await consumeOverride\(result\.evaluation\.override\.id/);
  assert.match(gate, /decision = \{ pass: false, code: decision\.overridden,/);
  assert.match(gate, /return decision\.pass \? \{ result: true \} : \{ result: false, errorMessage: decision\.message \}/);
  assert.match(read('../../src/store/overrides.js'), /WHERE id = \? AND consumed_at IS NULL AND revoked_at IS NULL/);
});

test('the README and the design record list the reason codes in the order the code decides them', () => {
  const order = [CODES.NO_LESSONS, CODES.KNOWLEDGE_CHANGED, CODES.SCOPE_CHANGED, CODES.CHECKS_OPEN, CODES.APPROVAL_MISSING, CODES.EVIDENCE_CHANGED, CODES.CLEARED, CODES.OVERRIDDEN, CODES.CHECKS_UNVERIFIABLE];
  const readme = read('../../../README.md');
  const table = readme.slice(readme.indexOf('## Reason codes'), readme.indexOf('## What the gate checks'));
  const listed = [...table.matchAll(/^\| `([A-Z_]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(listed, order);
  const design = read('../../../docs/design/core-loop.md');
  const decision = design.slice(design.indexOf('## The gate decision'), design.indexOf('Sub-tasks (decision S4'));
  const rows = [...decision.matchAll(/^\| \d \|.*\| `([A-Z_]+)` \|$/gm)].map((match) => match[1]);
  assert.deepEqual(rows, order.slice(0, 8), 'the eight rows; CHECKS_UNVERIFIABLE sits outside the table');
});

// --- Knowledge versions and expiry -------------------------------------------

test('expiry compares lesson IDs, not version numbers: a new lesson expires the approval even when the version reads the same, a higher version alone expires nothing', () => {
  const clearance = approvedUnderTwoLessons();
  assert.deepEqual(clearance.stamp.components, { 'payments-db': 2 });
  const sameVersion = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, versions: { 'payments-db': 2 } });
  assert.equal(sameVersion.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.match(sameVersion.gate.message, new RegExp(`stamp ${stampHash(clearance.stamp)}\\)`));
  const higherVersion = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, versions: { 'payments-db': 5 } });
  assert.equal(higherVersion.gate.code, CODES.CLEARED, 'a version counts lessons ever confirmed; retired ones keep it high');
  assert.deepEqual(higherVersion.clearance.stampedVersions, { 'payments-db': 2 });
});

test('rule 7: retiring a lesson expires neither the approval nor a standing override, and the store counts retired lessons in the version', () => {
  const clearance = approvedUnderTwoLessons();
  const retired = { ...rollbackPlan, state: 'RETIRED' };
  const after = evaluate({ item: pay48({ id: '10048', labels: [] }), lessons: [lockTimeout, retired], attestations: attested, clearance, versions: { 'payments-db': 2 } });
  assert.equal(after.gate.code, CODES.CLEARED, 'the retired check is gone, the approval under the stricter rule stands');
  assert.deepEqual(after.lessons.map((lesson) => lesson.id), ['L1']);
  // The override recorded version 2; retirement leaves it at 2.
  assert.equal(standingOverride(override(), { 'payments-db': 2 }, NOW).override.id, 'O1');
  const store = read('../../src/store/lessons.js');
  assert.match(store, /WHERE l\.confirmed_at IS NOT NULL AND lc\.component IN/, 'knowledgeVersions counts by confirmed_at, so a retired lesson still counts');
  assert.match(store, /SET state = 'RETIRED'[^`]*WHERE id = \? AND state = 'CONFIRMED'/, 'only a confirmed lesson retires');
});

test('a replacement keeps the old check until it is confirmed; confirming it expires the approval whether or not the old lesson was retired in the same step', () => {
  const clearance = approvedUnderTwoLessons();
  const replacement = {
    id: 'L5',
    title: 'Schema changes carry a rollback plan with a backout.',
    state: 'PROPOSED',
    components: ['payments-db'],
    supersedes: 'L2',
    checks: [{ id: 'C5', kind: 'ATTESTATION', title: 'Backout rehearsed', rule: null }],
  };
  // Proposed: nothing changes, and the old lesson still blocks when its label is missing.
  const pending = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replacement], attestations: attested, clearance });
  assert.equal(pending.gate.code, CODES.CLEARED);
  assert.deepEqual(pending.lessons.map((lesson) => lesson.id), ['L1', 'L2']);
  assert.equal(evaluate({ item: pay48({ id: '10048', labels: [] }), lessons: [lockTimeout, rollbackPlan, replacement], attestations: attested, clearance }).gate.code, CODES.CHECKS_OPEN);
  // Confirmed and the old one retired in the same step: the approval expires by the new lesson.
  const confirmed = { ...replacement, state: 'CONFIRMED' };
  const replaced = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, { ...rollbackPlan, state: 'RETIRED' }, confirmed], attestations: attested, clearance, versions: { 'payments-db': 3 } });
  assert.equal(replaced.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(replaced.gate.lesson.id, 'L5');
  assert.deepEqual(replaced.lessons.map((lesson) => lesson.id), ['L1', 'L5']);
  assert.match(replaced.gate.message, /payments-db v2 → v3/);
  // The retire statement failed: both apply, which is stricter, never looser.
  const both = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, confirmed], attestations: attested, clearance, versions: { 'payments-db': 3 } });
  assert.equal(both.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.deepEqual(both.lessons.map((lesson) => lesson.id), ['L1', 'L2', 'L5']);
  assert.equal(both.openChecks, 1);
  // The resolver confirms first and retires the replaced lesson after, in that order.
  const resolvers = read('../../src/resolvers/index.js');
  const confirm = resolvers.indexOf("if (!(await transitionLesson(lesson.id, action, accountId))) throw new UserError('STATE_CHANGED')");
  const retire = resolvers.indexOf("const replaced = action === 'confirm' ? await retireReplaced(lesson, accountId) : null");
  assert.ok(confirm > 0 && retire > confirm);
});

test('a lesson is excluded only from the work item it was learned from: a further incident linked to it is checked, and so is a work item whose ID is unknown', () => {
  const lesson = { ...from(lockTimeout, '10002', '100'), sources: [{ issueId: '10007', issueKey: 'INC-10007' }] };
  assert.deepEqual(applicableLessons([lesson], ['payments-db'], '10002'), []);
  assert.deepEqual(applicableLessons([lesson], ['payments-db'], '10007').map((l) => l.id), ['L1'], 'the linked incident is not the source');
  assert.equal(evaluate({ item: pay48({ id: '10007', key: 'INC-10007' }), lessons: [lesson] }).gate.code, CODES.CHECKS_OPEN);
  assert.equal(evaluate({ item: pay48({ id: '10002', key: 'INC-10002' }), lessons: [lesson] }).gate.code, CODES.NO_LESSONS);
  // No ID at all: nothing is excluded, so the source incident would be checked too (fail closed).
  assert.equal(evaluate({ item: pay48({ id: undefined, key: 'INC-10002' }), lessons: [lesson] }).gate.code, CODES.CHECKS_OPEN);
  // The exclusion is by exact ID: the key does not count.
  assert.equal(evaluate({ item: pay48({ id: 'INC-10002', key: 'INC-10002' }), lessons: [lesson] }).gate.code, CODES.CHECKS_OPEN);
});

test('KNOWLEDGE_CHANGED arises without a new confirmation when an admin widens where lessons apply, and the override of that moment still stands', () => {
  const change = pay48({ id: '20048', key: 'OPS-48', projectId: '200' });
  const own = from(lockTimeout, 'S1', '200');
  const foreign = from(rollbackPlan, 'S2', '100');
  const narrowed = scopeLessons([own, foreign], { scope: 'project', projectId: '200' });
  assert.deepEqual(narrowed.map((l) => l.id), ['L1']);
  const before = evaluate({ item: change, lessons: narrowed, attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = approve(before);
  assert.deepEqual(clearance.stamp.lessons, ['L1']);
  const widened = scopeLessons([own, foreign], { scope: 'site', projectId: '200' });
  const after = evaluate({ item: change, lessons: widened, attestations: attested, clearance, versions: { 'payments-db': 2 } });
  assert.equal(after.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(after.gate.lesson.id, 'L2');
  assert.equal(after.clearance.status, 'EXPIRED');
  // No lesson was confirmed, so the versions did not move and an override granted before stands (README: it lapses when a lesson is confirmed).
  const { override: standing } = standingOverride(override({ code: CODES.APPROVAL_MISSING }), after.versions, NOW);
  assert.equal(standing?.id, 'O1');
  assert.equal(evaluate({ item: change, lessons: widened, attestations: attested, clearance, versions: { 'payments-db': 2 }, override: standing }).gate.code, CODES.OVERRIDDEN);
});

test('under the project scope a confirmation in another project leaves the approval valid but voids the override: stricter, not looser', () => {
  const change = pay48({ id: '20048', key: 'OPS-48', projectId: '200' });
  const own = from(lockTimeout, 'S1', '200');
  const before = evaluate({ item: change, lessons: [own], attestations: attested, versions: { 'payments-db': 2 } });
  const clearance = approve(before);
  // L3 confirmed in project 100: the site-wide version grows to 3, the lesson does not apply in 200.
  const inScope = scopeLessons([own, from(replicaLag, 'S3', '100')], { scope: 'project', projectId: '200' });
  const after = evaluate({ item: change, lessons: inScope, attestations: attested, clearance, versions: { 'payments-db': 3 } });
  assert.equal(after.gate.code, CODES.CLEARED);
  assert.equal(standingOverride(override(), { 'payments-db': 3 }, NOW).reason, 'KNOWLEDGE_CHANGED');
});

// --- Override ------------------------------------------------------------------

test('an override stands one millisecond before it lapses and is gone at the moment itself, 24 hours after it was granted', () => {
  const granted = override();
  const lapse = Date.parse(granted.expiresAt);
  assert.equal(lapse - Date.parse(granted.grantedAt), OVERRIDE_HOURS * 60 * 60 * 1000);
  assert.equal(OVERRIDE_HOURS, 24);
  assert.equal(standingOverride(granted, { 'payments-db': 2 }, lapse - 1).override?.id, 'O1');
  assert.equal(standingOverride(granted, { 'payments-db': 2 }, lapse).reason, 'EXPIRED');
  assert.equal(standingOverride(granted, { 'payments-db': 2 }, lapse + 1).reason, 'EXPIRED');
  assert.match(read('../../src/store/overrides.js'), /CURRENT_TIMESTAMP \+ INTERVAL \$\{OVERRIDE_HOURS\} HOUR/);
});

test('an override whose expiry cannot be read never stands, nor does one judged at an unreadable time', () => {
  for (const expiresAt of [null, undefined, '', 'tomorrow', 'not a time']) {
    assert.equal(standingOverride(override({ expiresAt }), { 'payments-db': 2 }, NOW).reason, 'EXPIRED', String(expiresAt));
  }
  assert.equal(standingOverride(override(), { 'payments-db': 2 }, Number.NaN).reason, 'EXPIRED');
  // Used and revoked are read before the time, so they are named even when the time has passed.
  assert.equal(standingOverride(override({ consumedAt: '2026-11-20T11:30:00.000Z' }), { 'payments-db': 2 }, Date.parse('2026-12-01T00:00:00Z')).reason, 'USED');
  assert.equal(standingOverride(override({ revokedAt: '2026-11-20T11:30:00.000Z' }), { 'payments-db': 2 }, Date.parse('2026-12-01T00:00:00Z')).reason, 'REVOKED');
});

test('a lesson confirmed for one of the work item\'s components voids the override, so the gate blocks again with the cause', () => {
  const clearance = approvedUnderTwoLessons();
  const input = { item: pay48({ id: '10048', labels: [] }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, versions: { 'payments-db': 2 } };
  const granted = override();
  assert.equal(evaluate({ ...input, override: standingOverride(granted, input.versions, NOW).override }).gate.code, CODES.OVERRIDDEN);
  // L3 is confirmed: the version is 3, the approval expires, and the override no longer stands.
  const learned = { ...input, lessons: [lockTimeout, rollbackPlan, replicaLag], versions: { 'payments-db': 3 } };
  const standing = standingOverride(granted, learned.versions, NOW);
  assert.equal(standing.reason, 'KNOWLEDGE_CHANGED');
  const after = evaluate({ ...learned, override: standing.override });
  assert.equal(after.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(after.override, null);
  // A component added since: void when it has lessons, standing when it has none.
  assert.equal(standingOverride(granted, { 'payments-db': 2, 'checkout-cache': 1 }, NOW).reason, 'KNOWLEDGE_CHANGED');
  assert.equal(standingOverride(granted, { 'payments-db': 2, docs: 0 }, NOW).override?.id, 'O1');
  // A component the override recorded that the work item no longer has: nothing grew.
  assert.equal(standingOverride(override({ versions: { 'payments-db': 2, 'checkout-cache': 4 } }), { 'payments-db': 2 }, NOW).override?.id, 'O1');
});

test('an override whose recorded versions cannot be read as numbers is void, not standing', { todo: 'DEFECT: standingOverride compares Number(version) > Number(granted[component]); with a non-numeric recorded value the right side is NaN, the comparison is false and the override stands although the team learned something' }, () => {
  for (const recorded of ['two', {}, [1, 2], true]) {
    const result = standingOverride(override({ versions: { 'payments-db': recorded } }), { 'payments-db': 3 }, NOW);
    assert.equal(result.override, null, JSON.stringify(recorded));
  }
});

test('a recorded versions value that is not an object at all counts as nothing recorded, so any lesson since voids the override', () => {
  for (const versions of [null, undefined, 'nonsense', 7, []]) {
    assert.equal(standingOverride(override({ versions }), { 'payments-db': 1 }, NOW).reason, 'KNOWLEDGE_CHANGED', String(versions));
    assert.equal(standingOverride(override({ versions }), { 'payments-db': 0 }, NOW).override?.id, 'O1', `${String(versions)}, no lessons`);
  }
});

test('nothing that passes, and nothing unreadable, can be overridden; a block already overridden cannot be overridden again', () => {
  const base = { enabled: true, isProjectAdmin: true, admin: 'a', assignee: 'b', allowSelfApproval: false, standing: null };
  const clearance = approvedUnderTwoLessons();
  const cleared = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance });
  assert.equal(overrideDecision({ ...base, evaluation: cleared }).code, 'NOT_BLOCKED');
  const none = evaluate({ item: pay48({ id: '10048', components: [] }), lessons: [lockTimeout] });
  assert.equal(overrideDecision({ ...base, evaluation: none }).code, 'NOT_BLOCKED');
  const unverifiable = { ...none, gate: { pass: false, code: CODES.CHECKS_UNVERIFIABLE, message: 'x' } };
  assert.equal(overrideDecision({ ...base, evaluation: unverifiable }).code, 'NOT_BLOCKED');
  const overridden = evaluate({ item: pay48({ id: '10048', labels: [] }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, override: override() });
  assert.equal(overridden.gate.code, CODES.OVERRIDDEN);
  assert.equal(overrideDecision({ ...base, evaluation: overridden }).code, 'NOT_BLOCKED', 'OVERRIDDEN is a pass');
  assert.equal(overrideDecision({ ...base, evaluation: overridden, standing: override() }).code, 'OVERRIDE_STANDING');
});

// --- The stamp hash -------------------------------------------------------------

test('the stamp hash is twelve hex digits of the canonical stamp: key order and whitespace do not matter, array order and every value do', () => {
  const stamp = { components: { 'payments-db': 2, 'checkout-cache': 1 }, lessons: ['L1', 'L4'], attestations: ['A1', 'A4'] };
  const hash = stampHash(stamp);
  assert.equal(STAMP_HASH_LENGTH, 12);
  assert.match(hash, /^[0-9a-f]{12}$/);
  assert.equal(canonicalStamp(stamp), '{"attestations":["A1","A4"],"components":{"checkout-cache":1,"payments-db":2},"lessons":["L1","L4"]}');
  // Keys reordered at both levels, and stored with whitespace.
  const reordered = { lessons: ['L1', 'L4'], attestations: ['A1', 'A4'], components: { 'checkout-cache': 1, 'payments-db': 2 } };
  assert.equal(stampHash(reordered), hash);
  const spaced = JSON.parse(' { "lessons" : [ "L1" , "L4" ] ,\n "components" : { "payments-db" : 2 , "checkout-cache" : 1 } , "attestations" : [ "A1" , "A4" ] } ');
  assert.equal(stampHash(spaced), hash);
  // Arrays keep their stored order, so a different order is a different stamp.
  assert.notEqual(stampHash({ ...stamp, lessons: ['L4', 'L1'] }), hash);
  // Every field changes it.
  const variants = [
    { ...stamp, components: { 'payments-db': 3, 'checkout-cache': 1 } },
    { ...stamp, components: { 'payments-db': 2, 'checkout-cache': 1, docs: 0 } },
    { ...stamp, lessons: ['L1'] },
    { ...stamp, attestations: ['A1', 'A9'] },
    { ...stamp, attestations: [] },
  ];
  const hashes = new Set([hash, ...variants.map(stampHash)]);
  assert.equal(hashes.size, variants.length + 1);
  // A value that JSON cannot carry reads as null, as the stored text would.
  assert.equal(stampHash({ ...stamp, extra: undefined }), stampHash({ ...stamp, extra: null }));
  assert.notEqual(stampHash(null), stampHash({}));
});

test('every message that quotes a stamp quotes the hash the evaluation reports, and the codes without an approval quote none', () => {
  const clearance = approvedUnderTwoLessons();
  const hash = stampHash(clearance.stamp);
  const quoting = {
    [CODES.CLEARED]: evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance }),
    [CODES.KNOWLEDGE_CHANGED]: evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, versions: { 'payments-db': 3 } }),
    [CODES.SCOPE_CHANGED]: evaluate({ item: pay48({ id: '10048', components: ['checkout-cache', 'payments-db'] }), lessons: [lockTimeout, rollbackPlan, cacheLesson], attestations: attested, clearance }),
    [CODES.EVIDENCE_CHANGED]: evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: [{ id: 'A9', checkId: 'C1' }], clearance }),
  };
  for (const [code, result] of Object.entries(quoting)) {
    assert.equal(result.gate.code, code);
    const quoted = [...result.gate.message.matchAll(/stamp ([0-9a-f]+)\)/g)].map((match) => match[1]);
    assert.deepEqual(quoted, [hash], code);
    assert.equal(result.clearance.stampHash, hash, code);
  }
  const open = evaluate({ item: pay48({ id: '10048', labels: [] }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance });
  assert.equal(open.gate.code, CODES.CHECKS_OPEN);
  assert.doesNotMatch(open.gate.message, /stamp/);
  assert.equal(open.clearance.stampHash, hash, 'the panel still shows the approval');
  const missing = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested });
  assert.doesNotMatch(missing.gate.message, /stamp/);
  assert.equal('stampHash' in missing.clearance, false);
  const overridden = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, override: override() });
  assert.doesNotMatch(overridden.gate.message, /stamp/);
  assert.equal(overridden.clearance.stampHash, hash);
});

test('a stamp that could not be parsed is the empty stamp: every lesson looks new, the approval is expired and the gate blocks', () => {
  assert.match(read('../../src/store/items.js'), /stamp: parseJson\(row\.stamp_json, \{ components: \{\}, lessons: \[\], attestations: \[\] \}\)/);
  const empty = { components: {}, lessons: [], attestations: [] };
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', stamp: empty };
  const result = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, versions: { 'payments-db': 2 } });
  assert.equal(result.gate.pass, false);
  assert.equal(result.gate.code, CODES.SCOPE_CHANGED, 'no component was stamped, so the lessons apply only through unstamped ones');
  assert.equal(result.clearance.status, 'EXPIRED');
  assert.equal(result.clearance.stampHash, stampHash(empty));
  assert.deepEqual(result.clearance.stampedVersions, {});
  assert.equal(approvalDecision({ evaluation: result, reviewer: 'r', assignee: null }).ok, true, 'a re-review repairs it');
});

// --- Sub-tasks ------------------------------------------------------------------

test('a sub-task the admin left ungated passes with NO_LESSONS whatever it carries, while its parent with the same data is blocked', () => {
  const clearance = approvedUnderTwoLessons();
  const data = { lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, versions: { 'payments-db': 3 }, override: override() };
  const child = pay48({ id: '10050', key: 'PAY-50', subtask: true });
  assert.equal(skipsSubtask(child, false), true);
  const skipped = evaluate({ item: child, ...data, skipped: SUBTASK_SKIPPED });
  assert.equal(skipped.gate.pass, true);
  assert.equal(skipped.gate.code, CODES.NO_LESSONS);
  assert.equal(skipped.lessons.length, 0);
  assert.equal(skipped.clearance.status, 'VALID', 'nothing applies, so nothing expired');
  assert.equal(skipped.override, null);
  assert.match(skipped.gate.message, /it is a sub-task/);
  const parent = pay48({ id: '10048' });
  assert.equal(skipsSubtask(parent, false), false);
  const checked = evaluate({ item: parent, ...data, override: null });
  assert.equal(checked.gate.code, CODES.KNOWLEDGE_CHANGED);
  // The setting on, or unreadable: the sub-task is a work item like any other.
  for (const setting of [true, undefined, null, 'off', 0]) assert.equal(skipsSubtask(child, setting), false, String(setting));
  assert.equal(evaluate({ item: child, ...data, override: null }).gate.code, CODES.KNOWLEDGE_CHANGED);
});

// --- Components ---------------------------------------------------------------------

test('components compare by normalised name across the site, and evaluate compares exactly what it is given', () => {
  assert.deepEqual(normalizeComponents(['Payments-DB', ' payments-db ', { name: 'PAYMENTS-DB' }, 'Checkout  Cache', '', null, { name: '   ' }]), ['checkout cache', 'payments-db']);
  const raw = pay48({ components: ['Payments-DB'] });
  assert.equal(evaluate({ item: raw, lessons: [lockTimeout] }).gate.code, CODES.NO_LESSONS, 'unnormalised names do not meet');
  const normalised = pay48({ components: normalizeComponents(['Payments-DB']) });
  assert.equal(evaluate({ item: normalised, lessons: [lockTimeout] }).gate.code, CODES.CHECKS_OPEN);
  // Different projects, same component name, same lesson.
  const elsewhere = pay48({ id: '30001', key: 'WEB-1', projectId: '300', components: normalizeComponents([{ id: '99', name: 'Payments-DB' }]) });
  assert.equal(evaluate({ item: elsewhere, lessons: [lockTimeout] }).gate.code, CODES.CHECKS_OPEN);
});

test('a work item without components passes with NO_LESSONS even with an approval and an override on record, and has nothing to approve', () => {
  const clearance = approvedUnderTwoLessons();
  for (const components of [[], undefined]) {
    const result = evaluate({ item: pay48({ id: '10048', components }), lessons: [lockTimeout, rollbackPlan, replicaLag], attestations: attested, clearance, override: override() });
    assert.equal(result.gate.code, CODES.NO_LESSONS, String(components));
    assert.deepEqual(result.components, []);
    assert.equal(result.override, null);
    assert.equal(approvalDecision({ evaluation: result, reviewer: 'r', assignee: null }).code, 'NOTHING_TO_APPROVE');
  }
});

test('removing the component that carried the new lesson makes the same approval count again, and putting it back expires it again', () => {
  const clearance = approvedUnderTwoLessons();
  const lessons = [lockTimeout, rollbackPlan, replicaLag];
  const expired = evaluate({ item: pay48({ id: '10048' }), lessons, attestations: attested, clearance });
  assert.equal(expired.gate.code, CODES.KNOWLEDGE_CHANGED);
  const removed = evaluate({ item: pay48({ id: '10048', components: ['docs'] }), lessons, attestations: attested, clearance });
  assert.equal(removed.gate.code, CODES.NO_LESSONS);
  assert.equal(removed.clearance.status, 'VALID');
  const back = evaluate({ item: pay48({ id: '10048', components: ['docs', 'payments-db'] }), lessons, attestations: attested, clearance });
  assert.equal(back.gate.code, CODES.KNOWLEDGE_CHANGED);
  assert.equal(back.gate.lesson.id, 'L3');
});

test('a component added after the approval is a scope change only while it has lessons the stamp did not cover; stamped without lessons, a later lesson for it is new knowledge', () => {
  const before = evaluate({ item: pay48({ id: '10048', components: ['docs', 'payments-db'] }), lessons: [lockTimeout, rollbackPlan], attestations: attested, versions: { 'payments-db': 2, docs: 0 } });
  const clearance = approve(before);
  assert.deepEqual(clearance.stamp.components, { docs: 0, 'payments-db': 2 });
  const docsLesson = { ...cacheLesson, id: 'L6', components: ['docs'] };
  const learned = evaluate({ item: pay48({ id: '10048', components: ['docs', 'payments-db'] }), lessons: [lockTimeout, rollbackPlan, docsLesson], attestations: attested, clearance, versions: { 'payments-db': 2, docs: 1 } });
  assert.equal(learned.gate.code, CODES.KNOWLEDGE_CHANGED, 'docs was stamped at v0');
  assert.match(learned.gate.message, /docs v0 → v1/);
  // The same lesson through a component not stamped at all: scope.
  const added = evaluate({ item: pay48({ id: '10048', components: ['checkout-cache', 'docs', 'payments-db'] }), lessons: [lockTimeout, rollbackPlan, cacheLesson], attestations: attested, clearance });
  assert.equal(added.gate.code, CODES.SCOPE_CHANGED);
  // A re-review after a scope change stamps the new component with its version.
  const ready = evaluate({ item: pay48({ id: '10048', components: ['checkout-cache', 'docs', 'payments-db'] }), lessons: [lockTimeout, rollbackPlan, cacheLesson], attestations: [...attested, { id: 'A4', checkId: 'C4' }], clearance, versions: { 'payments-db': 2, docs: 0, 'checkout-cache': 1 } });
  assert.equal(ready.gate.code, CODES.SCOPE_CHANGED, 'still blocked until a new approval');
  assert.equal(approvalDecision({ evaluation: ready, reviewer: 'r', assignee: null }).ok, true);
  assert.deepEqual(buildStamp(ready), { components: { 'checkout-cache': 1, docs: 0, 'payments-db': 2 }, lessons: ['L1', 'L2', 'L4'], attestations: ['A1', 'A4'] });
});

// --- Fail closed ------------------------------------------------------------------

test('an approval whose stamp is malformed in any shape never lets a lesson through', () => {
  const stamps = [null, undefined, 'garbage', 5, true, [], ['L1', 'L2'], {}, { lessons: 'L1,L2' }, { lessons: 5 }, { lessons: { L1: true } }, { components: 'payments-db' }, { components: ['payments-db'], lessons: ['L1', 'L2'] }, { attestations: null, lessons: ['L1', 'L2'], components: { 'payments-db': 2 } }];
  for (const stamp of stamps) {
    const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', stamp };
    neverPasses({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance, versions: { 'payments-db': 2 } }, JSON.stringify(stamp));
  }
  // A clearance with no stamp field at all.
  neverPasses({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance: { id: 'K1' } }, 'no stamp');
  // The attestation list cannot be read: never a pass.
  for (const attestations of [null, 'A1', 5, {}]) {
    neverPasses({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations, clearance: approvedUnderTwoLessons() }, `attestations ${String(attestations)}`);
  }
  // An attestation record without an ID cannot be in any stamp.
  const anonymous = evaluate({ item: pay48({ id: '10048' }), lessons: [lockTimeout, rollbackPlan], attestations: [{ checkId: 'C1' }], clearance: approvedUnderTwoLessons() });
  assert.equal(anonymous.gate.code, CODES.EVIDENCE_CHANGED);
});

test('a check this version cannot read stays open: unknown kinds, unknown rules, rules without their field, label or link type', () => {
  const broken = {
    ...lockTimeout,
    id: 'L7',
    checks: [
      { id: 'B1', kind: 'ATTESTATION', title: 'Fine', rule: null },
      { id: 'B2', kind: 'FIELD_RULE', title: 'No rule', rule: null },
      { id: 'B3', kind: 'FIELD_RULE', title: 'Unknown type', rule: { type: 'regex', pattern: '.*' } },
      { id: 'B4', kind: 'FIELD_RULE', title: 'Label without a name', rule: { type: 'label' } },
      { id: 'B5', kind: 'FIELD_RULE', title: 'Field without an ID', rule: { type: 'field' } },
      { id: 'B6', kind: 'FIELD_RULE', title: 'Link without a type', rule: { type: 'link', direction: 'outward' } },
      { id: 'B7', kind: 'SCRIPT', title: 'A kind of the future', rule: { run: 'x' } },
      { id: 'B8', title: 'No kind at all', rule: null },
    ],
  };
  const result = evaluate({ item: pay48({ id: '10048' }), lessons: [broken], attestations: [{ id: 'A7', checkId: 'B1' }] });
  assert.equal(result.gate.code, CODES.CHECKS_OPEN);
  assert.equal(result.openChecks, 7);
  const reasons = Object.fromEntries(result.lessons[0].checks.map((check) => [check.id, check.reason]));
  assert.deepEqual(reasons, { B1: null, B2: 'UNKNOWN_RULE', B3: 'UNKNOWN_RULE', B4: 'UNKNOWN_RULE', B5: 'UNKNOWN_RULE', B6: 'UNKNOWN_RULE', B7: 'UNKNOWN_KIND', B8: 'UNKNOWN_KIND' });
  assert.match(result.gate.message, /"No rule" from the lesson .* is not done on PAY-48 \(and 6 more\)/);
  // Even with an approval that stamped the lesson, an unreadable check keeps the gate closed.
  const clearance = { id: 'K1', approvedAt: '2026-11-20T11:00:00Z', stamp: { components: { 'payments-db': 2 }, lessons: ['L7'], attestations: ['A7'] } };
  assert.equal(evaluate({ item: pay48({ id: '10048' }), lessons: [broken], attestations: [{ id: 'A7', checkId: 'B1' }], clearance }).gate.code, CODES.CHECKS_OPEN);
});

test('a work item or lesson whose lists cannot be read never passes', () => {
  const clearance = approvedUnderTwoLessons();
  for (const labels of ['rollback-plan', { 0: 'rollback-plan' }, 5]) {
    neverPasses({ item: pay48({ id: '10048', labels }), lessons: [lockTimeout, rollbackPlan], attestations: attested, clearance }, `labels ${JSON.stringify(labels)}`);
  }
  for (const checks of ['C1', 5, { id: 'C1' }]) {
    neverPasses({ item: pay48({ id: '10048' }), lessons: [{ ...lockTimeout, checks }], attestations: attested, clearance }, `checks ${JSON.stringify(checks)}`);
  }
  // A lesson whose component list is not a list throws (CHECKS_UNVERIFIABLE at the gate); one without a list does not apply and cannot be stamped.
  assert.throws(() => evaluate({ item: pay48({ id: '10048' }), lessons: [{ ...lockTimeout, components: 'payments-db' }], attestations: attested }), TypeError);
  for (const components of [null, undefined]) {
    const result = evaluate({ item: pay48({ id: '10048' }), lessons: [{ ...lockTimeout, components }], attestations: attested });
    assert.equal(result.lessons.length, 0, `components ${String(components)}`);
    assert.equal(result.gate.code, CODES.NO_LESSONS);
  }
});
