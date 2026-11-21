import api, { route } from '@forge/api';
import { sameUuid } from './core/access.js';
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

// A repository as the user sees it, or null when the user cannot see it in
// that workspace. Used to check where a pull request lives: asked for a
// repository UUID inside a workspace, Bitbucket answers only when that
// repository is in that workspace.
export const readRepository = async ({ workspace, repository, as = 'user' }) => {
  const response = await client(as).requestBitbucket(route`/2.0/repositories/${workspace}/${repository}?fields=uuid,full_name,workspace.uuid`);
  if (!response.ok) {
    logEvent('read-repository', { status: response.status });
    return null;
  }
  const repo = await response.json();
  return { uuid: repo.uuid ?? null, fullName: repo.full_name ?? null, workspaceUuid: repo.workspace?.uuid ?? null };
};

// The first page of commit messages (Bitbucket pages at 10 by default; 50
// here). `complete` is false when there are more commits or the page could
// not be read: a work item named in a commit Lessonlock did not read cannot be
// checked, so the verdict then fails closed (core/verdict.js).
export const COMMITS_READ = 50;

export const listCommitMessages = async ({ workspace, repository, id, as = 'app' }) => {
  const response = await client(as).requestBitbucket(route`/2.0/repositories/${workspace}/${repository}/pullrequests/${id}/commits?pagelen=${COMMITS_READ}&fields=values.message,next`);
  if (!response.ok) {
    logEvent('list-commits', { status: response.status });
    return { messages: [], complete: false };
  }
  const page = await response.json();
  return { messages: (page.values ?? []).map((commit) => commit.message ?? '').filter(Boolean), complete: !page.next };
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

// What the current user may do in a repository, as the user. The old
// /2.0/user/permissions/repositories endpoint is gone (404 "no API hosted",
// seen live 2026-11-06), and the per-workspace permissions endpoint needs the
// account scope; the repository listing with a role filter needs only the
// repository scope. contributor = write access, admin = administrator access.
// A listed repository counts only when its UUID is this one: the filter is a
// query Bitbucket applies, and a listing that ignored it would otherwise
// grant the merge for any repository the user may write to.
export const userRepositoryAccess = async (workspace, repoUuid) => {
  for (const role of ['contributor', 'admin']) {
    const response = await api.asUser().requestBitbucket(route`/2.0/repositories/${workspace}?role=${role}&q=uuid="${repoUuid}"&fields=values.uuid,values.full_name,values.workspace.uuid`);
    if (!response.ok) {
      logEvent('repository-access', { role, status: response.status, body: (await response.text()).slice(0, 200) });
      return null;
    }
    const page = await response.json();
    const entry = (page.values ?? []).find((value) => sameUuid(value?.uuid, repoUuid));
    if (entry) {
      return {
        permission: role === 'contributor' ? 'write' : 'admin',
        fullName: entry.full_name ?? null,
        workspaceUuid: entry.workspace?.uuid ?? null,
      };
    }
  }
  logEvent('repository-access', { status: 200, values: 0 });
  return null;
};

// Repositories of a workspace the user can see, for the dry run picker.
export const listRepositories = async (workspace) => {
  const response = await api.asUser().requestBitbucket(route`/2.0/repositories/${workspace}?role=member&pagelen=50&sort=-updated_on&fields=values.slug,values.name,values.full_name,values.uuid,next`);
  if (!response.ok) {
    logEvent('list-repositories', { status: response.status });
    return { repositories: [], more: false };
  }
  const page = await response.json();
  return {
    repositories: (page.values ?? []).map((repo) => ({ slug: repo.slug, name: repo.name, fullName: repo.full_name, uuid: repo.uuid })),
    more: Boolean(page.next),
  };
};

// Open pull requests of a repository, newest first, for the dry run.
export const listOpenPullRequests = async ({ workspace, repository, limit = 10 }) => {
  const response = await api.asUser().requestBitbucket(route`/2.0/repositories/${workspace}/${repository}/pullrequests?state=OPEN&pagelen=${limit}&sort=-updated_on&fields=values.id,values.title,values.links.html.href,next`);
  if (!response.ok) {
    logEvent('list-pull-requests', { status: response.status });
    return null;
  }
  const page = await response.json();
  return {
    pullRequests: (page.values ?? []).map((pr) => ({ id: pr.id, title: pr.title ?? '', link: pr.links?.html?.href ?? null })),
    more: Boolean(page.next),
  };
};

