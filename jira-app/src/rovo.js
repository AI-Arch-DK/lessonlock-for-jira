import { CODES } from './core/evaluate.js';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';

// Rovo action behind the Lessonlock agent. Read-only: it returns the same
// evaluation that the workflow validator enforces, so the agent can explain a
// blocked transition instead of guessing. The work item is read as the
// calling user, so the agent never reveals checks of an item the user cannot
// see (spike 02). No account IDs or evidence text go to the agent.
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9}$/;

// The agent passes the key as an input; on a work item page Rovo also sends
// the item in the context.
const issueKeyOf = (payload) => {
  const candidate = payload?.issueKey ?? payload?.context?.jira?.issueKey;
  const key = typeof candidate === 'string' ? candidate.trim().toUpperCase() : '';
  return ISSUE_KEY.test(key) ? key : null;
};

// The agent-facing summary of an evaluation.
export const summarize = (evaluation) => ({
  issueKey: evaluation.key,
  components: evaluation.components,
  knowledgeVersions: evaluation.versions,
  transition: {
    allowed: evaluation.gate.pass,
    code: evaluation.gate.code,
    message: evaluation.gate.message,
  },
  approval: {
    status: evaluation.clearance.status,
    reason: evaluation.clearance.reason,
    approvedAt: evaluation.clearance.approvedAt ?? null,
    selfApproved: evaluation.clearance.selfApproved ?? false,
  },
  lessons: evaluation.lessons.map((lesson) => ({
    title: lesson.title,
    components: lesson.via,
    newSinceApproval: Boolean(lesson.novelty),
    checks: lesson.checks.map((check) => ({
      title: check.title,
      kind: check.kind,
      status: check.passed ? 'DONE' : 'OPEN',
      reason: check.reason,
    })),
  })),
});

export const getChecks = async (payload) => {
  const started = Date.now();
  const issueKey = issueKeyOf(payload);
  if (!issueKey) {
    return 'No valid Jira work item key was given. Ask the user for the key, for example PAY-48.';
  }
  try {
    const result = await evaluateItem(issueKey, { as: 'user' });
    if (!result) {
      logEvent('rovo-action', { issue: issueKey, visible: false, ms: Date.now() - started });
      return `Work item ${issueKey} was not found or is not visible to you, so Lessonlock cannot report on it.`;
    }
    const { evaluation } = result;
    // Spike 05: the same action answers Rovo and external MCP clients. Log the
    // key names (never values) to see whether the caller can be told apart.
    logEvent('rovo-action', {
      issue: issueKey,
      visible: true,
      code: evaluation.gate.code,
      payloadKeys: Object.keys(payload ?? {}),
      contextKeys: Object.keys(payload?.context ?? {}),
      ms: Date.now() - started,
    });
    if (evaluation.gate.code === CODES.NO_LESSONS) {
      return JSON.stringify({ ...summarize(evaluation), note: 'No confirmed Lessonlock lessons apply to the components of this work item.' });
    }
    return JSON.stringify(summarize(evaluation));
  } catch (error) {
    logError('rovo-action-error', error, { issue: issueKey });
    return 'Lessonlock could not read the checks right now. Tell the user to open the Lessonlock panel on the work item.';
  }
};
