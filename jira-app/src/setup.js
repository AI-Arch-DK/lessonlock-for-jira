import { aiSettingsState, utcDay } from './core/aicontrols.js';
import { readApproverPermission } from './core/approver.js';
import { DECISIONS } from './core/disclosure.js';
import { forgeLlmState } from './core/forgellm.js';
import { CLEARANCE_READ_LIMIT, lessonMap } from './core/lessonmap.js';
import { SAMPLE_LABEL } from './core/sample.js';
import {
  decideSetupRequest, NOT_ADMIN_ANSWER, observedClient, refusalAnswer, SCHEMA_PENDING_ANSWER, SETUP_CODES, SETUP_PURPOSE,
  setupStatus, UNAVAILABLE_ANSWER,
} from './core/setupstatus.js';
import { coverageRows } from './core/sightings.js';
import { listProjects, searchKeys, statusNames, userIsJiraAdmin } from './jira';
import { ensureSchema } from './lifecycle';
import { logError, logEvent } from './log';
import { aiUsedOn, reserveAiRequest } from './store/aicap';
import { audit } from './store/audit';
import { listCompanionKeys } from './store/companionKeys';
import { listBypasses } from './store/detector';
import { listGateways } from './store/gateways';
import { lessonRows, recentClearanceRows } from './store/lessonmap';
import { allKnowledgeVersions } from './store/lessons';
import {
  aiSettingsStored, approverPermissionStored, forgeLlmSettingsStored, getSettings, privacyLevels, projectAccessStored,
} from './store/settings';
import { listActivity, listSightings } from './store/sightings';
import { counts } from './store/stats';

// get-lessonlock-setup-status (owner, 2026-11-23): a read-only view of the
// Lessonlock setup for an administrator's AI assistant, listed as an action of
// the Rovo agent and as an MCP tool (core/setupstatus.js says why one action
// serves both and how it fails closed). The order: the AI controls, before
// anything is read; then whether the caller is a Jira administrator, asked of
// Jira as that person; then the rows, read with the store functions the admin
// page reads (src/resolvers/admin.js getAdmin and getLessonMap). Every request
// is an AI_ACCESS entry in the audit log with the purpose "setup", the
// decision and, for a refusal, the reason; never an account ID in the detail.
// It writes nothing else: no setting, no lesson, nothing in Jira.

const answerText = (answer) => JSON.stringify(answer);

const auditSetup = (payload, detail) =>
  audit({
    actor: payload?.context?.accountId ?? null,
    action: 'AI_ACCESS',
    detail: { client: observedClient(payload), purpose: SETUP_PURPOSE, ...detail },
  });

// Sample work items the admin can see, as the Get started tab counts them.
const sampleCount = () => searchKeys(`labels = "${SAMPLE_LABEL}" ORDER BY created ASC`).then((items) => items.length, () => 0);

export const getSetupStatus = async (payload) => {
  const started = Date.now();
  const client = observedClient(payload);
  try {
    const [stored, projectsStored] = await Promise.all([aiSettingsStored(), projectAccessStored()]);
    const ai = aiSettingsState(stored, projectsStored);
    const today = utcDay();
    const verdict = await decideSetupRequest({ state: ai, reserve: (limit) => reserveAiRequest(today, limit) });
    if (!verdict.allowed) {
      const text = answerText(refusalAnswer(verdict));
      await auditSetup(payload, {
        decision: DECISIONS.DENIED,
        reason: verdict.reason,
        ...(verdict.reason === SETUP_CODES.SETTING_INVALID ? { settings: verdict.settings } : {}),
        ...(verdict.reason === SETUP_CODES.DISABLED && verdict.scope !== 'all' ? { row: verdict.scope } : {}),
        bytes: text.length,
      });
      logEvent('ai-refused', { caller: client, purpose: SETUP_PURPOSE, reason: verdict.reason });
      return text;
    }
    if (!(await userIsJiraAdmin())) {
      const text = answerText(NOT_ADMIN_ANSWER);
      await auditSetup(payload, { decision: DECISIONS.DENIED, reason: SETUP_CODES.NOT_ADMIN, bytes: text.length });
      logEvent('ai-setup', { caller: client, decision: DECISIONS.DENIED, reason: SETUP_CODES.NOT_ADMIN, ms: Date.now() - started });
      return text;
    }
    if (!(await ensureSchema())) return answerText(SCHEMA_PENDING_ANSWER);
    const [settings, levels, { projects, more }, stats, samples, gateways, companionKeys, approverStored, providerStored, aiToday] = await Promise.all([
      getSettings(),
      privacyLevels(),
      listProjects(),
      counts(),
      sampleCount(),
      listGateways(),
      listCompanionKeys(),
      approverPermissionStored(),
      forgeLlmSettingsStored(),
      aiUsedOn(today),
    ]);
    const [sightings, activity, statuses, bypasses, lessons, { clearances, total }, versions] = await Promise.all([
      listSightings(),
      listActivity(),
      statusNames(),
      listBypasses(),
      lessonRows(),
      recentClearanceRows(CLEARANCE_READ_LIMIT),
      allKnowledgeVersions(),
    ]);
    const answer = setupStatus({
      settings,
      ai,
      provider: forgeLlmState(providerStored),
      approver: readApproverPermission(approverStored),
      levels,
      projects,
      moreProjects: more,
      stats,
      samples,
      coverage: coverageRows({ projects, sightings, activity, bypasses, statusNames: statuses }),
      gateways,
      companionKeys,
      map: lessonMap({ lessons, clearances, clearancesTotal: total, versions }),
      aiToday,
    });
    const text = answerText(answer);
    await auditSetup(payload, { decision: DECISIONS.SENT, bytes: text.length });
    logEvent('ai-setup', { caller: client, decision: DECISIONS.SENT, projects: answer.projects.length, bytes: text.length, ms: Date.now() - started });
    return text;
  } catch (error) {
    logError('ai-setup-error', error, { caller: client });
    return answerText(UNAVAILABLE_ANSWER);
  }
};
