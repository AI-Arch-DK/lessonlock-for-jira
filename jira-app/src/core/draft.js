// Lessons drafted by the Rovo agent (SCOPE item 8). The agent reads the
// incident's postmortem through get-incident-postmortem, writes the lessons
// itself and hands them to draft-lessons, which stores them as PROPOSED with
// the extractor `rovo`. From there they are ordinary proposals: a person
// edits, confirms or rejects them in the panel, and nothing is a check until
// then. Pure: no Forge imports.
import { adfToBlocks } from './adf.js';
import { MAX_PROPOSALS, MAX_TEXT, MAX_TITLE, suggestChecks, truncate } from './extract.js';

export const EXTRACTOR = 'rovo';
export const MAX_POSTMORTEM = 6000;
// Comments of the incident (P5): at most this many characters, newest kept.
export const MAX_COMMENTS_TEXT = 4000;

// Whether the Rovo agent (AI that stays on Atlassian) may read an incident's
// text and draft lessons for a project at this privacy level. It matches the
// disclosure matrix: Rovo gets the full status at OPEN and FILTERED. SEALED
// projects keep their text to themselves; the rules in the panel still work.
const DRAFTING = Object.freeze({ OPEN: true, FILTERED: true, SEALED: false });
export const draftingAllowed = (level) => DRAFTING[level] === true;

// "- lesson", "* lesson", "– lesson", "1. lesson", "1) lesson", "- [ ] lesson"
// → "lesson". Inner whitespace is collapsed the way adf.js does it, so a
// drafted sentence equals the same sentence found by the rules.
const unbullet = (line) =>
  line
    .replace(/^\s*(?:[-*•–—]\s*|\d+[.)]\s+)(?:\[[ xX]\]\s*)?/, '')
    .replace(/\s+/g, ' ')
    .trim();

// One lesson per line. Returns the proposals in order, without repeats, at
// most MAX_PROPOSALS of them; `truncated` says lines were dropped at the cap,
// `shortened` how many lines were cut at MAX_TEXT. Anything but a string is
// an empty draft.
export const parseDraft = (text) => {
  const lines = (typeof text === 'string' ? text : '').split(/\r?\n/).map(unbullet).filter(Boolean);
  const seen = new Set();
  const proposals = [];
  let shortened = 0;
  for (const raw of lines) {
    const statement = truncate(raw, MAX_TEXT);
    if (statement !== raw) shortened += 1;
    const key = statement.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    proposals.push({ title: truncate(statement, MAX_TITLE), statement, excerpt: statement, checks: suggestChecks(statement) });
  }
  return { proposals: proposals.slice(0, MAX_PROPOSALS), truncated: proposals.length > MAX_PROPOSALS, shortened };
};

// The rationale the agent gives (the root cause), or null.
export const parseRationale = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? truncate(text, MAX_TEXT) : null;
};

// Blocks as adf.js returns them, as plain text: headings as "## …", list
// items as "- …", paragraphs as they are.
const blocksText = (blocks) => {
  const lines = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!block?.text) continue;
    if (block.type === 'heading') lines.push(`## ${block.text}`);
    else if (block.type === 'item') lines.push(`- ${block.text}`);
    else lines.push(block.text);
  }
  return lines.join('\n');
};

// The postmortem as plain text for the agent, cut at MAX_POSTMORTEM characters.
export const postmortemText = (blocks) => {
  const text = blocksText(blocks);
  return { text: truncate(text, MAX_POSTMORTEM), truncated: text.length > MAX_POSTMORTEM };
};

// The incident's comments as plain text for the agent (P5), oldest first.
// comments: as Jira's comment API returns them ({ body, created, author }).
// Comments written by apps (Lessonlock's own notices, automation) are left
// out, and so is every author: the agent drafts lessons, not a who-said-what.
// Mentions are "@someone" already (adf.js). When the comments exceed
// MAX_COMMENTS_TEXT characters, the newest are kept: the conclusions of a
// discussion come last. A single comment longer than that is cut. `total` is
// how many comments the work item has, when Jira returned only the newest.
export const commentsText = (comments, total = null) => {
  const written = (Array.isArray(comments) ? comments : [])
    .filter((comment) => comment && comment.author?.accountType !== 'app')
    .map((comment) => ({
      at: Date.parse(comment.created ?? '') || 0,
      date: String(comment.created ?? '').slice(0, 10),
      text: blocksText(adfToBlocks(comment.body)),
    }))
    .filter((comment) => comment.text)
    .sort((a, b) => a.at - b.at);
  const kept = [];
  let used = 0;
  let shortened = false;
  for (const comment of [...written].reverse()) {
    const entry = `### Comment${comment.date ? ` of ${comment.date}` : ''}\n${comment.text}`;
    if (kept.length && used + entry.length + 2 > MAX_COMMENTS_TEXT) break;
    const shown = truncate(entry, MAX_COMMENTS_TEXT);
    shortened = shortened || shown !== entry;
    kept.unshift(shown);
    used += shown.length + 2;
  }
  const given = Array.isArray(comments) ? comments.length : 0;
  const more = Number.isInteger(total) && total > given;
  return { text: kept.join('\n\n'), count: kept.length, truncated: shortened || more || kept.length < written.length };
};
