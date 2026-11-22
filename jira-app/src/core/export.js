// Export for auditors and migrations (decision M, A6): the audit log as CSV
// and the lessons as JSON, built on the server and shown on the admin page as
// text to copy (UI Kit has no supported file download). Pure, so it is
// unit-tested. Account IDs never leave the app this way: a row names a role
// ("a person", "the app", "an AI client"), as the rest of the UI does. Texts
// people wrote — lesson statements, excerpts, evidence — are included: the
// admin sees them on the site anyway.
import { describeAudit } from './audit.js';
import { pageUrl } from './confluence.js';
import { PERSONAL_PATTERNS } from './input.js';

// Texts people wrote may hold an account ID or an e-mail address (the save
// only flags them). An export promises no account IDs, and an ID in free text
// is not erased when the account closes, so both are replaced by a fixed
// placeholder on the way out; what is stored stays as it is. Every e-mail
// shaped text counts here, reserved test domains included: the scan skips
// those, an export has no reason to.
const MASKED = Object.freeze({ ACCOUNT_ID: '[account ID removed]', EMAIL: '[e-mail removed]' });
const MASKS = PERSONAL_PATTERNS.filter(({ kind }) => MASKED[kind]).map(({ kind, pattern }) => ({
  placeholder: MASKED[kind],
  pattern: new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`),
}));

export const maskPersonal = (text) =>
  (typeof text === 'string' ? MASKS.reduce((masked, { pattern, placeholder }) => masked.replace(pattern, placeholder), text) : text);

// Every string inside a value, masked; numbers, booleans and nulls pass.
const maskDeep = (value) => {
  if (typeof value === 'string') return maskPersonal(value);
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [maskPersonal(key), maskDeep(inner)]));
  return value;
};

// A page as the export names it: its ID, type and space (null for a personal
// space, whose key names a person).
// The key is dropped whenever the page is marked personal, whatever it holds.
const pageFields = (page) => ({ contentId: page.contentId, contentType: page.contentType, spaceKey: page.personal ? null : page.spaceKey ?? null, personalSpace: Boolean(page.personal) });

export const EXPORT_KINDS = Object.freeze(['audit', 'lessons']);
export const EXPORT_DAYS = Object.freeze([7, 30, 90, 365]);
export const DEFAULT_EXPORT_DAYS = 30;
// The page shows the result in a code block; these keep it readable and the
// resolver answer small. The store reads one row more to tell a cut.
export const EXPORT_LIMITS = Object.freeze({ audit: 2000, lessons: 500 });

// Who did it, without the account: the describeAudit roles in words.
const ROLE_WORDS = Object.freeze({
  user: 'a person',
  'former-user': 'a former user',
  app: 'the app',
  companion: 'the Bitbucket companion',
  unnamed: 'an AI client',
});

// { kind, days } from what the page sent, or null for anything else.
export const parseExportRequest = (payload) => {
  const kind = EXPORT_KINDS.includes(payload?.kind) ? payload.kind : null;
  if (!kind) return null;
  if (kind === 'lessons') return { kind, days: null };
  const days = Number(payload?.days ?? DEFAULT_EXPORT_DAYS);
  return EXPORT_DAYS.includes(days) ? { kind, days } : null;
};

// The start of the period: `days` whole days before `now`.
export const exportSince = (now, days) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

// A read of `limit + 1` rows tells whether the export is cut.
export const cut = (rows, limit) => ({ rows: rows.slice(0, limit), truncated: rows.length > limit });

// One CSV field (RFC 4180). A value that a spreadsheet would read as a formula
// (starting with = + - @, a tab or a carriage return) gets a leading
// apostrophe, so opening the file never runs anything.
export const csvCell = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const csvLine = (cells) => cells.map(csvCell).join(',');

export const AUDIT_CSV_HEADER = Object.freeze(['time_utc', 'who', 'action', 'event', 'work_item', 'details']);

// entries: as the store returns them ({ at, actor, action, issueId, detail }),
// oldest first; keys: work item ID → key. Returns the CSV text and the number
// of data rows. The actor is read only to tell a person from the app; it is
// never written.
export const auditCsv = (entries, keys = {}) => {
  const lines = [csvLine(AUDIT_CSV_HEADER)];
  for (const entry of entries) {
    const described = describeAudit(entry);
    lines.push(csvLine([
      entry.at ?? '',
      ROLE_WORDS[described.by] ?? described.by,
      described.label,
      entry.action,
      (entry.issueId ? keys[entry.issueId] : null) ?? entry.detail?.key ?? '',
      described.detail,
    ].map(maskPersonal)));
  }
  return { text: `${lines.join('\r\n')}\r\n`, rows: entries.length };
};

// Who proposed or decided a lesson, without the account. A proposal through an
// MCP client names no user; one drafted through Forge LLM is stored by the app
// (core/forgellm.js); an erased account reads as a former user.
const NO_PROPOSER = Object.freeze({ mcp: 'an AI client', 'forge-llm': 'the app' });

const lessonRole = (accountId, extractor = null) => {
  if (accountId) return 'a person';
  return (extractor && Object.hasOwn(NO_PROPOSER, extractor) ? NO_PROPOSER[extractor] : null) ?? 'a former user';
};

const step = (at, accountId, extractor = null) => (at ? { at, by: lessonRole(accountId, extractor) } : null);

// lessons: as the store returns them (with components and checks); sources:
// Map(lessonId → further incidents); links: Map(lessonId → { predecessor,
// successor }); grounding: Map(lessonId → whether an AI-drafted lesson was
// found in the incident's text; absent for lessons by rules or by hand and
// for drafts stored before v015); versions: { component: knowledge version }.
// Returns the export object; the resolver turns it into indented JSON.
export const lessonsExport = (lessons, options = {}) => maskDeep(buildLessonsExport(lessons, options));

const buildLessonsExport = (lessons, { sources = new Map(), links = new Map(), grounding = new Map(), declared = new Map(), pages = new Map(), siteUrl = null, versions = {}, exportedAt = null, truncated = false, limit = EXPORT_LIMITS.lessons } = {}) => ({
  format: 'lessonlock-lessons',
  formatVersion: 1,
  exportedAt,
  lessonCount: lessons.length,
  truncated,
  limit,
  knowledgeVersions: versions,
  lessons: lessons.map((lesson) => ({
    id: lesson.id,
    state: lesson.state,
    title: lesson.title,
    statement: lesson.statement,
    rationale: lesson.rationale ?? null,
    components: lesson.components ?? [],
    checks: (lesson.checks ?? []).map((check) => ({ kind: check.kind, title: check.title, rule: check.rule ?? null })),
    source: {
      workItem: lesson.source?.issueKey ?? null,
      field: lesson.source?.field ?? null,
      excerpt: lesson.source?.excerpt ?? null,
      extractor: lesson.extractor,
      // The Confluence page the quote was selected on (decision R).
      page: pages.has(lesson.id) ? { ...pageFields(pages.get(lesson.id)), url: pageUrl(siteUrl, pages.get(lesson.id)) } : null,
    },
    // 'found' → true, 'not-found' → false; not checked and unknown → null.
    grounded: grounding.get(lesson.id) === 'found' ? true : grounding.get(lesson.id) === 'not-found' ? false : null,
    groundingStatus: grounding.get(lesson.id) ?? null,
    // What an MCP client declared about its model (N1): declared, not verified.
    declared: declared.get(lesson.id) ?? null,
    furtherIncidents: (sources.get(lesson.id) ?? []).map((source) => ({
      workItem: source.issueKey ?? null,
      excerpt: source.excerpt,
      addedAt: source.addedAt,
    })),
    replaces: links.get(lesson.id)?.predecessor?.id ?? null,
    replacedBy: links.get(lesson.id)?.successor?.id ?? null,
    proposed: step(lesson.proposedAt, lesson.proposedBy, lesson.extractor),
    confirmed: step(lesson.confirmedAt, lesson.confirmedBy),
    rejected: step(lesson.rejectedAt, lesson.rejectedBy),
    retired: step(lesson.retiredAt, lesson.retiredBy),
  })),
});

// What the audit log records about an export: what, the period and the size.
export const exportAuditDetail = ({ kind, days, rows, truncated }) => ({ kind, days, rows, truncated });
