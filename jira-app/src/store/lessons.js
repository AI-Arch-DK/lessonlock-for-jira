import { createHash, randomUUID } from 'node:crypto';
import { pageJson, parsePage } from '../core/confluence.js';
import { declaredJson, parseDeclared } from '../core/declared.js';
import { replacementDedupeText } from '../core/provenance.js';
import { affected, isDuplicateEntry, isoTime, parseJson, placeholders, run } from './sql';

// Lessons, their components and their checks. Forge SQL has no transactions,
// so every change that must not be undone halfway is one statement, and the
// rest is ordered so that a failure leaves the gate closed:
// - components and checks change only while the lesson is PROPOSED, enforced
//   inside each statement (INSERT … SELECT … WHERE state = 'PROPOSED');
// - an edit claims the proposal by its revision (v030) in one UPDATE, and
//   only the edit that claimed it writes components and checks, so two edits
//   saved at once never leave a mix of both (updateProposal);
// - confirming is a single UPDATE that also requires at least one component
//   and one check, so a half-edited lesson cannot be confirmed empty, and the
//   revision the confirmer was shown, so a later edit is not confirmed unseen.

// The gate path (confirmedLessonsFor, knowledgeVersions) reads only columns
// that exist since v012. Provenance and replacements (v013, v014) are read by
// the panel only, after it made sure the schema is current, so a deploy never
// makes the gate fail while its migration is still pending.
const LESSON_COLUMNS = `id, state, title, statement, rationale, source_issue_id, source_issue_key, source_project_id,
  source_field, source_excerpt, extractor, proposed_by, proposed_at, confirmed_by, confirmed_at, rejected_by, rejected_at,
  retired_by, retired_at`;

const toLesson = (row) => ({
  id: row.id,
  state: row.state,
  title: row.title,
  statement: row.statement,
  rationale: row.rationale ?? null,
  source: row.source_issue_id
    ? {
      issueId: row.source_issue_id,
      issueKey: row.source_issue_key,
      projectId: row.source_project_id ?? null,
      field: row.source_field,
      excerpt: row.source_excerpt,
    }
    : null,
  extractor: row.extractor,
  proposedBy: row.proposed_by ?? null,
  proposedAt: isoTime(row.proposed_at),
  confirmedBy: row.confirmed_by ?? null,
  confirmedAt: isoTime(row.confirmed_at),
  rejectedBy: row.rejected_by ?? null,
  rejectedAt: isoTime(row.rejected_at),
  retiredBy: row.retired_by ?? null,
  retiredAt: isoTime(row.retired_at),
  components: [],
  checks: [],
});

// Loads components and checks for a list of lessons in two queries.
const withParts = async (lessons) => {
  if (!lessons.length) return lessons;
  const ids = lessons.map((lesson) => lesson.id);
  const [components, checks] = await Promise.all([
    run(`SELECT lesson_id, component FROM lesson_components WHERE lesson_id IN (${placeholders(ids.length)}) ORDER BY component`, ...ids),
    run(`SELECT id, lesson_id, kind, title, rule_json FROM checks WHERE lesson_id IN (${placeholders(ids.length)}) ORDER BY sort_order, id`, ...ids),
  ]);
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  for (const row of components) byId.get(row.lesson_id)?.components.push(row.component);
  for (const row of checks) {
    byId.get(row.lesson_id)?.checks.push({ id: row.id, kind: row.kind, title: row.title, rule: parseJson(row.rule_json, null) });
  }
  return lessons;
};

// Running the extraction twice on the same incident must not duplicate a
// lesson: the key is the source work item plus the excerpt as found.
export const dedupeKeyOf = (sourceIssueId, excerpt) =>
  createHash('sha256').update(`${sourceIssueId}\n${String(excerpt).trim().toLowerCase()}`).digest('hex');

// The statements of addParts: without the revision for a new proposal (its
// callers may run before v030 is applied), with it for an edit.
const PART_INSERTS = {
  new: {
    component: `INSERT INTO lesson_components (lesson_id, component)
       SELECT id, ? FROM lessons WHERE id = ? AND state = 'PROPOSED'`,
    check: `INSERT INTO checks (id, lesson_id, sort_order, kind, title, rule_json)
       SELECT ?, id, ?, ?, ?, ? FROM lessons WHERE id = ? AND state = 'PROPOSED'`,
  },
  edit: {
    component: `INSERT INTO lesson_components (lesson_id, component)
       SELECT id, ? FROM lessons WHERE id = ? AND state = 'PROPOSED' AND revision = ?`,
    check: `INSERT INTO checks (id, lesson_id, sort_order, kind, title, rule_json)
       SELECT ?, id, ?, ?, ?, ? FROM lessons WHERE id = ? AND state = 'PROPOSED' AND revision = ?`,
  },
};

// Adds components and checks to a lesson that is still PROPOSED. Each row is
// one conditional statement; nothing is written once the lesson has left
// PROPOSED. Returns whether every row was written: a confirmation can land
// between two of these statements, and its caller must not then report the
// whole edit as saved. With `revision` (v030, an edit) a row is also written
// only while the lesson still has the revision the edit claimed, so an edit
// that a later one overtook stops writing (updateProposal).
const addParts = async (lessonId, components, checks, revision = null) => {
  const inserts = revision === null ? PART_INSERTS.new : PART_INSERTS.edit;
  const guarded = revision === null ? [] : [revision];
  let refused = 0;
  for (const component of components) {
    const result = await run(inserts.component, component, lessonId, ...guarded);
    if (affected(result) !== 1) refused += 1;
  }
  for (const [index, check] of checks.entries()) {
    const result = await run(
      inserts.check,
      randomUUID(), index, check.kind, check.title, check.rule ? JSON.stringify(check.rule) : null, lessonId, ...guarded,
    );
    if (affected(result) !== 1) refused += 1;
  }
  return refused === 0;
};

// source_grounded (v015): 1 found, 0 not found, 2 not checked (K1).
const GROUNDED_VALUES = Object.freeze({ found: 1, 'not-found': 0, 'not-checked': 2 });
const GROUNDED_STATUS = Object.freeze({ 1: 'found', 0: 'not-found', 2: 'not-checked' });

// Stores one proposal. Returns { created: true, id } or { created: false,
// duplicate: true } when the same excerpt of the same incident is already
// stored (in any state). `supersedes` is the confirmed lesson a replacement
// replaces; only a replacement writes that column, so the rules and the Rovo
// agent keep the statement they had before v014. `grounded` ('found',
// 'not-found' or 'not-checked') is given for a lesson an AI client drafted
// (A7, v015, K1) and written only
// then; such a lesson is told apart from others by its statement, not by the
// quote of the source (`dedupeOn`), so two lessons from one sentence both stay.
export const createProposal = async ({ proposal, source, rationale, extractor, components, accountId, supersedes = null, grounded = null, dedupeOn = null, declared = null, page = null }) => {
  const id = randomUUID();
  const dedupeText = supersedes ? replacementDedupeText(supersedes, proposal.statement) : (dedupeOn ?? proposal.excerpt ?? proposal.statement);
  const dedupeKey = source?.issueId ? dedupeKeyOf(source.issueId, dedupeText) : null;
  const extra = [
    ...(supersedes ? [['supersedes_lesson_id', supersedes]] : []),
    ...(Object.hasOwn(GROUNDED_VALUES, grounded) ? [['source_grounded', GROUNDED_VALUES[grounded]]] : []),
    // What an MCP client declared about its model (v016, N1).
    ...(declared ? [['source_declared', declaredJson(declared)]] : []),
    // The Confluence page the quote was selected on (v023, decision R).
    ...(page ? [['source_page', pageJson(page)]] : []),
  ];
  try {
    await run(
      `INSERT INTO lessons (id, state, title, statement, rationale, source_issue_id, source_issue_key, source_project_id,
         source_field, source_excerpt, extractor, dedupe_key, proposed_by${extra.map(([column]) => `, ${column}`).join('')})
       VALUES (?, 'PROPOSED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${extra.map(() => ', ?').join('')})`,
      id, proposal.title, proposal.statement, rationale ?? null, source?.issueId ?? null, source?.issueKey ?? null,
      source?.projectId ?? null, source?.field ?? null, proposal.excerpt ?? null, extractor, dedupeKey, accountId ?? null,
      ...extra.map(([, value]) => value),
    );
  } catch (error) {
    if (isDuplicateEntry(error)) return { created: false, duplicate: true };
    throw error;
  }
  await addParts(id, components, proposal.checks ?? []);
  return { created: true, id };
};

// What updateProposal answers when the proposal was edited by someone else
// after the editor loaded it (v030).
export const STALE = 'STALE';

// Whether a proposal that refused an edit is still proposed and no longer
// has the revision the edit held (the one it was made on before the claim,
// the one it claimed after): then the edit lost to another one (STALE),
// otherwise it is not editable any more (false).
const refusal = async (id, held) => {
  const rows = await run(`SELECT state, revision FROM lessons WHERE id = ?`, id);
  const row = rows[0];
  return row && row.state === 'PROPOSED' && Number(row.revision) !== held ? STALE : false;
};

// Replaces title, statement, components and checks of a PROPOSED lesson, as
// of the revision the editor loaded (v030). Returns true when the edit is
// saved as a whole; STALE when someone saved another edit of the proposal
// since that revision (nothing is written then); false when the lesson is
// not (or no longer) PROPOSED, also when it was confirmed while the edit was
// being written and some of its components or checks were refused: the edit
// is then not saved as a whole, and the editor must not be told it was.
//
// Without transactions, the edit first claims the proposal with one
// conditional UPDATE that moves its revision on by one; only the edit that
// claimed it rewrites components and checks, and every one of those
// statements requires the claimed revision. Two edits of one revision: one
// claims it, the other is STALE and writes nothing. An edit claimed later
// (by someone who loaded the claimed revision) stops the earlier one from
// writing further rows and deletes what it wrote, so the parts are never a
// mix of two edits. A failure after the claim leaves the new title and
// statement with the old parts, none, or some of the new ones: the editor is
// told it failed, anyone else is STALE until they reload and see it, and the
// next edit rewrites all of it.
export const updateProposal = async (id, { title, statement, components, checks }, expectedRevision) => {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('updateProposal needs the revision the editor loaded');
  const claimed = expectedRevision + 1;
  const updated = await run(
    `UPDATE lessons SET title = ?, statement = ?, revision = revision + 1 WHERE id = ? AND state = 'PROPOSED' AND revision = ?`,
    title, statement, id, expectedRevision,
  );
  if (affected(updated) !== 1) return refusal(id, expectedRevision);
  await run(
    `DELETE FROM lesson_components WHERE lesson_id = ?
       AND lesson_id IN (SELECT id FROM lessons WHERE id = ? AND state = 'PROPOSED' AND revision = ?)`,
    id, id, claimed,
  );
  await run(
    `DELETE FROM checks WHERE lesson_id = ?
       AND lesson_id IN (SELECT id FROM lessons WHERE id = ? AND state = 'PROPOSED' AND revision = ?)`,
    id, id, claimed,
  );
  // An edit without components and checks writes no row that could be
  // refused, so whether it was overtaken is read back.
  if (!components.length && !checks.length) return (await refusal(id, claimed)) === STALE ? STALE : true;
  if (await addParts(id, components, checks, claimed)) return true;
  return refusal(id, claimed);
};

// State changes. Each is one UPDATE guarded by the expected current state, so
// two people pressing buttons at once cannot both win. A confirmation is also
// guarded by the revision of the proposal the confirmer was shown (v030), so
// an edit saved after the panel loaded is not confirmed with it.
const TRANSITIONS = {
  confirm: {
    sql: `UPDATE lessons SET state = 'CONFIRMED', confirmed_by = ?, confirmed_at = NOW()
          WHERE id = ? AND state = 'PROPOSED'
            AND EXISTS (SELECT 1 FROM lesson_components WHERE lesson_id = ?)
            AND EXISTS (SELECT 1 FROM checks WHERE lesson_id = ?)
            AND revision = ?`,
    params: (id, accountId, revision) => [accountId, id, id, id, revision],
  },
  reject: {
    sql: `UPDATE lessons SET state = 'REJECTED', rejected_by = ?, rejected_at = NOW() WHERE id = ? AND state = 'PROPOSED'`,
    params: (id, accountId) => [accountId, id],
  },
  retire: {
    sql: `UPDATE lessons SET state = 'RETIRED', retired_by = ?, retired_at = NOW() WHERE id = ? AND state = 'CONFIRMED'`,
    params: (id, accountId) => [accountId, id],
  },
};

// Returns true when the state changed and false when it did not; a
// confirmation refused because the proposal, still proposed, has another
// revision than the one given answers STALE instead. A confirmation needs the
// revision the confirmer was shown.
export const transitionLesson = async (id, action, accountId, revision = null) => {
  const transition = TRANSITIONS[action];
  if (!transition) throw new Error(`Unknown lesson action: ${action}`);
  if (action === 'confirm' && (!Number.isSafeInteger(revision) || revision < 0)) {
    throw new Error('Confirming a lesson needs the revision the confirmer was shown');
  }
  const result = await run(transition.sql, ...transition.params(id, accountId ?? null, revision));
  if (affected(result) === 1) return true;
  return action === 'confirm' ? refusal(id, revision) : false;
};

export const getLesson = async (id) => {
  const rows = await run(`SELECT ${LESSON_COLUMNS} FROM lessons WHERE id = ?`, id);
  if (!rows.length) return null;
  const [lesson] = await withParts([toLesson(rows[0])]);
  return lesson;
};

// Lessons proposed from one incident, in every state, oldest first.
export const lessonsFromSource = async (issueId) => {
  const rows = await run(`SELECT ${LESSON_COLUMNS} FROM lessons WHERE source_issue_id = ? ORDER BY proposed_at, id`, issueId);
  return withParts(rows.map(toLesson));
};

// Confirmed lessons that share at least one component with the list.
export const confirmedLessonsFor = async (components) => {
  if (!components.length) return [];
  const rows = await run(
    `SELECT ${LESSON_COLUMNS.split(',').map((column) => `l.${column.trim()}`).join(', ')}
     FROM lessons l
     WHERE l.state = 'CONFIRMED'
       AND l.id IN (SELECT lesson_id FROM lesson_components WHERE component IN (${placeholders(components.length)}))
     ORDER BY l.confirmed_at, l.id`,
    ...components,
  );
  return withParts(rows.map(toLesson));
};

// Proposals that name one of the components, learned from other work items,
// oldest first: one row per (lesson, component) it shares. For the panel's
// hint on a change (decision J); never read by the gate or the AI actions.
export const proposedLessonsFor = async (components, excludeSourceId = null) => {
  if (!components.length) return [];
  const rows = await run(
    `SELECT l.id AS id, l.title AS title, l.source_issue_id AS source_issue_id, l.source_issue_key AS source_issue_key,
            l.source_project_id AS source_project_id, lc.component AS component
     FROM lessons l JOIN lesson_components lc ON lc.lesson_id = l.id
     WHERE l.state = 'PROPOSED' AND lc.component IN (${placeholders(components.length)})
       AND (l.source_issue_id IS NULL OR l.source_issue_id <> ?)
     ORDER BY l.proposed_at, l.id`,
    ...components, excludeSourceId ?? '',
  );
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    sourceId: row.source_issue_id ?? null,
    sourceKey: row.source_issue_key ?? null,
    projectId: row.source_project_id ?? null,
    component: row.component,
  }));
};

// Knowledge version per component: lessons ever confirmed for it (retired
// ones included, so the number never drops). Components without lessons get 0.
export const knowledgeVersions = async (components) => {
  const versions = Object.fromEntries(components.map((component) => [component, 0]));
  if (!components.length) return versions;
  const rows = await run(
    `SELECT lc.component AS component, COUNT(*) AS version
     FROM lesson_components lc JOIN lessons l ON l.id = lc.lesson_id
     WHERE l.confirmed_at IS NOT NULL AND lc.component IN (${placeholders(components.length)})
     GROUP BY lc.component`,
    ...components,
  );
  for (const row of rows) versions[row.component] = Number(row.version);
  return versions;
};

// Every lesson in every state, oldest first, with components and checks, for
// the export (core/export.js). The caller asks for one more than it shows to
// tell a cut; the limit is clamped and written into the text, because Forge
// SQL refuses a bound LIMIT.
export const allLessons = async (limit) => {
  const count = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 1001);
  const rows = await run(`SELECT ${LESSON_COLUMNS} FROM lessons ORDER BY proposed_at, id LIMIT ${count}`);
  return withParts(rows.map(toLesson));
};

// Knowledge version of every component that has a confirmed lesson.
export const allKnowledgeVersions = async () => {
  const rows = await run(
    `SELECT lc.component AS component, COUNT(*) AS version
     FROM lesson_components lc JOIN lessons l ON l.id = lc.lesson_id
     WHERE l.confirmed_at IS NOT NULL
     GROUP BY lc.component ORDER BY lc.component`,
  );
  return Object.fromEntries(rows.map((row) => [row.component, Number(row.version)]));
};

// Fills in the source project of a lesson stored before v012. Only ever sets
// a missing value.
export const setSourceProject = async (lessonId, projectId) => {
  await run(
    `UPDATE lessons SET source_project_id = ? WHERE id = ? AND source_project_id IS NULL`,
    projectId, lessonId,
  );
};

// --- Provenance and replacements (v013, v014; decision J) -------------------
// Read and written by the panel only; the gate never reads them.

// The projects of the further incidents that confirm each lesson (decision
// S2: under the project scope a lesson also applies there): Map(lessonId →
// Set of project IDs). Lessons without any are missing from it. The gate reads
// it only under the project scope, which an admin sets on the admin page (so
// the schema is current), and applies every lesson if it fails.
export const linkedProjects = async (lessonIds) => {
  const projects = new Map();
  if (!lessonIds.length) return projects;
  const rows = await run(
    `SELECT lesson_id, source_project_id FROM lesson_sources
     WHERE lesson_id IN (${placeholders(lessonIds.length)}) AND source_project_id IS NOT NULL`,
    ...lessonIds,
  );
  for (const row of rows) {
    if (!projects.has(row.lesson_id)) projects.set(row.lesson_id, new Set());
    projects.get(row.lesson_id).add(String(row.source_project_id));
  }
  return projects;
};

// Adds a work item as a further incident that confirms a lesson. One
// statement: nothing is written unless the lesson is CONFIRMED and was not
// learned from this work item. Returns { added: true }, { added: false,
// duplicate: true } when the work item already confirms it, or { added: false }
// when the lesson is not (or no longer) confirmed.
export const addLessonSource = async ({ lessonId, source, excerpt, accountId }) => {
  try {
    const result = await run(
      `INSERT INTO lesson_sources (lesson_id, source_issue_id, source_issue_key, source_project_id, source_excerpt, added_by)
       SELECT id, ?, ?, ?, ?, ? FROM lessons
       WHERE id = ? AND state = 'CONFIRMED' AND (source_issue_id IS NULL OR source_issue_id <> ?)`,
      source.issueId, source.issueKey ?? null, source.projectId ?? null, excerpt, accountId ?? null, lessonId, source.issueId,
    );
    return { added: affected(result) === 1 };
  } catch (error) {
    if (isDuplicateEntry(error)) return { added: false, duplicate: true };
    throw error;
  }
};

// Further incidents per lesson, oldest first: Map(lessonId → [{ issueId,
// issueKey, excerpt, addedAt }]). Lessons without any are missing from it.
export const lessonSources = async (lessonIds) => {
  const sources = new Map();
  if (!lessonIds.length) return sources;
  const rows = await run(
    `SELECT lesson_id, source_issue_id, source_issue_key, source_excerpt, added_at FROM lesson_sources
     WHERE lesson_id IN (${placeholders(lessonIds.length)}) ORDER BY added_at, source_issue_id`,
    ...lessonIds,
  );
  for (const row of rows) {
    if (!sources.has(row.lesson_id)) sources.set(row.lesson_id, []);
    sources.get(row.lesson_id).push({
      issueId: row.source_issue_id,
      issueKey: row.source_issue_key ?? null,
      excerpt: row.source_excerpt,
      addedAt: isoTime(row.added_at),
    });
  }
  return sources;
};

// Lessons that this work item confirms as a further incident.
export const lessonsConfirmedBy = async (issueId) => {
  const rows = await run(
    `SELECT ${LESSON_COLUMNS} FROM lessons
     WHERE id IN (SELECT lesson_id FROM lesson_sources WHERE source_issue_id = ?)
     ORDER BY confirmed_at, id`,
    issueId,
  );
  return withParts(rows.map(toLesson));
};

// For each lesson: the lesson it replaces, and its newest replacement that is
// still proposed or confirmed (a rejected replacement changes nothing).
// Map(lessonId → { predecessor, successor }), every ID present.
export const replacementLinks = async (lessonIds) => {
  const links = new Map(lessonIds.map((id) => [id, { predecessor: null, successor: null }]));
  if (!lessonIds.length) return links;
  const [predecessors, successors] = await Promise.all([
    run(
      `SELECT l.id AS lesson_id, p.id AS id, p.title AS title, p.statement AS statement, p.state AS state, p.retired_at AS retired_at
       FROM lessons l JOIN lessons p ON p.id = l.supersedes_lesson_id
       WHERE l.id IN (${placeholders(lessonIds.length)})`,
      ...lessonIds,
    ),
    run(
      `SELECT id, title, state, supersedes_lesson_id FROM lessons
       WHERE supersedes_lesson_id IN (${placeholders(lessonIds.length)}) AND state IN ('PROPOSED', 'CONFIRMED')
       ORDER BY proposed_at, id`,
      ...lessonIds,
    ),
  ]);
  for (const row of predecessors) {
    links.get(row.lesson_id).predecessor = {
      id: row.id,
      title: row.title,
      statement: row.statement,
      state: row.state,
      retiredAt: isoTime(row.retired_at),
    };
  }
  // Ordered oldest first, so the newest replacement is the one that stays.
  for (const row of successors) {
    links.get(row.supersedes_lesson_id).successor = { id: row.id, title: row.title, state: row.state };
  }
  return links;
};

// The lesson a replacement replaces, or null.
export const replacedLessonId = async (lessonId) => {
  const rows = await run(`SELECT supersedes_lesson_id FROM lessons WHERE id = ?`, lessonId);
  return rows[0]?.supersedes_lesson_id ?? null;
};

// For each lesson an AI client drafted since v015: 'found', 'not-found', or
// 'not-checked' (K1: the incident's text was empty or could not be read).
// Lessons by rules or by hand, and drafts stored before v015, are left out.
// Map(lessonId → status); for the panel and the export.
export const groundingOf = async (lessonIds) => {
  const grounding = new Map();
  if (!lessonIds.length) return grounding;
  const rows = await run(
    `SELECT id, source_grounded FROM lessons WHERE id IN (${placeholders(lessonIds.length)}) AND source_grounded IS NOT NULL`,
    ...lessonIds,
  );
  for (const row of rows) {
    const status = GROUNDED_STATUS[Number(row.source_grounded)];
    if (status) grounding.set(row.id, status);
  }
  return grounding;
};

// For each lesson an MCP client drafted since v016: the model and route it
// declared. Map(lessonId → { model, route }); panel and export only.
export const declaredOf = async (lessonIds) => {
  const declared = new Map();
  if (!lessonIds.length) return declared;
  const rows = await run(
    `SELECT id, source_declared FROM lessons WHERE id IN (${placeholders(lessonIds.length)}) AND source_declared IS NOT NULL`,
    ...lessonIds,
  );
  for (const row of rows) {
    const value = parseDeclared(row.source_declared);
    if (value) declared.set(row.id, value);
  }
  return declared;
};

// For each lesson quoted from a Confluence page (v023): the page.
// Map(lessonId → { contentId, spaceKey, contentType, personal? }); panel and
// export only.
export const pagesOf = async (lessonIds) => {
  const pages = new Map();
  if (!lessonIds.length) return pages;
  const rows = await run(
    `SELECT id, source_page FROM lessons WHERE id IN (${placeholders(lessonIds.length)}) AND source_page IS NOT NULL`,
    ...lessonIds,
  );
  for (const row of rows) {
    const page = parsePage(row.source_page);
    if (page) pages.set(row.id, page);
  }
  return pages;
};

// The revision of each proposal (v030), which an edit sends back so that an
// edit made meanwhile is not overwritten (updateProposal). Map(lessonId →
// revision); panel only, never on the gate path.
export const revisionsOf = async (lessonIds) => {
  const revisions = new Map();
  if (!lessonIds.length) return revisions;
  const rows = await run(`SELECT id, revision FROM lessons WHERE id IN (${placeholders(lessonIds.length)})`, ...lessonIds);
  for (const row of rows) revisions.set(row.id, Number(row.revision));
  return revisions;
};

// Whether a replacement of the lesson is waiting for a decision.
export const hasPendingReplacement = async (lessonId) => {
  const rows = await run(`SELECT id FROM lessons WHERE supersedes_lesson_id = ? AND state = 'PROPOSED'`, lessonId);
  return rows.length > 0;
};
