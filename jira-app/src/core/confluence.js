// Lessons proposed from a Confluence page (decision R, 2026-11-08; spike 09,
// docs/spikes/09-confluence.md). A person
// selects a sentence in a postmortem page, chooses "Propose as Lessonlock
// lesson" in the context menu, picks the incident in Jira, and the lesson is
// stored as PROPOSED on that incident with the selection as its quote and
// the page as its source. Lessonlock reads nothing of the page but the
// selection the module's context carries (no Confluence scope), no AI is
// involved, and a person confirms the lesson in the panel as before.
// Pure: no Forge imports.
import { clip } from './extract.js';
import { InputError, LIMITS, parseStatement, visibleLength } from './input.js';
import { MIN_QUOTE } from './provenance.js';

// One rule for what counts as a quote (owner, 2026-11-21): a selection is
// held to the minimum of a quote pasted to link an incident, since a shorter
// one ("the", "lock") is evidence of nothing, wherever it was taken from.
export const MIN_PAGE_QUOTE = MIN_QUOTE;
export const MAX_PAGE_QUOTE = LIMITS.statement;
export const PAGE_TYPES = Object.freeze(['page', 'blogpost']);

const CONTENT_ID = /^[0-9]{1,20}$/;
const SPACE_KEY = /^[A-Za-z0-9_-]{1,64}$/;

// The page a selection was made on, as stored with the lesson (v023):
// { contentId, spaceKey, contentType }, or null when the context has none.
// A personal space's key is "~" and the owner's account ID or name, which is
// personal data: it is not kept (spaceKey null, personal true).
export const pageOf = (extension) => {
  const contentId = String(extension?.content?.id ?? '');
  const contentType = extension?.content?.type;
  if (!CONTENT_ID.test(contentId) || !PAGE_TYPES.includes(contentType)) return null;
  const key = typeof extension?.space?.key === 'string' ? extension.space.key : '';
  const personal = key.startsWith('~');
  return { contentId, spaceKey: !personal && SPACE_KEY.test(key) ? key : null, contentType, ...(personal ? { personal: true } : {}) };
};

// The column holds the page as JSON; anything else reads as no page.
export const pageJson = (page) => JSON.stringify({
  contentId: page.contentId,
  spaceKey: page.spaceKey ?? null,
  contentType: page.contentType,
  ...(page.personal ? { personal: true } : {}),
});

export const parsePage = (text) => {
  try {
    const value = typeof text === 'string' && text ? JSON.parse(text) : null;
    if (!value || typeof value !== 'object') return null;
    return pageOf({ content: { id: value.contentId, type: value.contentType }, space: { key: value.personal ? '~' : value.spaceKey ?? '' } });
  } catch {
    return null;
  }
};

// The page's address, built from the site the viewer is on (the context's
// siteUrl), so it follows a renamed site; null when the site is not an https
// address. Works for pages and blog posts alike.
export const pageUrl = (siteUrl, page) => {
  if (!page) return null;
  try {
    const site = new URL(String(siteUrl ?? ''));
    if (site.protocol !== 'https:') return null;
    return `${site.origin}/wiki/pages/viewpage.action?pageId=${encodeURIComponent(page.contentId)}`;
  } catch {
    return null;
  }
};

// How the panel, the export and the audit log name the page: "a Confluence
// page in space ENG", "a Confluence blog post in a personal space".
export const pageWords = (page) => {
  if (!page) return 'a Confluence page';
  const what = page.contentType === 'blogpost' ? 'a Confluence blog post' : 'a Confluence page';
  if (page.personal) return `${what} in a personal space`;
  return page.spaceKey ? `${what} in space ${page.spaceKey}` : what;
};

// The page as the panel shows it: its name and its address on the viewer's
// site; null when there is none.
export const pageView = (page, siteUrl) => (page ? { words: pageWords(page), url: pageUrl(siteUrl, page) } : null);

const refused = (code, message) => ({ ok: false, code, message });

// The selection as the lesson's quote: verbatim, ends trimmed, within limits.
// Zero-width characters are kept in the quote but do not count towards the
// minimum: trim() leaves them, so a selection of nothing visible would pass.
export const quoteOf = (selectedText) => {
  const quote = typeof selectedText === 'string' ? selectedText.trim() : '';
  if (visibleLength(quote) < MIN_PAGE_QUOTE || visibleLength(quote.replace(/\s/g, '')) === 0) {
    return refused('INVALID_INPUT', `Select a sentence on the page first, at least ${MIN_PAGE_QUOTE} characters: the selection becomes the lesson's quote.`);
  }
  if (quote.length > MAX_PAGE_QUOTE) {
    return refused('INVALID_INPUT', `Select at most ${MAX_PAGE_QUOTE} characters: one or two sentences the lesson comes from.`);
  }
  return { ok: true, quote };
};

// The title of a long wording: cut between characters (clip), and without
// the white space a cut at a word boundary leaves before the ellipsis.
const titleOf = (statement) => {
  const cut = clip(statement, 120);
  return cut === statement ? cut : `${cut.slice(0, -1).trimEnd()}…`;
};

// Whether a proposal from a page may be made, and what it is. extension: the
// module's context (the selection and the page come from there, never from
// the browser); payload: the statement and components the person chose;
// item: the incident as the user reads it (null when they cannot see it);
// canEdit: the user's EDIT_ISSUES on it. Returns { ok: true, page, quote,
// statement, title, components } or { ok: false, code, message }. The secret
// scan runs after this, on the statement and the quote.
export const pageProposal = ({ extension, payload, item, canEdit }) => {
  const page = pageOf(extension);
  if (!page) return refused('INVALID_INPUT', 'Select text on a Confluence page or blog post to propose a lesson from it.');
  const selection = quoteOf(extension?.selectedText);
  if (!selection.ok) return selection;
  if (!item) return refused('NOT_VISIBLE', 'This incident was not found in Jira or is not visible to you.');
  if (!canEdit) return refused('NOT_ALLOWED', `You need permission to edit ${item.key} in Jira to propose a lesson on it.`);
  let statement;
  try {
    statement = parseStatement(payload?.statement);
  } catch (error) {
    if (error instanceof InputError) return refused(error.code, error.message);
    throw error;
  }
  const wanted = Array.isArray(payload?.components) ? payload.components.filter((name) => typeof name === 'string') : item.components;
  const unknown = wanted.filter((name) => !item.components.includes(name));
  if (unknown.length) return refused('INVALID_INPUT', `${item.key} has no component ${unknown.map((name) => `"${name}"`).join(', ')}.`);
  return {
    ok: true,
    page,
    quote: selection.quote,
    statement,
    title: titleOf(statement),
    components: [...new Set(wanted)],
  };
};

// What the dialog says next to the button: the quote leaves the page's own
// restrictions behind, and so does the lesson's wording, which starts as the
// selection. The quote is shown only to people who can see the incident
// (core/provenance.js); a confirmed lesson's title is a check on every work
// item with one of its components, whoever views it.
export const quoteVisibility = (issueKey) =>
  `The quote will be visible to everyone who can see ${issueKey} in Jira and in its Lessonlock panel, whatever the page's own restrictions. ` +
  "The lesson's wording starts as the selected text: once the lesson is confirmed, it is visible to everyone who can see a work item with one of its components. Reword it if the page is restricted.";

// The same statement proposed from the same page on the same incident is one
// proposal (the store's dedupe key adds the incident).
export const pageDedupeText = (page, statement) => `confluence:${page.contentId}:${statement}`;
