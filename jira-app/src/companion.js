import { outputFor, projectKeyOf, unreadableAnswer, verifyCompanionRequest } from './core/companion.js';
import { appProjectExists } from './jira';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';
import { audit } from './store/audit';
import { companionKeyById, noteCompanionUse, recordCompanionNonce } from './store/companionKeys';

// Static web trigger behind the Bitbucket companion (core/companion.js). The
// handler can only pick one of the outputs declared in the manifest, so the
// companion learns the reason code of a work item and nothing else; every
// accepted request is in the audit log. Web triggers carry no user, so the
// work item is read as the app, like the workflow validator does. A request
// counts only when it is signed by a companion key an admin added on the
// admin page; a store that cannot be read fails closed.
//
// A work item the app cannot read is NOT_FOUND, a block, unless Jira says the
// key's project does not exist: then the key is a word that only looks like
// one (SHA-256, CVE-2024, UTF-8) and UNKNOWN_PROJECT passes (option (d) of
// docs/design/companion-key-false-positives.md). A mistyped key of a real
// project, and a project the app cannot see, stay NOT_FOUND.
const UNVERIFIABLE = outputFor('CHECKS_UNVERIFIABLE');

export const companion = async (request) => {
  const started = Date.now();
  try {
    const verdict = await verifyCompanionRequest({ request, findKey: companionKeyById, recordNonce: recordCompanionNonce });
    if (!verdict.ok) {
      logEvent('companion', { outcome: verdict.outputKey, reason: verdict.reason, ms: Date.now() - started });
      return { outputKey: verdict.outputKey };
    }
    const { issueKey, origin } = verdict;
    await noteCompanionUse(verdict.keyId, origin);
    const result = await evaluateItem(issueKey, { as: 'app' });
    // The project is asked about only when the work item could not be read.
    const { code, outputKey } = result
      ? { code: result.evaluation.gate.code, outputKey: outputFor(result.evaluation.gate.code) }
      : unreadableAnswer(await appProjectExists(projectKeyOf(issueKey)));
    await audit({
      actor: null,
      action: 'COMPANION_REQUEST',
      issueId: result?.item.id ?? null,
      detail: { key: issueKey, ...origin, code, companion: verdict.label },
    });
    logEvent('companion', { outcome: outputKey, issue: issueKey, code, ms: Date.now() - started });
    return { outputKey };
  } catch (error) {
    // Fails closed, like the gate: the companion sees CHECKS_UNVERIFIABLE.
    logError('companion-error', error, { ms: Date.now() - started });
    return { outputKey: UNVERIFIABLE };
  }
};
