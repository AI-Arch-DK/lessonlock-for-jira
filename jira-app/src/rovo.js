import { answerFor, CALLERS, disclosureFor } from './core/disclosure.js';
import { responseLevel } from './core/privacy.js';
import { readItem } from './jira';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';
import { audit } from './store/audit';
import { setSourceProject } from './store/lessons';
import { privacyLevels } from './store/settings';

// Actions behind AI clients. Read-only: they return the same evaluation that
// the workflow validator enforces, so an assistant can explain a blocked
// transition instead of guessing. Two actions, one per caller:
//   get-lessonlock-checks  → only the Rovo agent (rovo:agent actions);
//   get-lessonlock-status  → only MCP clients (rovo:mcp tools).
// The work item is read as the calling user, so nothing is said about an item
// the user cannot see (spike 02, 05). How much is said depends on the privacy
// level (core/disclosure.js), and every answer is in the audit log. No
// account IDs or evidence text ever go to a client.
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9}$/;

// The agent passes the key as an input; on a work item page Rovo also sends
// the item in the context.
const issueKeyOf = (payload) => {
  const candidate = payload?.issueKey ?? payload?.context?.jira?.issueKey;
  const key = typeof candidate === 'string' ? candidate.trim().toUpperCase() : '';
  return ISSUE_KEY.test(key) ? key : null;
};

// Project of the work item each applicable lesson was learned from. Lessons
// stored before v012 have none yet: the source item is read once as the app
// and the answer is stored. An unreadable source counts as unknown (SEALED).
const sourceProjectIds = async (lessons) => {
  const lookups = new Map();
  const ids = [];
  for (const lesson of lessons) {
    if (!lesson.source?.issueId) continue;
    if (lesson.source.projectId) {
      ids.push(lesson.source.projectId);
      continue;
    }
    if (!lookups.has(lesson.source.issueId)) {
      lookups.set(lesson.source.issueId, await readItem(lesson.source.issueId, { as: 'app' }).then((item) => item?.projectId ?? null, () => null));
    }
    const projectId = lookups.get(lesson.source.issueId);
    if (projectId) await setSourceProject(lesson.id, projectId);
    ids.push(projectId);
  }
  return ids;
};

const answer = async (payload, caller) => {
  const started = Date.now();
  const issueKey = issueKeyOf(payload);
  if (!issueKey) {
    return 'No valid Jira work item key was given. Ask the user for the key, for example PAY-48.';
  }
  try {
    const result = await evaluateItem(issueKey, { as: 'user' });
    if (!result) {
      logEvent('ai-action', { caller, issue: issueKey, visible: false, ms: Date.now() - started });
      return `Work item ${issueKey} was not found or is not visible to you, so Lessonlock cannot report on it.`;
    }
    const { item, evaluation } = result;
    const applying = new Set(evaluation.lessons.map((lesson) => lesson.id));
    const [levels, sources] = await Promise.all([
      privacyLevels(),
      sourceProjectIds(result.lessons.filter((lesson) => applying.has(lesson.id))),
    ]);
    const level = responseLevel({ itemProjectId: item.projectId, sourceProjectIds: sources, levels });
    const decision = disclosureFor(caller, level);
    const text = answerFor({ decision, evaluation, level });
    const context = payload?.context ?? {};
    await audit({
      actor: context.accountId ?? null,
      action: 'AI_ACCESS',
      issueId: item.id,
      detail: { key: item.key, client: caller, level, decision, code: evaluation.gate.code, bytes: text.length },
    });
    // Spike 05 told the callers apart by the missing agentId. The manifest
    // decides now; the key names (never values) stay in the log to notice if
    // a call ever reaches the wrong action.
    logEvent('ai-action', {
      caller,
      issue: item.key,
      level,
      decision,
      code: evaluation.gate.code,
      agentId: Boolean(context.agentId),
      contextKeys: Object.keys(context),
      ms: Date.now() - started,
    });
    return text;
  } catch (error) {
    logError('ai-action-error', error, { caller, issue: issueKey });
    return 'Lessonlock could not read the checks right now. Tell the user to open the Lessonlock panel on the work item.';
  }
};

export const getChecks = (payload) => answer(payload, CALLERS.ROVO);

export const getStatusForMcp = (payload) => answer(payload, CALLERS.MCP);
