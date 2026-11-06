// Lessons drafted by the Rovo agent (SCOPE item 8). The agent reads the
// incident's postmortem through get-incident-postmortem, writes the lessons
// itself and hands them to draft-lessons, which stores them as PROPOSED with
// the extractor `rovo`. From there they are ordinary proposals: a person
// edits, confirms or rejects them in the panel, and nothing is a check until
// then. Pure: no Forge imports.
import { MAX_PROPOSALS, MAX_TEXT, MAX_TITLE, suggestChecks, truncate } from './extract.js';

export const EXTRACTOR = 'rovo';
export const MAX_POSTMORTEM = 6000;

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

// The postmortem as plain text for the agent: headings and list items kept
// (blocks as adf.js returns them), cut at MAX_POSTMORTEM characters.
export const postmortemText = (blocks) => {
  const lines = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!block?.text) continue;
    if (block.type === 'heading') lines.push(`## ${block.text}`);
    else if (block.type === 'item') lines.push(`- ${block.text}`);
    else lines.push(block.text);
  }
  const text = lines.join('\n');
  return { text: truncate(text, MAX_POSTMORTEM), truncated: text.length > MAX_POSTMORTEM };
};
