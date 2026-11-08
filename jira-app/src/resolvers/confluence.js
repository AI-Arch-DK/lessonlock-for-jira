import Resolver from '@forge/resolver';
import { pageDedupeText, pageProposal, pageWords, quoteVisibility } from '../core/confluence.js';
import { suggestChecks } from '../core/extract.js';
import { isIncident, readIncidentMarkers } from '../core/incident.js';
import { readItem, userCanEdit } from '../jira';
import { ensureSchema } from '../lifecycle';
import { logEvent } from '../log';
import { audit } from '../store/audit';
import { createProposal } from '../store/lessons';
import { incidentMarkersStored } from '../store/settings';
import { defineOn, UserError } from './common';
import { personalDetail, personalWords, refuseSecrets } from './lessoninput';

// Resolvers behind the Confluence context menu "Propose as Lessonlock lesson"
// (decision R, core/confluence.js). Confluence is an optional app of this Jira
// app: the module runs in the same installation, with the same database, and
// calls Jira as the person. The selection and the page come from the
// server-side context of the module, never from the browser; the page itself
// is not read (no Confluence scope). The incident is read as the person, and
// proposing needs their permission to edit it, as in the panel.

const resolver = new Resolver();
const define = defineOn(resolver);

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9}$/;

const keyOf = (value) => {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!ISSUE_KEY.test(key)) throw new UserError('INVALID_INPUT', 'Type the key of the incident in Jira, for example OPS-12.');
  return key;
};

// The work item's address in Jira, for the link after proposing.
const issueUrl = (siteUrl, key) => {
  try {
    const site = new URL(String(siteUrl ?? ''));
    return site.protocol === 'https:' ? `${site.origin}/browse/${encodeURIComponent(key)}` : null;
  } catch {
    return null;
  }
};

// The incident the person typed, as they can see it: its summary and
// components, and whether they may propose a lesson on it.
define('getIncident', async ({ payload }) => {
  const key = keyOf(payload.issueKey);
  const item = await readItem(key, { as: 'user' });
  if (!item) throw new UserError('NOT_VISIBLE', 'This incident was not found in Jira or is not visible to you.');
  const [canEdit, stored] = await Promise.all([userCanEdit(item.id), incidentMarkersStored()]);
  return {
    incident: {
      key: item.key,
      summary: item.summary,
      components: item.components,
      // By the admin's setting of what counts as an incident (TD-LL-012).
      looksLikeIncident: isIncident(item, readIncidentMarkers(stored).markers),
      canEdit,
    },
    visibility: quoteVisibility(item.key),
  };
});

// Stores the selection as a PROPOSED lesson of the incident: the person's
// wording, the selection as its quote, the page as its source. Nothing is
// confirmed; a person confirms it in the Lessonlock panel on the incident.
define('proposeFromPage', async ({ payload, context, accountId }) => {
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const extension = context?.extension ?? {};
  const key = keyOf(payload.issueKey);
  const item = await readItem(key, { as: 'user' });
  const canEdit = item ? await userCanEdit(item.id) : false;
  const decided = pageProposal({ extension, payload, item, canEdit });
  if (!decided.ok) throw new UserError(decided.code, decided.message);
  const personal = await refuseSecrets({ fields: { statement: decided.statement, quote: decided.quote }, path: 'confluence', issueId: item.id, accountId });
  const outcome = await createProposal({
    proposal: { title: decided.title, statement: decided.statement, excerpt: decided.quote, checks: suggestChecks(decided.statement) },
    source: { issueId: item.id, issueKey: item.key, projectId: item.projectId, field: 'confluence' },
    extractor: 'confluence',
    components: decided.components,
    accountId,
    // The quote is what the person selected on the postmortem page.
    grounded: 'found',
    dedupeOn: pageDedupeText(decided.page, decided.statement),
    page: decided.page,
  });
  if (!outcome.created) throw new UserError('DUPLICATE', `This lesson was already proposed on ${item.key} from this page.`);
  await audit({
    actor: accountId,
    action: 'LESSON_PROPOSED',
    issueId: item.id,
    lessonId: outcome.id,
    detail: {
      extractor: 'confluence',
      page: { contentId: decided.page.contentId, spaceKey: decided.page.spaceKey, contentType: decided.page.contentType, ...(decided.page.personal ? { personal: true } : {}) },
      quoteLength: decided.quote.length,
      ...personalDetail(personal),
    },
  });
  logEvent('lesson-from-page', { components: decided.components.length, quoteLength: decided.quote.length, personal: personal.length > 0 });
  return {
    key: item.key,
    id: outcome.id,
    page: pageWords(decided.page),
    url: issueUrl(context?.siteUrl, item.key),
    personal: personalWords(personal),
  };
});

export const confluenceHandler = resolver.getDefinitions();
