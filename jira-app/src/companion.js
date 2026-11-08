import { outputFor, PROTOCOL_OUTPUTS, verifyCompanionRequest } from './core/companion.js';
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
    const code = result ? result.evaluation.gate.code : 'NOT_FOUND';
    await audit({
      actor: null,
      action: 'COMPANION_REQUEST',
      issueId: result?.item.id ?? null,
      detail: { key: issueKey, ...origin, code, companion: verdict.label },
    });
    const outputKey = result ? outputFor(code) : PROTOCOL_OUTPUTS.NOT_FOUND;
    logEvent('companion', { outcome: outputKey, issue: issueKey, code, ms: Date.now() - started });
    return { outputKey };
  } catch (error) {
    // Fails closed, like the gate: the companion sees CHECKS_UNVERIFIABLE.
    logError('companion-error', error, { ms: Date.now() - started });
    return { outputKey: UNVERIFIABLE };
  }
};
