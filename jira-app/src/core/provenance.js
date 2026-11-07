// Provenance and history of lessons (decision J). A confirmed lesson can be
// confirmed again by further incidents, each with a quote from its
// description ("confirmed by N incidents"), and replaced by a better wording
// ("Previously: …"). Neither changes the gate: further incidents only add
// provenance, and a replacement is an ordinary proposal until a person
// confirms it. Pure: no Forge imports.
import { truncate } from './extract.js';

// A quote shorter than this is not evidence of anything ("the", "lock").
export const MIN_QUOTE = 12;
export const MAX_QUOTE = 2000;
// How much of a quote the panel shows.
export const SHOWN_QUOTE = 280;

const collapse = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

// A list bullet and quote marks people copy along with a sentence. A quote is
// searched as a substring, so dropping a closing mark never loses a match.
const unwrap = (text) =>
  collapse(text)
    .replace(/^[-*•–—]\s+/, '')
    .replace(/^["'`“”„‘’«»]+|["'`“”„‘’«»]+$/g, '')
    .trim();

// Finds a quote in a description (blocks from adf.js) and returns it as it
// stands there, or null. It must appear word for word; only whitespace and
// letter case may differ. Blocks are joined with a space, so a quote may run
// across a paragraph or list item boundary, as it does when copied from the
// page. The stored quote is always text of the description, never what was
// typed.
export const findQuote = (blocks, quote) => {
  const wanted = unwrap(quote);
  if (wanted.length < MIN_QUOTE) return null;
  const text = (Array.isArray(blocks) ? blocks : []).map((block) => block?.text ?? '').filter(Boolean).join(' ');
  const exact = text.indexOf(wanted);
  if (exact >= 0) return text.slice(exact, exact + wanted.length);
  // Lower-casing changes the length of a few characters (for example "İ");
  // then only the exact match counts, so the slice below stays aligned.
  const lowerText = text.toLowerCase();
  const lowerWanted = wanted.toLowerCase();
  if (lowerText.length !== text.length || lowerWanted.length !== wanted.length) return null;
  const at = lowerText.indexOf(lowerWanted);
  return at >= 0 ? text.slice(at, at + wanted.length) : null;
};

// The proposal that replaces a confirmed lesson quotes the same excerpt as the
// lesson it replaces, so the excerpt cannot tell them apart for the UNIQUE
// dedupe key: the replaced lesson and the new statement do.
export const replacementDedupeText = (replacedId, statement) => `replaces ${replacedId}\n${statement}`;

const shown = (text) => (text ? truncate(collapse(text), SHOWN_QUOTE) : null);

// What the panel shows about where a lesson came from and what it replaced.
//   lesson:      { source: { issueKey, excerpt } | null }
//   sources:     further incidents, oldest first: [{ issueKey, excerpt, addedAt }]
//   predecessor: the lesson this one replaces: { id, title, statement, state, retiredAt } | null
//   successor:   the newest replacement of this lesson that is still proposed
//                or confirmed: { id, title, state } | null
// incidents counts the incident the lesson was learned from and every further
// one; each source carries its quote, cut for display.
export const provenanceView = ({ lesson, sources = [], predecessor = null, successor = null }) => {
  const list = [
    ...(lesson?.source?.issueKey ? [{ issueKey: lesson.source.issueKey, quote: shown(lesson.source.excerpt), first: true, addedAt: null }] : []),
    ...sources.map((source) => ({ issueKey: source.issueKey ?? null, quote: shown(source.excerpt), first: false, addedAt: source.addedAt ?? null })),
  ];
  return {
    incidents: list.length,
    sources: list,
    // A replacement shows the lesson it replaces: still applying while the
    // replacement is only proposed, retired once it is confirmed.
    previously: predecessor
      ? {
        id: predecessor.id,
        title: predecessor.title,
        statement: shown(predecessor.statement),
        state: predecessor.state,
        retiredAt: predecessor.retiredAt ?? null,
      }
      : null,
    replacement: successor ? { id: successor.id, title: successor.title, state: successor.state } : null,
  };
};

// How many proposals to name per component; the rest are counted.
export const SHOWN_PROPOSALS = 5;

// Proposals waiting for a person, grouped by component in the order of the
// work item's components (decision J, item 4). rows: [{ id, title, sourceKey,
// component }] as the store returns them. A hint for people only: proposals
// are not checks, and the gate, its reason code and the AI answers never see
// them.
export const pendingByComponent = (rows, components) =>
  (components ?? [])
    .map((component) => {
      const lessons = (rows ?? []).filter((row) => row.component === component);
      return {
        component,
        count: lessons.length,
        lessons: lessons.slice(0, SHOWN_PROPOSALS).map(({ id, title, sourceKey }) => ({ id, title, sourceKey })),
      };
    })
    .filter((group) => group.count > 0);
