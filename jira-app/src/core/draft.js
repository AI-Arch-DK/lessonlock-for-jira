// Lessons drafted by an AI client (SCOPE item 8). The Rovo agent reads the
// incident's postmortem through get-incident-postmortem, writes the lessons
// itself and hands them to draft-lessons, which stores them as PROPOSED with
// the extractor `rovo`. A client connected through the Atlassian MCP server
// (ChatGPT, Claude, or a local model behind an MCP client) does the same
// through read-incident-postmortem and propose-lessons, extractor `mcp`, for
// OPEN projects, or more where the admin trusts a declared internal model
// (core/trust.js). From there they are ordinary proposals: a person edits,
// confirms or rejects them in the panel, and nothing is a check until then.
// Pure: no Forge imports.
import { adfToBlocks } from './adf.js';
import { CALLERS } from './disclosure.js';
import { MAX_PROPOSALS, MAX_TEXT, MAX_TITLE, suggestChecks, truncate } from './extract.js';
import { multilineSecretSpans } from './input.js';

export const EXTRACTOR = 'rovo';
// The extractor stored on a drafted lesson, and the tool names an answer
// refers to, follow the caller (core/disclosure.js names them).
export const extractorFor = (caller) => (caller === CALLERS.MCP ? 'mcp' : EXTRACTOR);
export const DRAFT_TOOLS = Object.freeze({
  rovo: Object.freeze({ read: 'get-incident-postmortem', write: 'draft-lessons', who: 'the agent' }),
  mcp: Object.freeze({ read: 'read-incident-postmortem', write: 'propose-lessons', who: 'the assistant' }),
});
export const toolsFor = (caller) => DRAFT_TOOLS[caller] ?? DRAFT_TOOLS.rovo;
export const MAX_POSTMORTEM = 6000;

// What a drafted lesson looks like, as the Rovo agent is told it in the
// manifest's agent prompt, sentence for sentence (draft.test.mjs holds the two
// together). The Forge LLM drafting job (core/forgellm.js) gives the model the
// same sentences, so a draft has the same shape whoever wrote it.
export const DRAFTING_RULES = Object.freeze([
  'in the comments, take only what the team agreed to do differently.',
  'Write at most five lessons from them: one sentence each, in the imperative, concrete enough to be checked before a ' +
    'release, naming the component when it matters (for example "Every migration on payments-db sets lock_timeout.").',
  'Do not copy the action items word for word if they are vague.',
  'If the postmortem and the comments are empty, say so and draft nothing.',
]);
// Comments of the incident (P5): at most this many characters, newest kept.
export const MAX_COMMENTS_TEXT = 4000;

// Whether an AI client may read an incident's text and draft lessons for a
// project at this privacy level. It matches the disclosure matrix: the Rovo
// agent (AI that stays on Atlassian) gets the full status at OPEN and
// FILTERED; a client outside Atlassian (MCP) only at OPEN. SEALED projects
// keep their text to themselves; the rules in the panel still work. An
// unknown caller or level draws nothing.
const DRAFTING = Object.freeze({
  rovo: Object.freeze({ OPEN: true, FILTERED: true, SEALED: false }),
  mcp: Object.freeze({ OPEN: true, FILTERED: false, SEALED: false }),
});
export const draftingAllowed = (level, caller = CALLERS.ROVO) => DRAFTING[caller]?.[level] === true;

// "- lesson", "* lesson", "– lesson", "1. lesson", "1) lesson", "- [ ] lesson"
// → "lesson". Inner whitespace is collapsed the way adf.js does it, so a
// drafted sentence equals the same sentence found by the rules. A dash is a
// bullet only with white space after it, as in adf.js: "-----BEGIN … PRIVATE
// KEY-----" with one dash taken off is a header no scan knows.
const unbullet = (line) =>
  line
    .replace(/^\s*(?:[-–—]\s+|[*•]\s*|\d+[.)]\s+)(?:\[[ xX]\]\s*)?/, '')
    .replace(/\s+/g, ' ')
    .trim();

const secretsOnOneLine = (text) => {
  let joined = text;
  for (const { start, end } of multilineSecretSpans(text).sort((a, b) => b.start - a.start)) {
    joined = joined.slice(0, start) + joined.slice(start, end).replace(/\s*[\r\n]+\s*/g, ' ') + joined.slice(end);
  }
  return joined;
};

// What two drafted lines are told apart by: letter case and the sentence
// punctuation at the end do not make another lesson. Trimmed by a loop, as
// extract.js trims, since a regular expression over a long run of dots is
// quadratic. The key only: the stored text keeps its full stop.
const dedupeKey = (statement) => {
  const lower = statement.toLowerCase();
  let end = lower.length;
  while (end > 0 && /[\s.!?;:…。]/.test(lower[end - 1])) end -= 1;
  return lower.slice(0, end);
};

// One lesson per line. Returns the proposals in order, without repeats, at
// most MAX_PROPOSALS of them; `truncated` says lines were dropped at the cap,
// `shortened` how many lines were cut at MAX_TEXT. Anything but a string is
// an empty draft. The whole draft is looked at for a secret that runs over
// several lines (a private key) before it is split, and such a secret is put
// on one line: it becomes one proposal that the scan blocks whole
// (screenProposals), not a header that is blocked and body lines that match
// nothing and would be stored.
export const parseDraft = (text) => {
  const lines = secretsOnOneLine(typeof text === 'string' ? text : '').split(/\r?\n/).map(unbullet).filter(Boolean);
  const seen = new Set();
  const proposals = [];
  let shortened = 0;
  for (const raw of lines) {
    const statement = truncate(raw, MAX_TEXT);
    if (statement !== raw) shortened += 1;
    const key = dedupeKey(statement);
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
