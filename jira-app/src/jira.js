import { asApp, asUser, route } from '@forge/api';
import { commentPayload } from './core/comment.js';
import { normalizeComponents } from './core/components.js';

// Reads Jira work items. Resolvers and the Rovo action read as the calling
// user, so Jira's own permissions decide what they may see. The workflow
// validator has no user to act as and reads as the app.

const BASE_FIELDS = ['summary', 'issuetype', 'project', 'components', 'labels', 'assignee', 'status'];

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
  // A 2xx that is not a work item (no ID, no key) is a failure like any other
  // unreadable answer: read as an item with no components it would pass the
  // gate as NO_LESSONS.
  if (typeof body?.id !== 'string' || typeof body?.key !== 'string') throw new Error('Jira answered with something that is not a work item');
  const values = body.fields ?? {};
  const issueType = values.issuetype?.name ?? '';
  const labels = Array.isArray(values.labels) ? values.labels : [];
  // Whether it is an incident is decided by the callers that need it, with
  // the admin's setting (core/incident.js); the gate does not need it.
  return {
    id: String(body.id),
    key: body.key,
    summary: values.summary ?? '',
    issueType,
    issueTypeId: values.issuetype?.id === undefined ? null : String(values.issuetype.id),
    // A sub-task type (decision S4: the admin may leave sub-tasks ungated).
    subtask: values.issuetype?.subtask === true,
    projectId: values.project?.id ?? null,
    projectKey: values.project?.key ?? null,
    components: normalizeComponents(values.components),
    labels,
    assignee: values.assignee?.accountId ?? null,
    // new, indeterminate or done; the expiry notice skips done work items.
    statusCategory: values.status?.statusCategory?.key ?? null,
    // Raw field values, for field rules and the description.
    fields: values,
  };
};

// Whether the app itself can see the work item (decision S1): the gate reads
// as the app, so a permission scheme or a security level that leaves the app
// out blocks every gated transition. true, false (Jira answered 401, 403 or
// 404 to the app), or null when Jira could not be asked.
export const appCanRead = async (issueId) => {
  try {
    const response = await asApp().requestJira(route`/rest/api/3/issue/${issueId}?fields=none`, { headers: { Accept: 'application/json' } });
    if ([401, 403, 404].includes(response.status)) return false;
    return response.ok ? true : null;
  } catch {
    return null;
  }
};

// Whether a project with this key exists, read as the app, for the Bitbucket
// companion's channel (core/companion.js unreadableAnswer): true (Jira
// answered 200), false (404: no such project), or null when Jira answered
// anything else or could not be asked. Only false lets a key pass as "not a
// work item", so a 403 or a network failure reads as an existing project.
export const appProjectExists = async (projectKey) => {
  try {
    const response = await asApp().requestJira(route`/rest/api/3/project/${projectKey}`, { headers: { Accept: 'application/json' } });
    if (response.status === 404) return false;
    return response.ok ? true : null;
  } catch {
    return null;
  }
};

// The account IDs of the people in the project role Administrators, read as
// the app (decision S1: they are mentioned in the request for access). Group
// members are not expanded (that would need `read:jira-user`). An empty list
// when the app may not read the role or the project has no such role.
export const projectAdminIds = async (projectId) => {
  try {
    const roles = await asApp().requestJira(route`/rest/api/3/project/${projectId}/role`, { headers: { Accept: 'application/json' } });
    if (!roles.ok) return [];
    const url = (await roles.json())?.Administrators;
    const roleId = typeof url === 'string' ? url.match(/\/role\/(\d+)$/)?.[1] : null;
    if (!roleId) return [];
    const role = await asApp().requestJira(route`/rest/api/3/project/${projectId}/role/${roleId}`, { headers: { Accept: 'application/json' } });
    if (!role.ok) return [];
    const actors = (await role.json())?.actors ?? [];
    return [...new Set(actors.map((actor) => actor?.actorUser?.accountId).filter((id) => typeof id === 'string' && id))];
  } catch {
    return [];
  }
};

// The newest comments of a work item, read as the calling user (P5: the Rovo
// agent drafts lessons from them), and how many there are in all. Jira
// returns their bodies in ADF. Any failure throws; the caller still has the
// description.
const MAX_COMMENTS = 50;

export const readComments = async (issueId) => {
  const query = new URLSearchParams({ orderBy: '-created', maxResults: String(MAX_COMMENTS) });
  const response = await asUser().requestJira(route`/rest/api/3/issue/${issueId}/comment?${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when reading comments`);
  const body = await response.json();
  const comments = Array.isArray(body?.comments) ? body.comments : [];
  return { comments, total: Number.isInteger(body?.total) ? body.total : comments.length };
};

// The fields of the site, for the panel's field picker (core/fieldrule.js
// decides which ones a rule may name). Read as the calling user.
export const listFields = async () => {
  const response = await asUser().requestJira(route`/rest/api/3/field`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when listing fields`);
  const body = await response.json();
  return Array.isArray(body) ? body : [];
};

// The site's link types ({ id, name, inward, outward }) and work item types,
// for the panel's link picker (core/linkrule.js decides what it offers). Read
// as the calling user; an empty list when Jira has linking turned off.
export const listLinkTypes = async () => {
  const response = await asUser().requestJira(route`/rest/api/3/issueLinkType`, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Jira answered ${response.status} when listing link types`);
  const body = await response.json();
  return Array.isArray(body?.issueLinkTypes) ? body.issueLinkTypes : [];
};

export const listIssueTypes = async () => {
  const response = await asUser().requestJira(route`/rest/api/3/issuetype`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when listing work item types`);
  const body = await response.json();
  return Array.isArray(body) ? body : [];
};

// The site's statuses by ID, for the admin page's "where the gate has been
// seen" (the gate records status IDs). Read as the calling admin; an empty
// map when Jira does not answer, and the page shows the IDs.
export const statusNames = async () => {
  try {
    const response = await asUser().requestJira(route`/rest/api/3/status`, { headers: { Accept: 'application/json' } });
    if (!response.ok) return {};
    const body = await response.json();
    return Object.fromEntries((Array.isArray(body) ? body : []).filter((status) => status?.id && status?.name).map((status) => [String(status.id), String(status.name)]));
  } catch {
    return {};
  }
};

// The IDs of the fields a work item has, from its edit metadata, read as the
// app: a field rule then tells a field that is empty from one the work item
// does not have (core/fieldrule.js fieldState). null when Jira does not
// answer; the rule then goes by the work item's own fields.
export const availableFieldIds = async (issueId) => {
  try {
    const response = await asApp().requestJira(route`/rest/api/3/issue/${issueId}/editmeta`, { headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const body = await response.json();
    return new Set(Object.keys(body?.fields ?? {}));
  } catch {
    return null;
  }
};

// Whether the calling user may edit the work item. Writes (attest, approve,
// propose or decide lessons) require it; seeing the item is not enough. Every
// reader below grants on the boolean true alone: anything else Jira or a
// proxy might answer is a no.
export const userCanEdit = async (issueId) => {
  const query = new URLSearchParams({ issueId: String(issueId), permissions: 'EDIT_ISSUES' });
  const response = await asUser().requestJira(route`/rest/api/3/mypermissions?${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return false;
  const body = await response.json();
  return body?.permissions?.EDIT_ISSUES?.havePermission === true;
};

// Whether the calling user administers the work item's project (Administer
// Projects): who may override a block (core/override.js).
export const userIsProjectAdmin = async (issueId) => {
  const query = new URLSearchParams({ issueId: String(issueId), permissions: 'ADMINISTER_PROJECTS' });
  const response = await asUser().requestJira(route`/rest/api/3/mypermissions?${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return false;
  const body = await response.json();
  return body?.permissions?.ADMINISTER_PROJECTS?.havePermission === true;
};

// Whether the calling user holds one Jira permission on the work item: who
// may approve and send back when an admin chose a permission (core/approver.js).
// The key comes from the admin's list, never from the browser.
export const userHasPermission = async (issueId, permission) => {
  const query = new URLSearchParams({ issueId: String(issueId), permissions: permission });
  const response = await asUser().requestJira(route`/rest/api/3/mypermissions?${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return false;
  const body = await response.json();
  return body?.permissions?.[permission]?.havePermission === true;
};

// The ID of the comment Jira created. An answer without one is no proof that
// the comment exists, so it fails instead of recording the ID "undefined".
const commentIdOf = (comment) => {
  const id = comment?.id;
  if ((typeof id !== 'string' || !id) && !Number.isFinite(id)) throw new Error('Jira answered without the ID of the comment');
  return String(id);
};

// Adds a comment as the calling user: a reviewer's reason for sending a work
// item back is their own words (core/review.js). Any failure throws; the
// caller keeps the send-back and says the comment could not be posted.
export const addUserComment = async (issueId, body) => {
  const response = await asUser().requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(commentPayload(body)),
  });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when adding a comment`);
  return commentIdOf(await response.json());
};

// Adds a comment as the app (the expiry notice has no user to act as).
// Returns the comment ID; any failure throws, and the job retries.
export const addAppComment = async (issueId, body) => {
  const response = await asApp().requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(commentPayload(body)),
  });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when adding a comment`);
  return commentIdOf(await response.json());
};

// --- Admin page. Everything below reads or writes as the calling admin. ---

const getJson = async (path, what) => {
  const response = await asUser().requestJira(path, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when reading ${what}`);
  return response.json();
};

const postJson = async (path, body) =>
  asUser().requestJira(path, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

// Whether the calling user is a Jira administrator. The admin page is shown
// only to them, and every admin resolver checks again on the server.
export const userIsJiraAdmin = async () => {
  const query = new URLSearchParams({ permissions: 'ADMINISTER' });
  const response = await asUser().requestJira(route`/rest/api/3/mypermissions?${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return false;
  const body = await response.json();
  return body?.permissions?.ADMINISTER?.havePermission === true;
};

const MAX_PROJECTS = 100;

// Projects for the privacy table and the sample data picker, by name.
export const listProjects = async () => {
  const query = new URLSearchParams({ maxResults: String(MAX_PROJECTS), orderBy: 'name' });
  const body = await getJson(route`/rest/api/3/project/search?${query}`, 'projects');
  return {
    projects: (body.values ?? []).map((project) => ({
      id: String(project.id),
      key: project.key,
      name: project.name,
      companyManaged: project.style === 'classic' || project.simplified === false,
    })),
    more: Boolean(body.isLast === false),
  };
};

// One project, or null when it does not exist or the admin cannot see it.
export const getProject = async (projectId) => {
  const response = await asUser().requestJira(route`/rest/api/3/project/${projectId}`, { headers: { Accept: 'application/json' } });
  if ([403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error(`Jira answered ${response.status} when reading a project`);
  const project = await response.json();
  return { id: String(project.id), key: project.key, name: project.name };
};

export const projectComponents = async (projectId) => {
  const body = await getJson(route`/rest/api/3/project/${projectId}/components`, 'components');
  return (Array.isArray(body) ? body : []).map((component) => ({ id: String(component.id), name: component.name }));
};

export const creatableIssueTypes = async (projectId) => {
  const query = new URLSearchParams({ maxResults: '100' });
  const body = await getJson(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes?${query}`, 'work item types');
  return (body.issueTypes ?? body.values ?? []).map((type) => ({ id: String(type.id), name: type.name, subtask: Boolean(type.subtask) }));
};

// Work items matching a JQL query (at most 20): key, summary, type and labels.
export const searchKeys = async (jql) => {
  const response = await postJson(route`/rest/api/3/search/jql`, { jql, fields: ['summary', 'issuetype', 'labels'], maxResults: 20 });
  if (!response.ok) throw new Error(`Jira answered ${response.status} when searching work items`);
  const body = await response.json();
  return (body.issues ?? []).map((issue) => ({
    id: String(issue.id),
    key: issue.key,
    summary: issue.fields?.summary ?? '',
    issueType: issue.fields?.issuetype?.name ?? '',
    labels: Array.isArray(issue.fields?.labels) ? issue.fields.labels : [],
  }));
};

// The names of the work item types the admin can see, for the incident
// setting (sub-task types left out), without repeats, by name.
export const issueTypeNames = async () => {
  const body = await getJson(route`/rest/api/3/issuetype`, 'work item types');
  const names = new Set((Array.isArray(body) ? body : []).filter((type) => !type.subtask && typeof type.name === 'string').map((type) => type.name));
  return [...names].sort((left, right) => left.localeCompare(right)).slice(0, 200);
};

// Creates a work item as the calling user. Returns { ok, id, key } or
// { ok: false, message } with Jira's own explanation (a required field, a
// field missing from the create screen).
export const createIssue = async (fields) => {
  const response = await postJson(route`/rest/api/3/issue`, { fields });
  const body = await response.json().catch(() => ({}));
  if (response.ok) return { ok: true, id: String(body.id), key: body.key };
  const reasons = [...(body.errorMessages ?? []), ...Object.entries(body.errors ?? {}).map(([field, message]) => `${field}: ${message}`)];
  return { ok: false, status: response.status, message: reasons.join(' ') || `Jira answered ${response.status}.` };
};

// The IDs among these that the calling user can see (S2): the bulk fetch, as
// the user, returns only those. Any failure counts as not visible, so the
// panel hides a source rather than showing it by mistake.
export const visibleIssueIds = async (issueIds) => {
  const unique = [...new Set(issueIds.filter(Boolean).map(String))];
  if (!unique.length) return new Set();
  try {
    return new Set(Object.keys(await keysOf(unique)));
  } catch {
    return new Set();
  }
};

// Keys of work items by ID, for the audit log. Items the admin cannot see, or
// that were deleted, are left out.
export const keysOf = async (issueIds) => {
  const keys = {};
  // The bulk fetch takes at most 100 work items per request.
  for (let start = 0; start < issueIds.length; start += 100) {
    const response = await postJson(route`/rest/api/3/issue/bulkfetch`, { issueIdsOrKeys: issueIds.slice(start, start + 100), fields: ['summary'] });
    if (!response.ok) continue;
    const body = await response.json();
    for (const issue of body.issues ?? []) keys[String(issue.id)] = issue.key;
  }
  return keys;
};
