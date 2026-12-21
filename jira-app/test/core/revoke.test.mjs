import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import { stampHash } from '../../src/core/evaluate.js';
import { auditCsv } from '../../src/core/export.js';

// The approval a revocation ended, as the stamp the approval was given with.
const STAMP = { components: { 'probe-gate': 1 }, lessons: ['L9'], attestations: ['A7'] };

test('a revocation names the approval it ended: its stamp and knowledge versions', () => {
  const line = (detail) => describeAudit({ action: 'CLEARANCE_REVOKED', actor: 'acc-1', detail }).detail;
  const hash = stampHash(STAMP);
  assert.equal(line({ stamp: hash, versions: STAMP.components }), `stamp ${hash}; approved at probe-gate v1`);
  assert.equal(line({ stamp: hash, versions: { 'payments-db': 3, 'probe-gate': 1 } }), `stamp ${hash}; approved at payments-db v3, probe-gate v1`);
  // The same hash as the entry of the approval it ended.
  const approved = describeAudit({ action: 'CLEARANCE_APPROVED', actor: 'acc-1', detail: { stamp: STAMP } }).detail;
  assert.ok(approved.includes(`stamp ${hash}`));
  // Entries written before the stamp was recorded have no detail.
  assert.equal(line(null), '');
  assert.equal(describeAudit({ action: 'CLEARANCE_REVOKED', actor: 'acc-1', detail: null }).label, 'Approval revoked');
  // The CSV export uses the same line.
  const csv = auditCsv([{ at: '2026-11-08T21:00:39.000Z', actor: 'acc-1', action: 'CLEARANCE_REVOKED', issueId: '10007', detail: { stamp: hash, versions: STAMP.components } }], { 10007: 'PAY-7' });
  assert.ok(csv.text.includes(`stamp ${hash}; approved at probe-gate v1`));
});

test('the revoke resolver records the approval it read before ending it', () => {
  const source = readFileSync(new URL('../../src/resolvers/index.js', import.meta.url), 'utf8');
  const revoke = source.slice(source.indexOf("define('revoke'"), source.indexOf('export const handler'));
  // Whoever may approve may revoke (since 2026-11-22): the approver rule, not Edit issues.
  assert.match(revoke, /const \{ item, clearance \} = await reviewed\(context\)/);
  assert.match(revoke, /stamp: stampHash\(clearance\.stamp\), versions: clearance\.stamp\?\.components/);
  assert.ok(revoke.indexOf('reviewed(context)') < revoke.indexOf('endClearance('));
  assert.ok(revoke.indexOf('revokeDecision(') < revoke.indexOf('endClearance('));
});
