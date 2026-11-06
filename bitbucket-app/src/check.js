import { evaluatePullRequest } from './evaluate';
import { logError, logEvent } from './log';
import { rememberRepositoryWorkspace } from './settings';

// bitbucket:mergeCheck handler, on code pushed and on merge. Bitbucket shows
// the message next to the check; on Free the check only warns, on Premium an
// admin can make it Required.
export const check = async (event) => {
  const started = Date.now();
  const workspace = event?.workspace?.uuid;
  const repository = event?.repository?.uuid;
  const id = event?.pullrequest?.id;
  try {
    if (!workspace || !repository || !id) {
      logEvent('merge-check', { outcome: 'bad-event', keys: Object.keys(event ?? {}) });
      return { success: false, message: 'Lessonlock could not read this pull request from the event.' };
    }
    await rememberRepositoryWorkspace(repository, workspace).catch((error) => logError('remember-workspace', error));
    const { verdict, keys, results } = await evaluatePullRequest({ workspace, repository, id, as: 'app' });
    logEvent('merge-check', {
      trigger: event?.trigger?.type,
      pullRequest: id,
      outcome: verdict.state,
      success: verdict.success,
      keys: keys.length,
      codes: results.map((result) => result.code),
      ms: Date.now() - started,
    });
    return { success: verdict.success, message: `Lessonlock: ${verdict.message}` };
  } catch (error) {
    logError('merge-check-error', error, { pullRequest: id, ms: Date.now() - started });
    return { success: false, message: 'Lessonlock could not verify this pull request right now; it fails closed. Try again in a minute.' };
  }
};
