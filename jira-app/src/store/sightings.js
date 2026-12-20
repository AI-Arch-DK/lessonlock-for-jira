import { GATE_RUN_KEEP_HOURS } from '../core/bypass.js';
import { logError } from '../log';
import { isoTime, run } from './sql';

// Where the gate has been seen (decision S7, core/sightings.js): one row per
// project and transition the gate ran on, and one row per project with
// Lessonlock activity (approvals, attestations). Next to the sighting the
// gate writes its run on that work item (gate_runs), which the detector of
// decision S8 matches a status change to. Each write is one statement and
// never fails the action it records: the gate's decision and the approval
// already happened.

const writeSighting = async (sighting) => {
  try {
    await run(
      `INSERT INTO gate_sightings (project_key, from_status, to_status, project_id, last_code, last_pass, last_issue_key)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         last_seen = CURRENT_TIMESTAMP,
         seen_count = seen_count + 1,
         project_id = COALESCE(VALUES(project_id), project_id),
         last_code = VALUES(last_code),
         last_pass = VALUES(last_pass),
         last_issue_key = VALUES(last_issue_key)`,
      sighting.projectKey, sighting.fromStatus, sighting.toStatus, sighting.projectId, sighting.code, sighting.pass ? 1 : 0, sighting.issueKey,
    );
  } catch (error) {
    logError('sighting-write-failed', error, { code: sighting.code });
  }
};

// The run on this work item: one row per work item and transition, with the
// time of the last run. A run that names no work item has no row.
const writeRun = async (sighting) => {
  if (!sighting.issueKey) return;
  try {
    await run(
      `INSERT INTO gate_runs (issue_key, from_status, to_status) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE ran_at = CURRENT_TIMESTAMP`,
      sighting.issueKey, sighting.fromStatus, sighting.toStatus,
    );
  } catch (error) {
    logError('gate-run-write-failed', error, { code: sighting.code });
  }
};

// Both writes at once: the gate waits for the slower of the two, not for one
// after the other.
export const recordSighting = async (sighting) => {
  if (!sighting) return;
  await Promise.all([writeSighting(sighting), writeRun(sighting)]);
};

// When the gate last ran on this work item's transition, or null: never, or
// longer ago than the rows are kept. Thrown errors reach the detector, which
// then records nothing.
export const lastRunOf = async ({ issueKey, fromStatus, toStatus }) => {
  if (!issueKey || !fromStatus || !toStatus) return null;
  const rows = await run(
    `SELECT ran_at FROM gate_runs WHERE issue_key = ? AND from_status = ? AND to_status = ?`,
    issueKey, fromStatus, toStatus,
  );
  return isoTime(rows[0]?.ran_at);
};

// The detector reads a run only within a minute of it (BYPASS_WINDOW_MS), so
// older rows are removed: once a day, by the daily job. A failure is logged
// and waits for the next day.
export const pruneRuns = async () => {
  try {
    await run(`DELETE FROM gate_runs WHERE ran_at < NOW() - INTERVAL ${GATE_RUN_KEEP_HOURS} HOUR`);
  } catch (error) {
    logError('gate-run-prune-failed', error);
  }
};

export const listSightings = async () => {
  const rows = await run(
    `SELECT project_key, from_status, to_status, project_id, first_seen, last_seen, seen_count, last_code, last_pass, last_issue_key
     FROM gate_sightings ORDER BY last_seen DESC`,
  );
  return rows.map((row) => ({
    projectKey: row.project_key,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    projectId: row.project_id ?? null,
    firstSeen: isoTime(row.first_seen),
    lastSeen: isoTime(row.last_seen),
    count: Number(row.seen_count),
    lastCode: row.last_code,
    lastPass: Number(row.last_pass) === 1,
    lastIssueKey: row.last_issue_key ?? null,
  }));
};

// Whether the gate has ever run in a project, and when it last did.
export const lastSightingIn = async (projectKey) => {
  if (!projectKey) return null;
  const rows = await run(`SELECT MAX(last_seen) AS last_seen FROM gate_sightings WHERE project_key = ?`, projectKey);
  return isoTime(rows[0]?.last_seen);
};

// When the gate last ran on one transition of a project, or null: never. The
// detector of decision S8 asks this right after a status change.
export const lastSightingOf = async ({ projectKey, fromStatus, toStatus }) => {
  if (!projectKey || !fromStatus || !toStatus) return null;
  const rows = await run(
    `SELECT last_seen FROM gate_sightings WHERE project_key = ? AND from_status = ? AND to_status = ?`,
    projectKey, fromStatus, toStatus,
  );
  return isoTime(rows[0]?.last_seen);
};

// An approval or an attestation in a project (core/sightings.js ACTIVITY_KINDS).
export const recordActivity = async ({ projectKey, projectId = null, kind }) => {
  if (!projectKey || (kind !== 'approval' && kind !== 'attestation')) return;
  const column = kind === 'approval' ? 'approvals' : 'attestations';
  try {
    await run(
      `INSERT INTO project_activity (project_key, project_id, ${column}) VALUES (?, ?, 1)
       ON DUPLICATE KEY UPDATE
         ${column} = ${column} + 1,
         project_id = COALESCE(VALUES(project_id), project_id),
         last_at = CURRENT_TIMESTAMP`,
      String(projectKey).slice(0, 64), projectId === null || projectId === undefined ? null : String(projectId).slice(0, 32),
    );
  } catch (error) {
    logError('activity-write-failed', error, { kind });
  }
};

export const listActivity = async () => {
  const rows = await run(`SELECT project_key, project_id, approvals, attestations, last_at FROM project_activity`);
  return rows.map((row) => ({
    projectKey: row.project_key,
    projectId: row.project_id ?? null,
    approvals: Number(row.approvals),
    attestations: Number(row.attestations),
    lastAt: isoTime(row.last_at),
  }));
};
