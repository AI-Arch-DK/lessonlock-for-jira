import { CODES, unverifiableMessage } from './core/evaluate.js';
import { modifiedFieldsOf } from './core/fieldrule.js';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';

// jira:workflowValidator handler. Jira calls it on the transition it is
// attached to; returning { result: false, errorMessage } blocks the
// transition and shows the message to the user. It fails closed: when the
// work item or the checks cannot be read, the transition is blocked.
export const gate = async (event) => {
  const { issue, transition } = event ?? {};
  const started = Date.now();
  const ref = issue?.id ?? issue?.key;
  try {
    // The values set on the transition screen count over the stored ones
    // (core/fieldrule.js modifiedFieldsOf, applyTransition).
    const modifiedFields = modifiedFieldsOf(event);
    const result = ref ? await evaluateItem(ref, { as: 'app', modifiedFields }) : null;
    if (!result) {
      logEvent('gate', { issue: issue?.key, code: CODES.CHECKS_UNVERIFIABLE, reason: 'item-unreadable', ms: Date.now() - started });
      return { result: false, errorMessage: unverifiableMessage(issue?.key ?? 'this work item') };
    }
    const { gate: decision } = result.evaluation;
    logEvent('gate', {
      issue: result.item.key,
      from: transition?.from?.id,
      to: transition?.to?.id,
      code: decision.code,
      pass: decision.pass,
      // How many fields the screen set: never their IDs or values.
      modified: modifiedFields ? Object.keys(modifiedFields).length : 0,
      ms: Date.now() - started,
    });
    return decision.pass ? { result: true } : { result: false, errorMessage: decision.message };
  } catch (error) {
    logError('gate-error', error, { issue: issue?.key, ms: Date.now() - started });
    return { result: false, errorMessage: unverifiableMessage(issue?.key ?? 'this work item') };
  }
};
