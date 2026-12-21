import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { approvalState, CLEARANCE_READ_LIMIT, lessonMap, overrideState, SINCE_MIGRATIONS, sinceOf, STALE_DAYS, staleDefinition } from '../../src/core/lessonmap.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2027-01-10T12:00:00Z');
const at = (days) => new Date(NOW + days * DAY).toISOString();

const migrations = [
  { name: 'v002_lessons', migratedAt: at(-400) },
  { name: 'v005_attestations', migratedAt: at(-400) },
  { name: 'v006_clearances', migratedAt: at(-400) },
  { name: 'v010_expiry_notices', migratedAt: at(-390) },
  { name: 'v013_lesson_sources', migratedAt: at(-300) },
  { name: 'v025_review_overrides', migratedAt: at(-60) },
];

const lessons = [
  { id: 'L1', state: 'CONFIRMED', title: 'Every migration on payments-db sets lock_timeout.', confirmedAt: at(-300), sourceIssueId: '10003', components: ['payments-db'] },
  { id: 'L2', state: 'CONFIRMED', title: 'Schema changes carry a rollback plan.', confirmedAt: at(-250), sourceIssueId: '10003', components: ['payments-db'] },
  { id: 'L3', state: 'RETIRED', title: 'Old wording.', confirmedAt: at(-280), retiredAt: at(-100), sourceIssueId: '10003', components: ['payments-db'] },
  { id: 'L4', state: 'CONFIRMED', title: 'Warm the cache before switching traffic.', confirmedAt: at(-20), sourceIssueId: '10020', components: ['cache'] },
  { id: 'L5', state: 'PROPOSED', title: 'A draft.', confirmedAt: null, sourceIssueId: '10021', components: ['cache'] },
  { id: 'L6', state: 'CONFIRMED', title: 'No component.', confirmedAt: at(-200), sourceIssueId: null, components: [] },
];
const sources = [{ lessonId: 'L1', sourceIssueId: '10012', addedAt: at(-10) }];
const attestations = [{ lessonId: 'L2', lastAt: at(-5) }];
const clearances = [
  { approvedAt: at(-3), active: true, stamp: { components: { 'payments-db': 3 }, lessons: ['L1', 'L2'] } },   // current
  { approvedAt: at(-200), active: true, stamp: { components: { 'payments-db': 2 }, lessons: ['L1'] } },     // expired: v2 → v3
  { approvedAt: at(-210), active: false, endedReason: 'SUPERSEDED', stamp: { components: { 'payments-db': 2 }, lessons: ['L1'] } },
  { approvedAt: at(-1), active: true, stamp: { components: { cache: 1 }, lessons: ['L4'] } },
];
const overrides = [
  { grantedAt: at(-30), expiresAt: at(-29), consumedAt: at(-30), revokedAt: null, components: ['payments-db'] },
  { grantedAt: at(-20), expiresAt: at(-19), consumedAt: null, revokedAt: at(-20), components: ['payments-db'] },
  { grantedAt: at(-10), expiresAt: at(-9), consumedAt: null, revokedAt: null, components: ['cache'] },
  { grantedAt: at(0), expiresAt: at(1), consumedAt: null, revokedAt: null, components: ['cache'] },
];
const notices = [{ lessonId: 'L2', sentAt: at(-100) }];
const versions = { 'payments-db': 3, cache: 1 };

test('lesson map: since dates come from the migrations this installation applied, missing tables read as null', () => {
  const since = sinceOf(migrations);
  assert.equal(since.lessons, at(-400));
  assert.equal(since.overrides, at(-60));
  assert.deepEqual(Object.keys(since).sort(), Object.keys(SINCE_MIGRATIONS).sort());
  const young = sinceOf([{ name: 'v002_lessons', migratedAt: at(-1) }]);
  assert.equal(young.lessons, at(-1));
  assert.equal(young.overrides, null, 'a table not created yet is not "0"');
});

test('lesson map: approvals and overrides are classified against today', () => {
  assert.equal(approvalState(clearances[0], versions), 'current');
  assert.equal(approvalState(clearances[1], versions), 'expired');
  assert.equal(approvalState(clearances[2], versions), 'ended');
  assert.equal(overrideState(overrides[0], NOW), 'used');
  assert.equal(overrideState(overrides[1], NOW), 'revoked');
  assert.equal(overrideState(overrides[2], NOW), 'lapsed');
  assert.equal(overrideState(overrides[3], NOW), 'standing');
});

test('lesson map: the component rows add up lessons, incidents, approvals, expiries and overrides', () => {
  const map = lessonMap({ lessons, sources, attestations, clearances, clearancesTotal: 4, overrides, notices, versions, migrations, now: NOW });
  assert.deepEqual(map.components.map((row) => row.component), ['payments-db', 'cache'], 'most confirmed lessons first');
  const payments = map.components[0];
  assert.equal(payments.confirmed, 2);
  assert.equal(payments.retired, 1);
  assert.equal(payments.proposed, 0);
  assert.equal(payments.version, 3);
  assert.equal(payments.incidents, 2, 'the incident the lessons came from, plus the further incident of L1');
  assert.deepEqual(payments.approvals, { read: 3, current: 1, expired: 1, ended: 1 });
  assert.equal(payments.expiries, 1);
  assert.equal(payments.overrides, 2);
  assert.equal(payments.lastConfirmedAt, at(-250));
  const cache = map.components[1];
  assert.equal(cache.confirmed, 1);
  assert.equal(cache.proposed, 1);
  assert.equal(cache.incidents, 1, 'a proposal does not count as an incident behind a lesson');
  assert.deepEqual(map.approvals, { read: 4, total: 4, current: 2, expired: 1, ended: 1, truncated: false });
  assert.deepEqual(map.overrides, { granted: 4, used: 1, revoked: 1, lapsed: 1, standing: 1 });
  assert.equal(map.blocksCounted, false, 'the gate keeps no count of refusals: said, not shown as zero');
  assert.deepEqual(map.totals, { lessons: 6, confirmed: 4, retired: 1, proposed: 1, components: 2 });
});

test('lesson map: stale by the printed definition, with the window said while the site is too young', () => {
  const map = lessonMap({ lessons, sources, attestations, clearances, clearancesTotal: 4, overrides, notices, versions, migrations, now: NOW });
  assert.equal(map.staleDays, STALE_DAYS);
  assert.equal(map.staleEligible, true);
  assert.equal(map.staleWindowOpensAt, at(-300 + STALE_DAYS));
  // L1: confirmed 300 days ago, no attestation, but approved 3 days ago → exercised.
  // L2: attested 5 days ago → exercised. L6: confirmed 200 days ago, never attested, never approved → stale.
  // L4: confirmed 20 days ago → too young.
  assert.deepEqual(map.stale.map((lesson) => lesson.id), ['L6']);
  assert.equal(map.stale[0].lastApprovedAt, null);
  assert.equal(map.stale[0].incidents, 1);
  const young = lessonMap({ lessons: [lessons[3]], versions, migrations, now: NOW });
  assert.equal(young.staleEligible, false);
  assert.equal(young.staleWindowOpensAt, at(-20 + STALE_DAYS));
  assert.deepEqual(young.stale, []);
  const none = lessonMap({ lessons: [lessons[4]], versions, migrations, now: NOW });
  assert.equal(none.staleWindowOpensAt, null, 'no confirmed lesson: nothing can be stale');
  assert.match(staleDefinition(), /confirmed at least 180 days ago/);
  assert.match(staleDefinition(), /never edited/);
});

test('lesson map: lessons confirmed by one incident only, and the read limit is reported', () => {
  const map = lessonMap({ lessons, sources, attestations, clearances, clearancesTotal: 900, overrides, notices, versions, migrations, now: NOW });
  assert.deepEqual(map.singleSource.map((lesson) => lesson.id), ['L2', 'L6', 'L4'], 'oldest first; L1 has a further incident');
  assert.equal(map.approvals.truncated, true);
  assert.equal(map.approvals.read, 4);
  assert.equal(map.approvals.total, 900);
  assert.equal(CLEARANCE_READ_LIMIT, 500);
});

test('lesson map: no account ID can reach the page', () => {
  const map = lessonMap({ lessons, sources, attestations, clearances, clearancesTotal: 4, overrides, notices, versions, migrations, now: NOW });
  const text = JSON.stringify(map);
  assert.doesNotMatch(text, /reviewer|confirmed_by|confirmedBy|granted_by|grantedBy|actor|accountId|attested_by/i);
  const store = readFileSync(new URL('../../src/store/lessonmap.js', import.meta.url), 'utf8');
  for (const column of ['reviewer', 'confirmed_by', 'proposed_by', 'granted_by', 'attested_by', 'ended_by', 'revoked_by', 'added_by', 'actor']) {
    assert.equal(store.includes(column), false, `store selects ${column}`);
  }
});

// A rehearsal saw an approval that had expired with EVIDENCE_CHANGED counted as
// "superseded or revoked". Today that happens only when the person approved
// again: the new approval ends the old one as SUPERSEDED, and the map cannot
// know it had already expired. Expiry by a re-attested check or a changed scope
// is judged live by the gate and is never written to `clearances`. Every end
// reason the code can write is listed here with its bucket; a reason that
// means "expired because something changed" belongs to expired, the others
// (a newer approval, a revoke) to ended.
test('lesson map: every clearance end reason the code writes has a bucket', () => {
  const written = new Set();
  for (const file of ['../../src/store/items.js', '../../src/resolvers/index.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const match of source.matchAll(/endClearance(?:ById)?\(\{[^}]*reason:\s*'([A-Z_]+)'/g)) written.add(match[1]);
  }
  assert.deepEqual([...written].sort(), ['REVOKED', 'SENT_BACK', 'SUPERSEDED']);
  const bucketOf = (endedReason) => approvalState({ active: false, endedReason, stamp: { components: { a: 1 } } }, { a: 1 });
  const buckets = {
    SUPERSEDED: 'ended',
    REVOKED: 'ended',
    // A send-back ends only an approval that had already expired.
    SENT_BACK: 'expired',
    // Not written to clearances today (the gate judges these live); if a writer
    // is ever added they are expiries, not endings.
    KNOWLEDGE_CHANGED: 'expired',
    SCOPE_CHANGED: 'expired',
    EVIDENCE_CHANGED: 'expired',
  };
  for (const [reason, bucket] of Object.entries(buckets)) assert.equal(bucketOf(reason), bucket, reason);
  assert.equal(bucketOf(null), 'ended', 'an ended approval with no reason');
  assert.equal(bucketOf('SOMETHING_ELSE'), 'ended', 'an unknown reason is not guessed to be an expiry');
});

test('lesson map: an approval re-attested after approval is current here until approved again, ended after', () => {
  const stamp = { components: { 'payments-db': 3 }, lessons: ['L1'] };
  const open = { approvedAt: at(-2), active: true, stamp };
  assert.equal(approvalState(open, { 'payments-db': 3 }), 'current', 'evidence and scope are read live by the gate, not by the map');
  assert.equal(approvalState({ ...open, active: false, endedReason: 'SUPERSEDED' }, { 'payments-db': 3 }), 'ended');
});
