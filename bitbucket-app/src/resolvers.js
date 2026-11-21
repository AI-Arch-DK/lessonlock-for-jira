import Resolver from '@forge/resolver';
import { fromSettingsPage, locatePullRequest, settingsWorkspace } from './core/access.js';
import { dryRunLine, MAX_DRY_RUN_PULL_REQUESTS, summarizeDryRun } from './core/dryrun.js';
import { normalizeUrl } from './core/protocol.js';
import { wordsFor } from './core/verdict.js';
import { listOpenPullRequests, listRepositories, mergePullRequest, readRepository, userRepositoryAccess } from './bitbucket';
import { evaluatePullRequest } from './evaluate';
import { askJira, PROBE_KEY, probeAccepted } from './jira';
import { logError, logEvent } from './log';
import { clearPairing, createKeyPair, getPairing, getSigningKey, MERGE_STRATEGIES, rememberRepositoryWorkspace, setLastTest, setOptions, setUrl, workspaceOfRepository } from './settings';

// Resolvers behind the three UI modules, in two functions:
//   settings-resolver — the workspace settings page only. Bitbucket shows that
//     page to workspace admins only, which is what makes its callers admins:
//     checking the admin role on the server would need the account scope, and
//     the scopes are frozen. So the pull request card and the merge action,
//     which anyone who sees a pull request can open, use another function and
//     cannot reach the pairing or the options, and each settings resolver also
//     checks that the call comes from the settings module (core/access.js).
//   resolver — the card and the merge action; the merge action checks the
//     user's repository permission itself before it merges.
const resolver = new Resolver();
const settingsResolver = new Resolver();

class UserError extends Error {
  constructor(message, code = 'REFUSED') {
    super(message);
    this.code = code;
  }
}

const defineOn = (target) => (name, work) => {
  target.define(name, async ({ payload, context }) => {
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

const define = defineOn(resolver);
const defineAny = defineOn(settingsResolver);
// A settings resolver refuses a call that does not come from the settings
// page, whatever function it reached.
const defineSettings = (name, work) =>
  defineAny(name, async (request) => {
    if (!fromSettingsPage(request.context)) {
      logEvent('settings-refused', { resolver: name, contextKeys: Object.keys(request.context ?? {}) });
      throw new UserError('Only workspace admins can change Lessonlock settings, on the workspace settings page.', 'NOT_SETTINGS');
    }
    return work(request);
  });

// --- Workspace settings -------------------------------------------------

defineSettings('getSettings', async () => ({ pairing: await getPairing(), strategies: MERGE_STRATEGIES }));

// The address of the Jira site, from the Lessonlock admin page there.
defineSettings('saveAddress', async ({ payload }) => {
  const url = normalizeUrl(payload.url);
  if (!url) throw new UserError('The address must be the one shown on the Lessonlock admin page in Jira (https://….webtrigger.atlassian.app/public/…).', 'INVALID_URL');
  await setUrl(url);
  logEvent('address-saved');
  return { pairing: await getPairing() };
});

// Makes the key pair this companion signs with. The private key stays in this
// app's secret store; the page shows the public key for the Jira admin page.
// Replacing it erases the old private key, so Jira must get the new public
// key (and the old one should be revoked there).
defineSettings('createKeyPair', async () => {
  const { replaced } = await createKeyPair();
  logEvent('key-pair-created', { replaced });
  return { replaced, pairing: await getPairing() };
});

defineSettings('clearPairing', async () => {
  await clearPairing();
  logEvent('pairing-cleared');
  return { pairing: await getPairing() };
});

defineSettings('setOptions', async ({ payload }) => {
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

// Asks Jira about a work item that should not exist. 404 proves the signature
// was accepted (or a work item's code, jira.js); the Jira admin page then shows
// this workspace as connected.
defineSettings('testConnection', async ({ payload }) => {
  const [pairing, key] = await Promise.all([getPairing(), getSigningKey()]);
  if (!pairing.url || !key) throw new UserError('Paste the address of the Jira site and create a key pair first.', 'NOT_PAIRED');
  const workspace = typeof payload.workspace === 'string' ? payload.workspace.slice(0, 64) : null;
  const answer = await askJira({ url: pairing.url, key, issueKey: PROBE_KEY, origin: { workspace } });
  const connected = probeAccepted(answer.code);
  const lastTest = {
    at: new Date().toISOString(),
    connected,
    code: answer.code,
    words: connected ? "connected: Jira accepted this companion's key" : wordsFor(answer.code),
  };
  await setLastTest(lastTest);
  logEvent('test-connection', { connected, code: answer.code });
  return { lastTest, pairing: await getPairing() };
});

// --- Dry run on the settings page -----------------------------------------

// The workspace of the settings page: the UUID in the context, never a
// workspace the browser names; the page address only when the context has no
// UUID. The names the Jira audit log shows come from each pull request.
const workspaceOf = (context, payload) => {
  const extension = context?.extension ?? {};
  const workspace = settingsWorkspace(context, payload?.location);
  logEvent('workspace-of', { contextKeys: Object.keys(extension), uuid: Boolean(extension.workspace?.uuid) });
  if (!workspace) throw new UserError('Lessonlock could not tell which workspace this is. Reload the page.', 'NO_CONTEXT');
  return workspace;
};

const SLUG = /^[A-Za-z0-9_.-]{1,100}$/;

defineSettings('listRepositories', async ({ payload, context }) => {
  const workspace = workspaceOf(context, payload);
  return listRepositories(workspace);
});

// What the merge check would report for the open pull requests of one
// repository. Nothing is written in Bitbucket; the questions to Jira are in
// its audit log like any other companion request.
defineSettings('dryRun', async ({ payload, context }) => {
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

// Where the pull request lives (core/access.js): the repository from the
// resolver context, which carries only the repository UUID and the pull
// request number (seen live 2026-11-06); the workspace from the page address
// or from what the merge check remembered, each checked with Bitbucket as the
// user. Every REST call then names the repository by its UUID, so a page
// address that points elsewhere can neither redirect the merge nor change
// what is stored.
const locate = async (context, payload) => {
  const extension = context?.extension ?? {};
  const repoUuid = extension.repository?.uuid ?? null;
  const remembered = repoUuid ? await workspaceOfRepository(repoUuid).catch(() => null) : null;
  const where = await locatePullRequest({
    context,
    location: payload?.location,
    remembered,
    readRepository: ({ workspace, repository }) => readRepository({ workspace, repository, as: 'user' }),
  });
  logEvent('locate', { contextKeys: Object.keys(extension), located: !where.error, error: where.error ?? null, remembered: Boolean(remembered) });
  if (where.error === 'NO_CONTEXT') throw new UserError('Lessonlock could not tell which pull request this is. Reload the page.', 'NO_CONTEXT');
  if (where.error) throw new UserError('Lessonlock could not find the workspace of this repository. Reload the page.', 'NO_WORKSPACE');
  if (where.remember) await rememberRepositoryWorkspace(where.repoUuid, where.remember).catch((error) => logError('remember-workspace', error));
  return { workspace: where.workspace, repository: where.repository, id: where.id, repoUuid: where.repoUuid };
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
export const settingsHandler = settingsResolver.getDefinitions();
