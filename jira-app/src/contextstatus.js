import { dynamicStatus } from './core/gatestatus.js';
import { ensureSchema } from './lifecycle';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';

// The dynamic properties of the right-hand column's panel (jira:issueContext):
// the lozenge beside its title while it is collapsed, so what the gate does
// with the work item is seen without opening anything: Ready, Blocked,
// Expired or Passes once (core/gatestatus.js GLANCE). It is what the workflow
// gate would answer now: the same evaluation, read as the app, as the gate
// reads it (a transition carries no user). Only that word goes back, nothing
// of the lessons; no lozenge where no lesson applies. The log line keeps the
// reason code. Nothing is written. When the database is not ready or the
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
    logEvent('context-status', { issue: result?.item?.key ?? issue.key, code: result?.evaluation?.gate?.code ?? 'CHECKS_UNVERIFIABLE', shown: properties.status?.value?.label ?? null, ms: Date.now() - started });
    return properties;
  } catch (error) {
    logError('context-status-error', error, { issue: issue?.key, ms: Date.now() - started });
    return {};
  }
};
