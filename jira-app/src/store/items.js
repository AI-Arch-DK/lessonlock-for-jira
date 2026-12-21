import { randomUUID } from 'node:crypto';
import { affected, isDuplicateEntry, isoTime, parseJson, run } from './sql';

// Per work item state: attestations and clearances. Both keep history: a row
// is never deleted, it stops being active (active = NULL). The UNIQUE keys on
// (issue_id, check_id, active) and (issue_id, active) allow one active row.

export const activeAttestations = async (issueId) => {
  const rows = await run(
    `SELECT id, check_id, evidence, attested_by, attested_at FROM attestations WHERE issue_id = ? AND active = 1`,
    issueId,
  );
  return rows.map((row) => ({
    id: row.id,
    checkId: row.check_id,
    evidence: row.evidence ?? '',
    attestedBy: row.attested_by ?? null,
    attestedAt: isoTime(row.attested_at),
  }));
};

// Returns { ok: true, id } or { ok: false, code: 'ALREADY_ATTESTED' }.
export const attest = async ({ issueId, checkId, evidence, accountId }) => {
  const id = randomUUID();
  try {
    await run(
      `INSERT INTO attestations (id, issue_id, check_id, evidence, attested_by, active) VALUES (?, ?, ?, ?, ?, 1)`,
      id, issueId, checkId, evidence ?? null, accountId ?? null,
    );
    return { ok: true, id };
  } catch (error) {
    if (isDuplicateEntry(error)) return { ok: false, code: 'ALREADY_ATTESTED' };
    throw error;
  }
};

export const withdrawAttestation = async ({ issueId, checkId, accountId }) => {
  const result = await run(
    `UPDATE attestations SET active = NULL, withdrawn_by = ?, withdrawn_at = NOW()
     WHERE issue_id = ? AND check_id = ? AND active = 1`,
    accountId ?? null, issueId, checkId,
  );
  return affected(result) === 1;
};

// A stamp that cannot be parsed becomes an empty one: every lesson then looks
// new and the clearance reads as expired, which keeps the gate closed.
const toClearance = (row) => ({
  id: row.id,
  reviewer: row.reviewer ?? null,
  selfApproved: Number(row.self_approved) === 1,
  stamp: parseJson(row.stamp_json, { components: {}, lessons: [], attestations: [] }),
  approvedAt: isoTime(row.approved_at),
});

export const activeClearance = async (issueId) => {
  const rows = await run(
    `SELECT id, reviewer, self_approved, stamp_json, approved_at FROM clearances WHERE issue_id = ? AND active = 1`,
    issueId,
  );
  return rows.length ? toClearance(rows[0]) : null;
};

// Ends the active clearance (if any) with a reason: SUPERSEDED or REVOKED.
export const endClearance = async ({ issueId, reason, accountId }) => {
  const result = await run(
    `UPDATE clearances SET active = NULL, ended_reason = ?, ended_by = ?, ended_at = NOW()
     WHERE issue_id = ? AND active = 1`,
    reason, accountId ?? null, issueId,
  );
  return affected(result) === 1;
};

// Ends one clearance, while it is still the active one, with a reason
// (SENT_BACK): the expired approval a send-back judged ends, and one approved
// in the meantime does not.
export const endClearanceById = async ({ issueId, id, reason, accountId }) => {
  const result = await run(
    `UPDATE clearances SET active = NULL, ended_reason = ?, ended_by = ?, ended_at = NOW()
     WHERE issue_id = ? AND active = 1 AND id = ?`,
    reason, accountId ?? null, issueId, id,
  );
  return affected(result) === 1;
};

// A new approval first ends the active one, then inserts. If the insert fails
// the item has no clearance and the gate stays closed. Two reviewers at once:
// the UNIQUE key lets one insert win and the other gets CONCURRENT_APPROVAL.
export const approve = async ({ issueId, reviewer, selfApproved, stamp }) => {
  await endClearance({ issueId, reason: 'SUPERSEDED', accountId: reviewer });
  const id = randomUUID();
  try {
    await run(
      `INSERT INTO clearances (id, issue_id, reviewer, self_approved, stamp_json, active) VALUES (?, ?, ?, ?, ?, 1)`,
      id, issueId, reviewer ?? null, selfApproved ? 1 : 0, JSON.stringify(stamp),
    );
    return { ok: true, id };
  } catch (error) {
    if (isDuplicateEntry(error)) return { ok: false, code: 'CONCURRENT_APPROVAL' };
    throw error;
  }
};
