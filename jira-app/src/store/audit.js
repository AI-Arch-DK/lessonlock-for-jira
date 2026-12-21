import { logError } from '../log';
import { isoTime, parseJson, placeholders, run } from './sql';

// Append-only audit log of lesson decisions, attestations and clearances.
// Writing it never fails the action it records: the action already happened,
// so a failed audit write is logged (without the account ID) instead.
export const audit = async ({ actor, action, issueId = null, lessonId = null, detail = null }) => {
  try {
    await run(
      `INSERT INTO audit_log (actor, action, issue_id, lesson_id, detail_json) VALUES (?, ?, ?, ?, ?)`,
      actor ?? null, action, issueId, lessonId, detail ? JSON.stringify(detail) : null,
    );
  } catch (error) {
    logError('audit-write-failed', error, { action });
  }
};

// A save refused because its text holds a secret (decision J). The entry
// names the path, the kinds found and the fields, never the value; `count` is
// the number of proposals dropped when the rules or the Rovo agent proposed
// several at once.
export const auditBlocked = ({ actor, issueId = null, lessonId = null, path, secrets, fields = [], count = 1, rationale = false }) =>
  audit({
    actor,
    action: 'LESSON_BLOCKED',
    issueId,
    lessonId,
    detail: { path, kinds: secrets.map((hit) => hit.kind), fields, count, ...(rationale ? { rationale: true } : {}) },
  });

// Forge SQL rejects a bound parameter in LIMIT ("Incorrect arguments to
// LIMIT", seen live 2026-11-06), so the clamped integer goes into the text.
// Its AUTO_INCREMENT hands out IDs in batches that do not follow time, so the
// order is by time first.
export const recentAudit = async (limit = 50) => {
  const count = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), 200);
  const rows = await run(
    `SELECT id, logged_at, actor, action, issue_id, lesson_id, detail_json FROM audit_log
     ORDER BY logged_at DESC, id DESC LIMIT ${count}`,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    at: isoTime(row.logged_at),
    actor: row.actor ?? null,
    action: row.action,
    issueId: row.issue_id ?? null,
    lessonId: row.lesson_id ?? null,
    detail: parseJson(row.detail_json, null),
  }));
};

// Every entry since a moment, newest first, for the export (core/export.js):
// a cut keeps the newest. The caller asks for one more than it shows to tell
// a cut. The limit is clamped and written into the text, as in recentAudit.
export const auditSince = async (since, limit) => {
  const count = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 5001);
  const rows = await run(
    `SELECT id, logged_at, actor, action, issue_id, lesson_id, detail_json FROM audit_log
     WHERE logged_at >= ?
     ORDER BY logged_at DESC, id DESC LIMIT ${count}`,
    since,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    at: isoTime(row.logged_at),
    actor: row.actor ?? null,
    action: row.action,
    issueId: row.issue_id ?? null,
    lessonId: row.lesson_id ?? null,
    detail: parseJson(row.detail_json, null),
  }));
};

// The recorded edits of some proposals (LESSON_EDITED), for the rule that the
// person who edited a proposal last does not confirm it (core/lessondecision.js
// lastEditOf picks the last one): Map(lessonId → [{ id, at, actor, detail }]),
// lessons without an edit missing from it. The panel and the confirmation
// read it; the gate never does.
export const lessonEdits = async (lessonIds) => {
  const edits = new Map();
  if (!lessonIds.length) return edits;
  const rows = await run(
    `SELECT id, logged_at, actor, lesson_id, detail_json FROM audit_log
     WHERE action = 'LESSON_EDITED' AND lesson_id IN (${placeholders(lessonIds.length)})`,
    ...lessonIds,
  );
  for (const row of rows) {
    if (!edits.has(row.lesson_id)) edits.set(row.lesson_id, []);
    edits.get(row.lesson_id).push({ id: Number(row.id), at: isoTime(row.logged_at), actor: row.actor ?? null, detail: parseJson(row.detail_json, null) });
  }
  return edits;
};

// The AI client requests since a moment, newest first, for the AI usage
// summary on the admin page (core/aiusage.js). Only the time and the detail
// are read, never the actor. The limit is clamped and written into the text,
// as in recentAudit.
export const aiAccessSince = async (since, limit) => {
  const count = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 5000);
  const rows = await run(
    `SELECT id, logged_at, detail_json FROM audit_log
     WHERE action = 'AI_ACCESS' AND logged_at >= ?
     ORDER BY logged_at DESC, id DESC LIMIT ${count}`,
    since,
  );
  return rows.map((row) => ({ at: isoTime(row.logged_at), detail: parseJson(row.detail_json, null) }));
};

// The Forge LLM calls and refusals since a moment, newest first, for the AI
// usage tab (core/forgellm.js summarizeProviderCalls). Only the time, the
// action and the detail are read, never the actor.
export const providerAuditSince = async (since, limit) => {
  const count = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 5000);
  const rows = await run(
    `SELECT id, logged_at, action, detail_json FROM audit_log
     WHERE action IN ('PROVIDER_CALL', 'PROVIDER_REFUSED') AND logged_at >= ?
     ORDER BY logged_at DESC, id DESC LIMIT ${count}`,
    since,
  );
  return rows.map((row) => ({ at: isoTime(row.logged_at), action: row.action, detail: parseJson(row.detail_json, null) }));
};
