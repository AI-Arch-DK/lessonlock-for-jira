// Provenance and history of lessons (decision J). A confirmed lesson can be
// confirmed again by further incidents, each with a quote from its
// description ("confirmed by N incidents"), and replaced by a better wording
// ("Previously: …"). Neither changes the gate: further incidents only add
// provenance, and a replacement is an ordinary proposal until a person
// confirms it. Pure: no Forge imports.
import { truncate } from './extract.js';
import { locate } from './quote.js';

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
// stands there, or null (core/quote.js, K1). Word for word, where letter
// case, white space and typographic quotes and dashes may differ; or, for a
// quote of at least four significant words, by its first and last words in
// order within a span not much longer than the quote. Blocks are joined with a
// space, so a quote may run across a paragraph or list item boundary, as it
// does when copied from the page. The stored quote is always text of the
// description, never what was typed.
export const findQuote = (blocks, quote) => {
  const wanted = unwrap(quote);
  if (wanted.length < MIN_QUOTE) return null;
  const text = (Array.isArray(blocks) ? blocks : []).map((block) => block?.text ?? '').filter(Boolean).join(' ');
  return locate(text, wanted, { minChars: MIN_QUOTE })?.text ?? null;
};

// The proposal that replaces a confirmed lesson quotes the same excerpt as the
// lesson it replaces, so the excerpt cannot tell them apart for the UNIQUE
// dedupe key: the replaced lesson and the new statement do.
export const replacementDedupeText = (replacedId, statement) => `replaces ${replacedId}\n${statement}`;

const shown = (text) => (text ? truncate(collapse(text), SHOWN_QUOTE) : null);

// Lessons apply across projects, so the incident a lesson came from may sit in
// a project the viewer cannot browse (S2). Its key and its text are then not
// shown: the panel says "a work item you cannot see" instead. The lesson, its
// checks and its components stay, because they are about this work item's
// component. visible: Set of the work item IDs the viewer can see, or null
// when every source is visible (callers that already checked).
export const HIDDEN_ITEM = 'a work item you cannot see';

const canSee = (visible, issueId) => visible === null || (Boolean(issueId) && visible.has(String(issueId)));

// A lesson whose source the viewer cannot see, without that source's key,
// quote and root cause.
export const redactSource = (lesson, visible) => {
  if (!lesson?.source || canSee(visible, lesson.source.issueId)) return lesson;
  return { ...lesson, source: { field: lesson.source.field ?? null, issueKey: null, excerpt: null, hidden: true }, rationale: null };
};

// What the panel shows about where a lesson came from and what it replaced.
//   lesson:      { source: { issueId, issueKey, excerpt } | null }
//   sources:     further incidents, oldest first: [{ issueId, issueKey, excerpt, addedAt }]
//   predecessor: the lesson this one replaces: { id, title, statement, state, retiredAt } | null
//   successor:   the newest replacement of this lesson that is still proposed
//                or confirmed: { id, title, state } | null
// incidents counts the incident the lesson was learned from and every further
// one; each source carries its quote, cut for display. A source the viewer
// cannot see is counted, with neither key nor quote (`hidden` counts them).
export const provenanceView = ({ lesson, sources = [], predecessor = null, successor = null, visible = null }) => {
  const entry = (issueId, issueKey, excerpt, first, addedAt) => (canSee(visible, issueId)
    ? { issueKey: issueKey ?? null, quote: shown(excerpt), first, addedAt }
    : { issueKey: null, quote: null, first, addedAt, hidden: true });
  const list = [
    ...(lesson?.source?.issueKey ? [entry(lesson.source.issueId, lesson.source.issueKey, lesson.source.excerpt, true, null)] : []),
    ...sources.map((source) => entry(source.issueId, source.issueKey, source.excerpt, false, source.addedAt ?? null)),
  ];
  return {
    incidents: list.length,
    hidden: list.filter((source) => source.hidden).length,
    sources: list,
    // A replacement shows the lesson it replaces: still applying while the
    // replacement is only proposed, retired once it is confirmed. Kept for a
    // rejected replacement too: the link is a fact, and its card says it was
    // written to replace an earlier lesson (replacedLine decides the rest).
    previously: predecessor
      ? {
        id: predecessor.id,
        title: predecessor.title,
        statement: shown(predecessor.statement),
        state: predecessor.state,
        retiredAt: predecessor.retiredAt ?? null,
      }
      : null,
    replacement: replacementSeen(successor, lesson, visible)
      ? { id: successor.id, title: successor.title, state: successor.state }
      : null,
  };
};

// The line a lesson's card shows about the lesson it was written to replace,
// by the replacement's own state and the replaced lesson's:
//   REPLACES:   "Replaces … once confirmed": the replaced lesson still applies;
//   PREVIOUSLY: "Previously: …": the replaced lesson no longer applies;
//   null:       nothing replaced, or the replacement was rejected. A rejected
//               replacement replaced nothing, and its card read "Replaces …
//               once confirmed" of a proposal no one will confirm (seen on the
//               development site on 2026-12-02).
// state may be missing (the panel's checks list confirmed lessons only).
export const REPLACED_LINE = Object.freeze({ REPLACES: 'REPLACES', PREVIOUSLY: 'PREVIOUSLY' });
export const replacedLine = (state, previously) => {
  if (!previously || state === 'REJECTED') return null;
  return previously.state === 'CONFIRMED' ? REPLACED_LINE.REPLACES : REPLACED_LINE.PREVIOUSLY;
};

// A replacement still proposed is unconfirmed text of the work item it was
// proposed on, which is the source of the lesson it replaces (the resolver
// gives it that source: resolvers/index.js replaceLesson), unless the store
// names its own (`sourceId`). A viewer who cannot see that work item is not
// told its wording, as pendingByComponent only counts such a proposal; the
// panel then shows no replacement line rather than an empty one. A confirmed
// replacement is a lesson like any other, and its title is shown.
const replacementSeen = (successor, lesson, visible) => {
  if (!successor) return false;
  if (successor.state !== 'PROPOSED') return true;
  const sourceId = successor.sourceId ?? lesson?.source?.issueId ?? null;
  return !sourceId || canSee(visible, sourceId);
};

// How many proposals to name per component; the rest are counted.
export const SHOWN_PROPOSALS = 5;

// Proposals waiting for a person, grouped by component in the order of the
// work item's components (decision J, item 4). rows: [{ id, title, sourceKey,
// component }] as the store returns them. A hint for people only: proposals
// are not checks, and the gate, its reason code and the AI answers never see
// them.
// A proposal from a work item the viewer cannot see is only counted
// (`hidden`): its title is unconfirmed text of that work item.
export const pendingByComponent = (rows, components, visible = null) =>
  (components ?? [])
    .map((component) => {
      const lessons = (rows ?? []).filter((row) => row.component === component);
      const seen = lessons.filter((row) => !row.sourceId || canSee(visible, row.sourceId));
      return {
        component,
        count: lessons.length,
        lessons: seen.slice(0, SHOWN_PROPOSALS).map(({ id, title, sourceKey }) => ({ id, title, sourceKey })),
        hidden: lessons.length - seen.length,
      };
    })
    .filter((group) => group.count > 0);
