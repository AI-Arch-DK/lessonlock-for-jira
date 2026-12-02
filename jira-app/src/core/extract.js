// Rule-based lesson extraction from a postmortem. The input is the block list
// from adf.js; the output is a list of *proposals*. A proposal is never a
// lesson by itself: it is stored as PROPOSED and a person reviews, edits and
// confirms it before it turns into checks.

// Section headings that hold lessons: every list item (or, when the section
// has no list, every paragraph) becomes one proposal.
const LESSON_SECTIONS = new Set([
  'lessons learned',
  'lessons',
  'what we will do differently',
  'action items',
  'follow-ups',
  'follow ups',
  'follow-up actions',
  'follow up actions',
  'prevention',
]);

// Section headings whose text explains *why*: stored as the rationale of every
// proposal from the same incident.
const RATIONALE_SECTIONS = new Set(['root cause', 'root causes', 'contributing factors']);

export const EXTRACTOR = 'rules-v1';
export const MAX_PROPOSALS = 10;
export const MAX_TITLE = 120;
export const MAX_TEXT = 2000;

// White space, colons and full stops at the end, trimmed by a loop: the
// regular expression /[\s:.]+$/ retries from every position of a long run of
// them, quadratic in its length (seconds for a paragraph of 40 000 dots).
const trimTrailing = (text) => {
  let end = text.length;
  while (end > 0 && /[\s:.]/.test(text[end - 1])) end -= 1;
  return text.slice(0, end);
};

// "3. Action items:" → "action items"
const sectionKey = (text) =>
  trimTrailing(text.toLowerCase().replace(/^(?:\d+[.)]\s*|#+\s*)/, ''))
    .replace(/\s+/g, ' ')
    .trim();

const kindOfKey = (key) => {
  if (LESSON_SECTIONS.has(key)) return 'lesson';
  if (RATIONALE_SECTIONS.has(key)) return 'rationale';
  return null;
};

// The other-language part of a bilingual heading may be any short text.
const MAX_OTHER_LANGUAGE = 80;

// A heading in another language that carries the English name beside it:
// "Первопричина (Root cause)" or "Уроки / Lessons learned". Only an exact known
// name qualifies, as the last parenthesis or as one side of a single slash;
// "Not the root cause (really)" and "root cause" inside a sentence do not.
const bilingualKind = (key) => {
  if (key.endsWith(')')) {
    const open = key.lastIndexOf('(');
    if (open > 0 && key.slice(0, open).trim() && open <= MAX_OTHER_LANGUAGE) {
      return kindOfKey(sectionKey(key.slice(open + 1, -1)));
    }
    return null;
  }
  const parts = key.split('/').map((part) => part.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [left, right] = parts;
  if (right.length <= MAX_OTHER_LANGUAGE && kindOfKey(left)) return kindOfKey(left);
  if (left.length <= MAX_OTHER_LANGUAGE && kindOfKey(right)) return kindOfKey(right);
  return null;
};

// bilingual: only for a heading block. A paragraph (a plain sentence) must be
// the exact name, so "Prevention / detection" in running text opens nothing.
const sectionKind = (text, bilingual = false) => {
  const key = sectionKey(text);
  return kindOfKey(key) ?? (bilingual ? bilingualKind(key) : null);
};

// A paragraph such as "Root cause: the migration locked the orders table"
// opens the section and carries its first piece of content after the colon.
const inlineSection = (text) => {
  const match = text.match(/^([^:]{3,40}):\s*(.+)$/);
  if (!match) return null;
  const kind = sectionKind(match[1]);
  return kind ? { kind, rest: match[2].trim() } : null;
};

// The first `end` UTF-16 units of a text, less one when that would cut an emoji
// (or any other character outside the basic plane) in two: half of one is not
// text, and a comment or a column may refuse it. The limits stay in units, as
// input.js counts them.
const head = (text, end) => {
  const last = text.charCodeAt(end - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end);
};

// Cuts at a word boundary and marks the cut.
export const truncate = (text, max) => {
  if (text.length <= max) return text;
  const cut = head(text, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

// Cuts anywhere and marks the cut: a title made of a longer text.
export const clip = (text, max) => (text.length <= max ? text : `${head(text, max - 1)}…`);

// A label named in the statement becomes a field rule. Only unambiguous forms
// count: a quoted label (label `rollback-plan`, label "db"), or an unquoted
// one with a hyphen or underscore (label rollback-plan). "Label it" does not.
const QUOTED_LABEL = /\blabel(?:led|ed|s)?\s*(?:[:=]\s*)?[`'"“‘]([^`'"”’\s]{1,255})[`'"”’]/i;
const PLAIN_LABEL = /\blabel(?:led|ed)?\s*(?:[:=]\s*)?([A-Za-z0-9]+[-_][A-Za-z0-9_-]*)/i;

export const labelIn = (statement) => {
  const match = statement.match(QUOTED_LABEL) ?? statement.match(PLAIN_LABEL);
  return match ? match[1] : null;
};

// A check's title is stored in 255 characters (core/input.js LIMITS.title). A
// label rule is titled after its label, so the label fits what is left; the
// panel's lesson form refuses a longer one (core/input.js parseCheck).
export const MAX_CHECK_TITLE = 255;
export const labelCheckTitle = (label) => `Label "${label}" is present`;
export const MAX_RULE_LABEL = MAX_CHECK_TITLE - labelCheckTitle('').length;

// The attestation suggested for a statement: the statement itself, cut to fit
// a check's title. Every path that proposes a lesson titles its attestation so,
// and the panel's lesson form recognises a check made this way by it
// (core/lessonform.js).
export const suggestedAttestation = (statement) => truncate(statement, MAX_CHECK_TITLE);

// Checks suggested for a statement: always an attestation, plus a label rule
// when the statement names a label short enough to title the check after.
export const suggestChecks = (statement) => {
  const checks = [{ kind: 'ATTESTATION', title: suggestedAttestation(statement), rule: null }];
  const label = labelIn(statement);
  if (label && label.length <= MAX_RULE_LABEL) {
    checks.push({ kind: 'FIELD_RULE', title: labelCheckTitle(label), rule: { type: 'label', label } });
  }
  return checks;
};

// blocks: output of adfToBlocks. Returns the proposals in document order, the
// rationale text, the sections found (for the panel to explain an empty result)
// and whether proposals were cut at MAX_PROPOSALS.
export const extractLessons = (blocks) => {
  const sections = [];
  let current = null;

  const open = (kind, title) => {
    current = { kind, title, lead: [], items: [], paragraphs: [] };
    sections.push(current);
  };

  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block.type === 'heading') {
      const kind = sectionKind(block.text, true);
      if (kind) open(kind, block.text);
      else current = null; // any other heading ends the section
      continue;
    }
    if (block.type === 'paragraph') {
      const kind = sectionKind(block.text);
      if (kind) {
        open(kind, block.text);
        continue;
      }
      const inline = inlineSection(block.text);
      if (inline) {
        open(inline.kind, block.text);
        current.lead.push(inline.rest);
        continue;
      }
    }
    if (!current) continue;
    if (block.type === 'item') current.items.push(block.text);
    else if (block.type === 'paragraph') current.paragraphs.push(block.text);
  }

  const rationale = sections
    .filter((section) => section.kind === 'rationale')
    .flatMap((section) => [...section.lead, ...section.paragraphs, ...section.items])
    .join(' ')
    .trim();

  // Inside a lesson section, list items win; paragraphs count only when the
  // section has no list (prose such as "Next time we will …"). The text after
  // an inline opening ("Action items: set lock_timeout.") is a lesson either
  // way: it was written as one, and the README offers that form, so a list
  // that follows must not drop it.
  const statements = sections
    .filter((section) => section.kind === 'lesson')
    .flatMap((section) => [...section.lead, ...(section.items.length ? section.items : section.paragraphs)]);

  const seen = new Set();
  const proposals = [];
  for (const raw of statements) {
    const statement = truncate(raw.trim(), MAX_TEXT);
    const key = statement.toLowerCase();
    // A line of punctuation only ("...", "-") says nothing to confirm.
    if (!/[\p{L}\p{N}]/u.test(statement) || seen.has(key)) continue;
    seen.add(key);
    proposals.push({
      title: truncate(statement, MAX_TITLE),
      statement,
      excerpt: statement,
      checks: suggestChecks(statement),
    });
  }

  return {
    extractor: EXTRACTOR,
    proposals: proposals.slice(0, MAX_PROPOSALS),
    truncated: proposals.length > MAX_PROPOSALS,
    rationale: rationale ? truncate(rationale, MAX_TEXT) : null,
    sections: sections.map((section) => ({ kind: section.kind, title: section.title })),
  };
};
