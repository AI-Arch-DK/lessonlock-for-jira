import { unreadableMessage } from './core/appaccess.js';
import { CODES, unverifiableMessage } from './core/evaluate.js';
import { modifiedFieldsOf } from './core/fieldrule.js';
import { sightingOf } from './core/sightings.js';
import { audit } from './store/audit';
import { consumeOverride } from './store/overrides';
import { recordSighting } from './store/sightings';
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
      // Jira answered 403 or 404 to the app (decision S1): the project's
      // permission scheme or the work item's security level leaves the app
      // out. The message names that, since waiting would not help. Not
      // reached under a data security policy: there Jira refuses the
      // transition before this function is called (core/appaccess.js).
      logEvent('gate', { issue: issue?.key, code: CODES.CHECKS_UNVERIFIABLE, reason: 'item-unreadable', ms: Date.now() - started });
      // Seen even so (S7): the project comes from the work item's key.
      await recordSighting(sightingOf({ issueKey: issue?.key, transition, code: CODES.CHECKS_UNVERIFIABLE, pass: false }));
      return { result: false, errorMessage: unreadableMessage(issue?.key ?? 'this work item') };
    }
    let { gate: decision } = result.evaluation;
    // An override lets this one transition through: used up here, in one
    // statement, before the transition is let through. Another transition
    // that used it first leaves this one blocked by the block it overrode.
    if (decision.code === CODES.OVERRIDDEN) {
      const used = await consumeOverride(result.evaluation.override.id, { from: transition?.from?.id, to: transition?.to?.id });
      if (used) {
        await audit({
          actor: null,
          action: 'OVERRIDE_USED',
          issueId: result.item.id,
          detail: { key: result.item.key, code: decision.overridden, from: transition?.from?.id ?? null, to: transition?.to?.id ?? null },
        });
      } else {
        decision = { pass: false, code: decision.overridden, message: `Lessonlock: ${decision.overridden}. The override of this block was just used by another transition. Open the Lessonlock panel for details.` };
      }
    }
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
    // Where the gate has been seen (S7): the admin page shows it per project
    // and transition, since the app cannot read the workflows themselves.
    await recordSighting(sightingOf({
      issueKey: result.item.key,
      projectId: result.item.projectId,
      projectKey: result.item.projectKey,
      transition,
      code: decision.code,
      pass: decision.pass,
    }));
    return decision.pass ? { result: true } : { result: false, errorMessage: decision.message };
  } catch (error) {
    logError('gate-error', error, { issue: issue?.key, ms: Date.now() - started });
    return { result: false, errorMessage: unverifiableMessage(issue?.key ?? 'this work item') };
  }
};
