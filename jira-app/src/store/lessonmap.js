import { CLEARANCE_READ_LIMIT } from '../core/lessonmap.js';
import { isoTime, parseJson, run } from './sql';

// Rows for the lesson map (core/lessonmap.js). Reads only; no column that
// holds an account ID is selected, so nothing here can name a person.

// Every lesson with its components, one object per lesson.
export const lessonRows = async () => {
  const rows = await run(
    `SELECT l.id, l.state, l.title, l.proposed_at, l.confirmed_at, l.retired_at, l.source_issue_id, l.source_issue_key, lc.component
     FROM lessons l LEFT JOIN lesson_components lc ON lc.lesson_id = l.id
     ORDER BY l.confirmed_at, l.id`,
  );
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) {
      byId.set(row.id, {
        id: row.id,
        state: row.state,
        title: row.title,
        proposedAt: isoTime(row.proposed_at),
        confirmedAt: isoTime(row.confirmed_at),
        retiredAt: isoTime(row.retired_at),
        sourceIssueId: row.source_issue_id ?? null,
        sourceIssueKey: row.source_issue_key ?? null,
        components: [],
      });
    }
    if (row.component) byId.get(row.id).components.push(row.component);
  }
  return [...byId.values()];
};

// Further incidents that confirm lessons (v013).
export const sourceRows = async () => {
  const rows = await run('SELECT lesson_id, source_issue_id, added_at FROM lesson_sources');
  return rows.map((row) => ({ lessonId: row.lesson_id, sourceIssueId: row.source_issue_id, addedAt: isoTime(row.added_at) }));
};

// The last attestation of any check of each lesson, withdrawn ones included:
// an attestation withdrawn later was still the lesson being exercised.
export const lastAttestationRows = async () => {
  const rows = await run(
    `SELECT c.lesson_id, MAX(a.attested_at) AS last_at
     FROM attestations a JOIN checks c ON c.id = a.check_id
     GROUP BY c.lesson_id`,
  );
  return rows.map((row) => ({ lessonId: row.lesson_id, lastAt: isoTime(row.last_at) }));
};

// The newest approvals, their stamps opened, and how many there are in all.
// Forge SQL rejects a bound LIMIT, so the clamped integer goes into the text.
export const recentClearanceRows = async (limit = CLEARANCE_READ_LIMIT) => {
  const count = Math.min(Math.max(Math.trunc(Number(limit)) || CLEARANCE_READ_LIMIT, 1), 2000);
  const [rows, total] = await Promise.all([
    run(`SELECT stamp_json, approved_at, active, ended_reason FROM clearances ORDER BY approved_at DESC, id DESC LIMIT ${count}`),
    run('SELECT COUNT(*) AS n FROM clearances'),
  ]);
  return {
    clearances: rows.map((row) => ({
      approvedAt: isoTime(row.approved_at),
      active: Number(row.active) === 1,
      endedReason: row.ended_reason ?? null,
      stamp: parseJson(row.stamp_json, {}) ?? {},
    })),
    total: Number(total[0]?.n ?? rows.length),
  };
};

// Overrides of a block (v025), with the components named at the grant and the
// knowledge versions stamped then: the page judges "standing" by the gate's own
// rule, which voids an override once a component has moved past them.
export const overrideRows = async () => {
  const rows = await run('SELECT granted_at, expires_at, consumed_at, revoked_at, versions_json FROM review_overrides');
  return rows.map((row) => {
    const versions = parseJson(row.versions_json, {}) ?? {};
    return {
      grantedAt: isoTime(row.granted_at),
      expiresAt: isoTime(row.expires_at),
      consumedAt: isoTime(row.consumed_at),
      revokedAt: isoTime(row.revoked_at),
      components: Object.keys(versions),
      versions,
    };
  });
};

// Expiry notices sent (v010): the lesson whose confirmation expired an approval.
export const noticeRows = async () => {
  const rows = await run(`SELECT lesson_id, sent_at FROM expiry_notices WHERE state = 'SENT'`);
  return rows.map((row) => ({ lessonId: row.lesson_id, sentAt: isoTime(row.sent_at) }));
};
