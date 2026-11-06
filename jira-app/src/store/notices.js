import { stampCovers, stampKeyNeedle } from '../core/notice.js';
import { affected, isDuplicateEntry, parseJson, run } from './sql';

// Expiry notices: which approvals a confirmed lesson may have expired, and
// which of them already got a comment. Approvals stay active after a work item
// is done, so the newest come first and the list is capped; the job skips
// done items after reading them from Jira.
const MAX_CANDIDATES = 500;

// Active clearances whose stamp names at least one of the components. INSTR
// finds the component as a JSON key without LIKE wildcards; the parsed stamp
// has the last word.
export const activeClearancesCovering = async (components) => {
  if (!components.length) return { clearances: [], capped: false };
  const rows = await run(
    `SELECT id, issue_id, stamp_json FROM clearances
     WHERE active = 1 AND (${components.map(() => 'INSTR(stamp_json, ?) > 0').join(' OR ')})
     ORDER BY approved_at DESC, id
     LIMIT ${MAX_CANDIDATES + 1}`,
    ...components.map(stampKeyNeedle),
  );
  const clearances = rows
    .slice(0, MAX_CANDIDATES)
    .filter((row) => stampCovers(parseJson(row.stamp_json, null), components))
    .map((row) => ({ id: row.id, issueId: row.issue_id }));
  return { clearances, capped: rows.length > MAX_CANDIDATES };
};

// A claim left PENDING this long belongs to a job that died between claiming
// and commenting; another job may take it over.
const STALE_CLAIM_MINUTES = 10;

// Claims the notice for an approval. Returns true when this job may comment.
export const claimNotice = async ({ clearanceId, issueId, lessonId }) => {
  try {
    await run(
      `INSERT INTO expiry_notices (clearance_id, issue_id, lesson_id, state) VALUES (?, ?, ?, 'PENDING')`,
      clearanceId, issueId, lessonId,
    );
    return true;
  } catch (error) {
    if (!isDuplicateEntry(error)) throw error;
  }
  const takeover = await run(
    `UPDATE expiry_notices SET lesson_id = ?, claimed_at = NOW()
     WHERE clearance_id = ? AND state = 'PENDING' AND claimed_at < NOW() - INTERVAL ${STALE_CLAIM_MINUTES} MINUTE`,
    lessonId, clearanceId,
  );
  return affected(takeover) === 1;
};

export const markNoticeSent = async (clearanceId, commentId) => {
  await run(
    `UPDATE expiry_notices SET state = 'SENT', comment_id = ?, sent_at = NOW() WHERE clearance_id = ?`,
    commentId, clearanceId,
  );
};

// Gives the claim back after a failed comment, so that a retry can send it.
export const releaseNotice = async (clearanceId) => {
  await run(`DELETE FROM expiry_notices WHERE clearance_id = ? AND state = 'PENDING'`, clearanceId);
};
