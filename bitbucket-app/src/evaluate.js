import { collectKeys } from './core/keys.js';
import { verdictFor } from './core/verdict.js';
import { listCommitMessages, readPullRequest } from './bitbucket';
import { askJira } from './jira';
import { getPairing, getPairingCode } from './settings';

// Everything the merge check, the card and the merge action share: read the
// pull request, collect the work item keys, ask Jira about each, decide.
export const evaluatePullRequest = async ({ workspace, repository, id, as = 'app' }) => {
  const [pairing, secret] = await Promise.all([getPairing(), getPairingCode()]);
  const paired = Boolean(pairing.url && secret);
  const pr = await readPullRequest({ workspace, repository, id, as });
  if (!pr) return { pr: null, keys: [], results: [], verdict: { success: false, state: 'NO_PR', message: 'The pull request could not be read.' }, paired };
  if (!paired) return { pr, keys: [], results: [], verdict: verdictFor({ paired: false, results: [] }), paired };
  const commits = await listCommitMessages({ workspace, repository, id, as });
  const { keys, more } = collectKeys({ branch: pr.sourceBranch, title: pr.title, description: pr.description, commitMessages: commits.messages });
  const [workspaceSlug, repositorySlug] = (pr.fullName ?? '').split('/');
  const origin = { workspace: workspaceSlug || null, repository: repositorySlug || null, pullRequest: pr.id };
  const results = await Promise.all(keys.map((issueKey) => askJira({ url: pairing.url, secret, issueKey, origin })));
  const verdict = verdictFor({ paired, results, more, commitsComplete: commits.complete, noKeys: pairing.options.noKeys });
  return { pr, keys, results, more, commitsComplete: commits.complete, verdict, paired };
};
