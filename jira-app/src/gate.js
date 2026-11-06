import { CODES, unverifiableMessage } from './core/evaluate.js';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';

// jira:workflowValidator handler. Jira calls it on the transition it is
// attached to; returning { result: false, errorMessage } blocks the
// transition and shows the message to the user. It fails closed: when the
// work item or the checks cannot be read, the transition is blocked.
export const gate = async ({ issue, transition }) => {
  const started = Date.now();
  const ref = issue?.id ?? issue?.key;
  try {
    const result = ref ? await evaluateItem(ref, { as: 'app' }) : null;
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
      ms: Date.now() - started,
    });
    return decision.pass ? { result: true } : { result: false, errorMessage: decision.message };
  } catch (error) {
    logError('gate-error', error, { issue: issue?.key, ms: Date.now() - started });
    return { result: false, errorMessage: unverifiableMessage(issue?.key ?? 'this work item') };
  }
};
