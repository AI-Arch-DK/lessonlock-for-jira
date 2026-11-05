import { sql, migrationRunner } from '@forge/sql';

// Spike 01 schema: one table is enough to prove that a UNIQUE key rejects
// duplicates and that a workflow validator can read Forge SQL in time.
const CREATE_SPIKE_ATTESTATIONS = `CREATE TABLE IF NOT EXISTS spike_attestations (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  issue_key VARCHAR(64) NOT NULL,
  check_key VARCHAR(64) NOT NULL,
  attested_by VARCHAR(128) NOT NULL,
  attested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_issue_check (issue_key, check_key)
)`;

export const migrations = migrationRunner.enqueue('v001_spike_attestations', CREATE_SPIKE_ATTESTATIONS);

export const SPIKE_CHECK = 'migration-sets-lock-timeout';

export const findAttestation = async (issueKey) => {
  const { rows } = await sql
    .prepare('SELECT attested_by, attested_at FROM spike_attestations WHERE issue_key = ? AND check_key = ?')
    .bindParams(issueKey, SPIKE_CHECK)
    .execute();
  return rows[0] ?? null;
};

export const countAttestations = async (issueKey) => {
  const { rows } = await sql
    .prepare('SELECT COUNT(*) AS n FROM spike_attestations WHERE issue_key = ?')
    .bindParams(issueKey)
    .execute();
  return Number(rows[0]?.n ?? 0);
};

// A plain INSERT on purpose: the spike must show what Forge SQL returns when the
// UNIQUE key rejects a second row, so the error is reported instead of swallowed.
export const insertAttestation = async (issueKey, accountId) => {
  try {
    await sql
      .prepare('INSERT INTO spike_attestations (issue_key, check_key, attested_by) VALUES (?, ?, ?)')
      .bindParams(issueKey, SPIKE_CHECK, accountId)
      .execute();
    return { inserted: true };
  } catch (error) {
    if (isDuplicateEntry(error)) {
      console.log(JSON.stringify({ event: 'duplicate-rejected', issue: issueKey, error: describeError(error) }));
      return { inserted: false, duplicate: true, error: describeError(error) };
    }
    throw error;
  }
};

export const deleteAttestation = async (issueKey) => {
  const { rows } = await sql
    .prepare('DELETE FROM spike_attestations WHERE issue_key = ? AND check_key = ?')
    .bindParams(issueKey, SPIKE_CHECK)
    .execute();
  return rows.affectedRows ?? 0;
};

export const listMigrations = async () => {
  const applied = await migrationRunner.list();
  return applied.map(({ name, migratedAt }) => ({ name, migratedAt: new Date(migratedAt).toISOString() }));
};

const isDuplicateEntry = (error) => {
  const text = `${JSON.stringify(error ?? {})} ${error?.message ?? ''}`;
  return text.includes('ER_DUP_ENTRY') || text.includes('Duplicate entry');
};

export const describeError = (error) => ({
  name: error?.name,
  code: error?.code,
  message: String(error?.message ?? '').slice(0, 300),
  context: error?.context,
  debug: error?.debug,
});
