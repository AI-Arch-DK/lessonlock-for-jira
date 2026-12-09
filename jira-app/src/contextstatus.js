import { dynamicStatus } from './core/gatestatus.js';
import { ensureSchema } from './lifecycle';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';

// The dynamic properties of the right-hand column's panel (jira:issueContext):
// the lozenge beside its label while it is collapsed, so the gate's reason
// code is seen on the work item without opening anything. It is what the
// workflow gate would answer now: the same evaluation, read as the app, as
// the gate reads it (a transition carries no user). Only the code goes back,
// nothing of the lessons; no lozenge where no lesson applies (core/gatestatus.js
// dynamicStatus). Nothing is written. When the database is not ready or the
// evaluation fails, the label stands alone and the expanded view says why.
export const contextStatus = async (payload) => {
  const issue = payload?.extension?.issue;
  const ref = issue?.id ?? issue?.key;
  if (!ref) return {};
  const started = Date.now();
  try {
    if (!(await ensureSchema())) return {};
    const result = await evaluateItem(String(ref), { as: 'app' });
    const properties = dynamicStatus(result?.evaluation ?? null);
    logEvent('context-status', { issue: result?.item?.key ?? issue.key, code: properties.status?.value?.label ?? 'NONE', ms: Date.now() - started });
    return properties;
  } catch (error) {
    logError('context-status-error', error, { issue: issue?.key, ms: Date.now() - started });
    return {};
  }
};
