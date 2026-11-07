import Resolver from '@forge/resolver';
import { dryRunLine, MAX_DRY_RUN_PULL_REQUESTS, summarizeDryRun } from './core/dryrun.js';
import { normalizeCode, normalizeUrl } from './core/protocol.js';
import { wordsFor } from './core/verdict.js';
import { listOpenPullRequests, listRepositories, mergePullRequest, userRepositoryAccess } from './bitbucket';
import { evaluatePullRequest } from './evaluate';
import { askJira, PROBE_KEY } from './jira';
import { logError, logEvent } from './log';
import { clearPairing, getPairing, getPairingCode, MERGE_STRATEGIES, rememberRepositoryWorkspace, setLastTest, setOptions, setPairing, workspaceOfRepository } from './settings';

// Resolvers behind the three UI modules. Bitbucket shows the workspace
// settings page to workspace admins; the pull request card and the merge
// action to anyone who sees the pull request, so the merge action checks the
// user's repository permission itself before it merges.
const resolver = new Resolver();

class UserError extends Error {
  constructor(message, code = 'REFUSED') {
    super(message);
    this.code = code;
  }
}

const define = (name, work) => {
  resolver.define(name, async ({ payload, context }) => {
    const started = Date.now();
    try {
      const result = await work({ payload: payload ?? {}, context });
      logEvent('resolver-done', { resolver: name, ms: Date.now() - started });
      return { ok: true, ...result };
    } catch (error) {
      if (error instanceof UserError) {
        logEvent('resolver-refused', { resolver: name, code: error.code });
        return { ok: false, code: error.code, message: error.message };
      }
      logError('resolver-error', error, { resolver: name });
      return { ok: false, code: 'INTERNAL', message: 'Lessonlock could not complete this. Try again in a minute.' };
    }
  });
};

// --- Workspace settings -------------------------------------------------

define('getSettings', async () => ({ pairing: await getPairing(), strategies: MERGE_STRATEGIES }));

define('savePairing', async ({ payload }) => {
  const url = normalizeUrl(payload.url);
  if (!url) throw new UserError('The address must be the one shown on the Lessonlock admin page in Jira (https://….webtrigger.atlassian.app/public/…).', 'INVALID_URL');
  const code = normalizeCode(payload.code);
  if (!code) throw new UserError('The pairing code must be the one generated on the Lessonlock admin page in Jira.', 'INVALID_CODE');
  await setPairing({ url, code });
  logEvent('pairing-saved');
  return { pairing: await getPairing() };
});

define('clearPairing', async () => {
  await clearPairing();
  logEvent('pairing-cleared');
  return { pairing: await getPairing() };
});

define('setOptions', async ({ payload }) => {
  const options = {};
  if (payload.noKeys !== undefined) {
    if (!['pass', 'fail'].includes(payload.noKeys)) throw new UserError('Unknown option.', 'INVALID_OPTION');
    options.noKeys = payload.noKeys;
  }
  if (payload.mergeStrategy !== undefined) {
    if (!MERGE_STRATEGIES.includes(payload.mergeStrategy)) throw new UserError('Unknown merge strategy.', 'INVALID_OPTION');
    options.mergeStrategy = payload.mergeStrategy;
  }
  await setOptions(options);
  return { pairing: await getPairing() };
});

// Asks Jira about a work item that cannot exist. 404 proves the signature was
// accepted; the Jira admin page then shows this workspace as connected.
define('testConnection', async ({ payload }) => {
  const [pairing, secret] = await Promise.all([getPairing(), getPairingCode()]);
  if (!pairing.url || !secret) throw new UserError('Paste the address and the pairing code first.', 'NOT_PAIRED');
  const workspace = typeof payload.workspace === 'string' ? payload.workspace.slice(0, 64) : null;
  const answer = await askJira({ url: pairing.url, secret, issueKey: PROBE_KEY, origin: { workspace } });
  const connected = answer.code === 'NOT_FOUND';
  const lastTest = {
    at: new Date().toISOString(),
    connected,
    code: answer.code,
    words: connected ? 'connected: Jira accepted the pairing code' : wordsFor(answer.code),
  };
  await setLastTest(lastTest);
  logEvent('test-connection', { connected, code: answer.code });
  return { lastTest, pairing: await getPairing() };
});

// --- Dry run on the settings page -----------------------------------------

// The workspace of the settings page: its UUID is in the context; the page
// address (passed by the UI) gives the slug for the audit log in Jira.
const WORKSPACE_URL = /^https:\/\/bitbucket\.org\/([^/]+)\//;
const workspaceOf = (context, payload) => {
  const extension = context?.extension ?? {};
  const slug = String(payload?.location ?? '').match(WORKSPACE_URL)?.[1] ?? null;
  const uuid = extension.workspace?.uuid ?? null;
  logEvent('workspace-of', { contextKeys: Object.keys(extension), slug: Boolean(slug), uuid: Boolean(uuid) });
  const workspace = slug ?? uuid;
  if (!workspace) throw new UserError('Lessonlock could not tell which workspace this is. Reload the page.', 'NO_CONTEXT');
  return workspace;
};

const SLUG = /^[A-Za-z0-9_.-]{1,100}$/;

define('listRepositories', async ({ payload, context }) => {
  const workspace = workspaceOf(context, payload);
  return listRepositories(workspace);
});

// What the merge check would report for the open pull requests of one
// repository. Nothing is written in Bitbucket; the questions to Jira are in
// its audit log like any other companion request.
define('dryRun', async ({ payload, context }) => {
  const workspace = workspaceOf(context, payload);
  const repository = typeof payload.repository === 'string' && SLUG.test(payload.repository) ? payload.repository : null;
  if (!repository) throw new UserError('Choose a repository first.', 'NO_REPOSITORY');
  const listed = await listOpenPullRequests({ workspace, repository, limit: MAX_DRY_RUN_PULL_REQUESTS });
  if (!listed) throw new UserError('Lessonlock could not list the pull requests of this repository.', 'NO_PULL_REQUESTS');
  const rows = [];
  for (const pr of listed.pullRequests) {
    const outcome = await evaluatePullRequest({ workspace, repository, id: pr.id, as: 'user' });
    rows.push({
      id: pr.id,
      title: pr.title,
      link: pr.link,
      keys: outcome.keys,
      more: outcome.more ?? false,
      items: outcome.results.map((result) => ({ key: result.key, code: result.code, pass: result.pass, words: wordsFor(result.code) })),
      verdict: outcome.verdict,
    });
  }
  const counts = summarizeDryRun(rows);
  logEvent('dry-run', { repository, pullRequests: rows.length, ...counts });
  return { repository, rows, counts, more: listed.more, line: dryRunLine({ rows, counts, more: listed.more }) };
});

// --- Pull request card and merge action ---------------------------------

// Where the pull request lives. The resolver context carries only the
// repository UUID and the pull request number (seen live 2026-11-06); the
// frontend's product context also has the page address, which the UI passes
// along (https://bitbucket.org/<workspace>/<repo>/pull-requests/<id>). The
// merge check remembers the workspace of each repository as a fallback.
const PR_URL = /^https:\/\/bitbucket\.org\/([^/]+)\/([^/]+)\/pull-requests\/(\d+)/;

const locate = async (context, payload) => {
  const extension = context?.extension ?? {};
  const repoUuid = extension.repository?.uuid ?? null;
  const id = Number(extension.pullRequest?.id);
  const fromUrl = String(payload?.location ?? '').match(PR_URL);
  logEvent('locate', { contextKeys: Object.keys(extension), payloadKeys: Object.keys(payload ?? {}), fromUrl: Boolean(fromUrl), pullRequest: id });
  if (!repoUuid || !Number.isInteger(id)) throw new UserError('Lessonlock could not tell which pull request this is. Reload the page.', 'NO_CONTEXT');
  if (fromUrl && Number(fromUrl[3]) === id) {
    await rememberRepositoryWorkspace(repoUuid, fromUrl[1]).catch((error) => logError('remember-workspace', error));
    return { workspace: fromUrl[1], repository: fromUrl[2], id, repoUuid };
  }
  const workspace = await workspaceOfRepository(repoUuid);
  if (!workspace) throw new UserError('Lessonlock could not find the workspace of this repository. Reload the page.', 'NO_WORKSPACE');
  return { workspace, repository: repoUuid, id, repoUuid };
};

const statusOf = async (context, payload) => {
  const where = await locate(context, payload);
  const outcome = await evaluatePullRequest({ ...where, as: 'user' });
  return {
    where,
    paired: outcome.paired,
    verdict: outcome.verdict,
    more: outcome.more ?? false,
    items: outcome.results.map((result) => ({ key: result.key, code: result.code, pass: result.pass, words: wordsFor(result.code) })),
    pullRequest: outcome.pr ? { id: outcome.pr.id, title: outcome.pr.title, destination: outcome.pr.destinationBranch, state: outcome.pr.state } : null,
  };
};

define('getStatus', async ({ payload, context }) => statusOf(context, payload));

// Re-evaluates and merges as the app when every work item is cleared. Only a
// user with write or admin permission on the repository may trigger it.
define('mergeWithLessonlock', async ({ payload, context }) => {
  const status = await statusOf(context, payload);
  const access = await userRepositoryAccess(status.where.workspace, status.where.repoUuid);
  if (!access || !['write', 'admin'].includes(access.permission)) {
    throw new UserError('You need write access to this repository to merge with Lessonlock.', 'NOT_ALLOWED');
  }
  if (!status.verdict.success) {
    throw new UserError(`Not merged. ${status.verdict.message}`, 'BLOCKED');
  }
  if (status.pullRequest?.state !== 'OPEN') throw new UserError('This pull request is not open.', 'NOT_OPEN');
  const pairing = await getPairing();
  const strategy = MERGE_STRATEGIES.includes(payload.strategy) ? payload.strategy : pairing.options.mergeStrategy;
  const result = await mergePullRequest({ ...status.where, strategy });
  logEvent('merge', { pullRequest: status.where.id, strategy, ok: result.ok, status: result.status });
  if (!result.ok) {
    throw new UserError(
      result.status === 403 || result.status === 401
        ? 'Bitbucket did not let Lessonlock merge: the app needs merge access to the destination branch (Repository settings → Branch restrictions).'
        : `Bitbucket did not merge the pull request${result.message ? `: ${result.message}` : ''}.`,
      'MERGE_FAILED',
    );
  }
  return { merged: true, pending: Boolean(result.pending), mergeCommit: result.mergeCommit ?? null, strategy, status };
});

export const handler = resolver.getDefinitions();
