import { randomUUID } from 'node:crypto';
import { OVERRIDE_HOURS } from '../core/override.js';
import { affected, isoTime, parseJson, run } from './sql';

// Overrides of a block (migration v025, core/override.js).

const view = (row) => ({
  id: row.id,
  issueId: row.issue_id,
  grantedBy: row.granted_by ?? null,
  reason: row.reason,
  code: row.code_at_grant,
  versions: parseJson(row.versions_json, {}),
  grantedAt: isoTime(row.granted_at),
  expiresAt: isoTime(row.expires_at),
  consumedAt: row.consumed_at ? isoTime(row.consumed_at) : null,
  consumedFrom: row.consumed_from ?? null,
  consumedTo: row.consumed_to ?? null,
  revokedAt: row.revoked_at ? isoTime(row.revoked_at) : null,
  revokedBy: row.revoked_by ?? null,
});

// The override lapses OVERRIDE_HOURS after it is granted, by the database's
// clock, like every other time it keeps.
export const addOverride = async ({ issueId, grantedBy, reason, code, versions }) => {
  const id = randomUUID();
  await run(
    `INSERT INTO review_overrides (id, issue_id, granted_by, reason, code_at_grant, versions_json, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP + INTERVAL ${OVERRIDE_HOURS} HOUR)`,
    id, issueId, grantedBy ?? null, reason, code, JSON.stringify(versions ?? {}),
  );
  return id;
};

// The latest override of a work item, used or not, or null; whether it still
// stands is decided by core/override.js standingOverride.
export const latestOverride = async (issueId) => {
  const rows = await run('SELECT * FROM review_overrides WHERE issue_id = ? ORDER BY granted_at DESC LIMIT 1', issueId);
  return rows[0] ? view(rows[0]) : null;
};

// Uses the override up for one transition. One statement, so two transitions
// at once cannot both use it: true only for the one that did.
export const consumeOverride = async (id, { from, to }) =>
  affected(await run(
    'UPDATE review_overrides SET consumed_at = CURRENT_TIMESTAMP, consumed_from = ?, consumed_to = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL',
    from ?? null, to ?? null, id,
  )) === 1;

export const revokeOverride = async (id, accountId) =>
  affected(await run(
    'UPDATE review_overrides SET revoked_at = CURRENT_TIMESTAMP, revoked_by = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL',
    accountId ?? null, id,
  )) === 1;
