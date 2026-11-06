import api, { route } from '@forge/api';
import { logEvent } from './log';

// Bitbucket Cloud REST as the app (merge checks carry no user) or as the
// user (UI modules). Workspace and repository may be slugs or UUIDs in braces.

const json = async (response, what) => {
  if (!response.ok) {
    const error = new Error(`Bitbucket ${what}: HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
};

const client = (as) => (as === 'user' ? api.asUser() : api.asApp());

// Title, description, source branch and where it goes.
export const readPullRequest = async ({ workspace, repository, id, as = 'app' }) => {
  const response = await client(as).requestBitbucket(route`/2.0/repositories/${workspace}/${repository}/pullrequests/${id}`);
  if (response.status === 404) return null;
  const pr = await json(response, 'pull request');
  return {
    id: pr.id,
    title: pr.title ?? '',
    description: pr.summary?.raw ?? pr.description ?? '',
    state: pr.state,
    sourceBranch: pr.source?.branch?.name ?? '',
    destinationBranch: pr.destination?.branch?.name ?? '',
    fullName: pr.destination?.repository?.full_name ?? pr.source?.repository?.full_name ?? null,
    link: pr.links?.html?.href ?? null,
  };
};

// First page of commit messages (Bitbucket pages at 10 by default; 50 here).
export const listCommitMessages = async ({ workspace, repository, id, as = 'app' }) => {
  const response = await client(as).requestBitbucket(route`/2.0/repositories/${workspace}/${repository}/pullrequests/${id}/commits?pagelen=50&fields=values.message`);
  if (!response.ok) return [];
  const page = await response.json();
  return (page.values ?? []).map((commit) => commit.message ?? '').filter(Boolean);
};

// Merges as the app. On a branch whose merge access lists only the app, this
// is the only way the pull request gets merged.
export const mergePullRequest = async ({ workspace, repository, id, strategy, message }) => {
  const response = await api.asApp().requestBitbucket(route`/2.0/repositories/${workspace}/${repository}/pullrequests/${id}/merge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ merge_strategy: strategy, ...(message ? { message } : {}) }),
  });
  if (response.status === 202) return { ok: true, pending: true, status: 202 };
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.json())?.error?.message ?? '';
    } catch {
      detail = '';
    }
    return { ok: false, status: response.status, message: detail };
  }
  const merged = await response.json();
  return { ok: true, status: response.status, state: merged.state, mergeCommit: merged.merge_commit?.hash ?? null };
};

// What the current user may do in a repository, and the repository's
// workspace and slugs: one call, as the user.
export const userRepositoryAccess = async (repoUuid) => {
  const response = await api.asUser().requestBitbucket(route`/2.0/user/permissions/repositories?q=repository.uuid="${repoUuid}"`);
  if (!response.ok) {
    logEvent('repository-access', { status: response.status, body: (await response.text()).slice(0, 200) });
    return null;
  }
  const page = await response.json();
  const entry = page.values?.[0];
  if (!entry) {
    logEvent('repository-access', { status: response.status, values: page.values?.length ?? 0 });
    return null;
  }
  return {
    permission: entry.permission,
    fullName: entry.repository?.full_name ?? null,
    workspaceUuid: entry.repository?.workspace?.uuid ?? null,
  };
};
