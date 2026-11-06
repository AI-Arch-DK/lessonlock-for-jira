import { asApp, asUser, route } from '@forge/api';
import { normalizeComponents } from './core/components.js';

// Reads Jira work items. Resolvers and the Rovo action read as the calling
// user, so Jira's own permissions decide what they may see. The workflow
// validator has no user to act as and reads as the app.

const BASE_FIELDS = ['summary', 'issuetype', 'project', 'components', 'labels', 'assignee', 'status'];

// Phrases in the work item type or labels that mark an incident; the panel
// then leads with "Propose lessons".
const INCIDENT_WORDS = ['incident', 'postmortem', 'post-mortem', 'post-incident'];

const requester = (as) => (as === 'app' ? asApp() : asUser());

// Returns the work item, or null when it does not exist or the caller cannot
// see it. Any other failure throws, and callers fail closed.
export const readItem = async (idOrKey, { as = 'user', extraFields = [] } = {}) => {
  const fields = [...new Set([...BASE_FIELDS, ...extraFields])].join(',');
  const response = await requester(as).requestJira(
    route`/rest/api/3/issue/${idOrKey}?${new URLSearchParams({ fields })}`,
    { headers: { Accept: 'application/json' } },
  );
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error(`Jira answered ${response.status} when reading a work item`);
  const body = await response.json();
  const values = body.fields ?? {};
  const issueType = values.issuetype?.name ?? '';
  const labels = Array.isArray(values.labels) ? values.labels : [];
  const marker = [issueType, ...labels].join(' ').toLowerCase();
  return {
    id: String(body.id),
    key: body.key,
    summary: values.summary ?? '',
    issueType,
    projectId: values.project?.id ?? null,
    projectKey: values.project?.key ?? null,
    components: normalizeComponents(values.components),
    labels,
    assignee: values.assignee?.accountId ?? null,
    // new, indeterminate or done; the expiry notice skips done work items.
    statusCategory: values.status?.statusCategory?.key ?? null,
    looksLikeIncident: INCIDENT_WORDS.some((word) => marker.includes(word)),
    // Raw field values, for field rules and the description.
    fields: values,
  };
};

// Whether the calling user may edit the work item. Writes (attest, approve,
// propose or decide lessons) require it; seeing the item is not enough.
export const userCanEdit = async (issueId) => {
  const query = new URLSearchParams({ issueId: String(issueId), permissions: 'EDIT_ISSUES' });
  const response = await asUser().requestJira(route`/rest/api/3/mypermissions?${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return false;
  const body = await response.json();
  return Boolean(body?.permissions?.EDIT_ISSUES?.havePermission);
};

// Adds a comment as the app (the expiry notice has no user to act as).
// Returns the comment ID; any failure throws, and the job retries.
export const addAppComment = async (issueId, body) => {
  const response = await asApp().requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when adding a comment`);
  const comment = await response.json();
  return String(comment.id);
};
