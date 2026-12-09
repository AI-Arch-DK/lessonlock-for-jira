// The setup status for an administrator's AI assistant (owner, 2026-11-23):
// the action get-lessonlock-setup-status gives the Rovo agent, the general
// Rovo chat through a skill and external MCP clients a read-only view of what
// the admin page shows, so an assistant can tell a Jira administrator what is
// configured and what is still missing instead of guessing. Pure: no Forge
// imports; src/setup.js reads the rows with the store functions the admin
// page uses and hands them here.
//
// Fail closed, no personal data:
//   - the AI controls apply as for every other action (core/aicontrols.js):
//     an invalid stored AI setting, the site switch, the client and the daily
//     limit. One action is listed both as an agent action and as an MCP tool,
//     and Lessonlock cannot tell the two apart (spike 05: only an undocumented
//     missing context.agentId), so the request needs both the Rovo row and the
//     external row switched on, and it takes one slot of the daily limit;
//   - the caller must be a Jira administrator, asked of Jira as that person;
//     anyone else gets the code NOT_ADMIN and nothing more;
//   - no account IDs, no work item text, no lesson text, no keys of gateways
//     or companions; project keys and names, status names and counts only;
//   - what Lessonlock cannot know (which workflows carry the gate) is said in
//     the page's own words, never shown as covered.

import { adjustmentsAt, rowDisabled } from './access.js';
import { decideAiRequest, refusalText, REFUSAL_REASONS, switchVerdict } from './aicontrols.js';
import { approverWords } from './approver.js';
import { CALLERS } from './disclosure.js';
import { fallbackLevel, levelOf } from './privacy.js';
import { lessonScopeWords, readLessonScope } from './scope.js';
import { COVERAGE, COVERAGE_EXPLAINED } from './sightings.js';

export const SETUP_TOOL = 'get-lessonlock-setup-status';
export const SETUP_PURPOSE = 'setup';

// Every answer carries one code: OK with the status, or a refusal.
export const SETUP_CODES = Object.freeze({
  OK: 'OK',
  NOT_ADMIN: 'NOT_ADMIN',
  DISABLED: REFUSAL_REASONS.DISABLED,
  CAP: REFUSAL_REASONS.CAP,
  SETTING_INVALID: REFUSAL_REASONS.SETTING_INVALID,
  SCHEMA_PENDING: 'SCHEMA_PENDING',
  UNAVAILABLE: 'UNAVAILABLE',
});

// The coverage states as the answer names them; the page's lozenges are
// Gate seen, Gate not seen, Not observed yet and Bypassed.
export const COVERAGE_STATES = Object.freeze({
  [COVERAGE.SEEN]: 'GATE_SEEN',
  [COVERAGE.NOT_SEEN]: 'GATE_NOT_SEEN',
  [COVERAGE.NONE]: 'NOT_OBSERVED',
  [COVERAGE.BYPASSED]: 'BYPASSED',
});

export const ADMIN_PAGE =
  'Atlassian Administration → Connected apps → Lessonlock for Jira → View app details → Connections → the row Jira → ⋯ → Get Started or Configure (or the page\'s address in README step 2)';

export const READ_ONLY =
  `This view is read-only: nothing can be changed through it. A Jira administrator changes the setup on the Lessonlock admin page (${ADMIN_PAGE}).`;

// The client an entry is audited as: the Rovo agent when the request carries
// an agent ID, else an MCP client. Observed in spike 05, not documented, so it
// only labels the audit entry; it decides nothing.
export const observedClient = (payload) => (payload?.context?.agentId ? CALLERS.ROVO : CALLERS.MCP);

// The AI gate for this action. state: core/aicontrols.js aiSettingsState;
// reserve(limit): the store's atomic reservation of one request for the day.
// Invalid settings first, then the Rovo row, then the site switch, the
// external row and the limit as decideAiRequest checks them for an MCP client
// without a gateway signature (the action takes no inputs, so none is
// signed). A refused request never takes a slot.
export const decideSetupRequest = async ({ state, reserve }) => {
  if (state.invalid.length) return { allowed: false, reason: REFUSAL_REASONS.SETTING_INVALID, settings: [...state.invalid] };
  const rovo = switchVerdict(state, CALLERS.ROVO);
  if (!rovo.allowed) return rovo;
  return decideAiRequest({ state, caller: CALLERS.MCP, gatewayKind: null, reserve });
};

// What a refused request is told, as JSON with its code. NOT_ADMIN says
// nothing else, so a person who is not an administrator learns nothing about
// the setup, not even that the AI controls let the request through.
export const refusalAnswer = (verdict) => ({ code: verdict.reason, message: refusalText(verdict) });
export const NOT_ADMIN_ANSWER = Object.freeze({ code: SETUP_CODES.NOT_ADMIN });
export const SCHEMA_PENDING_ANSWER = Object.freeze({
  code: SETUP_CODES.SCHEMA_PENDING,
  message: 'Lessonlock is setting up or updating its database. Ask again in a minute.',
});
export const UNAVAILABLE_ANSWER = Object.freeze({
  code: SETUP_CODES.UNAVAILABLE,
  message: `Lessonlock could not read its setup right now. The admin page shows it: ${ADMIN_PAGE}.`,
});

const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

// The checklist of the admin page's Get started tab, step by step, with the
// state the page shows: done true or false where the page has a Done mark,
// null where Lessonlock cannot observe the step (a component of a project,
// the gate in a workflow) and nothing it records says it was done.
const checklist = ({ settings, stats, samples, componentsSeen, coverage }) => {
  const gateSeenIn = coverage.filter((row) => row.transitions.length > 0).length;
  return [
    {
      step: 'component',
      title: 'Pick a company-managed project with a component',
      done: componentsSeen > 0 ? true : null,
      componentsSeen,
      ...(componentsSeen > 0 ? {} : { note: 'Not observed: Lessonlock sees a component only once a lesson names it.' }),
    },
    {
      step: 'gate',
      title: 'Add the Lessonlock gate to the workflow (a manual step in the workflow editor)',
      done: gateSeenIn > 0 ? true : null,
      projectsWithGateSeen: gateSeenIn,
      ...(gateSeenIn > 0 ? {} : { note: 'Not observed yet: the gate has not run in any project. See notObserved.' }),
    },
    { step: 'selfConfirmation', title: 'Testing alone? Allow one person to confirm their own proposals and approve their own work items', done: settings.allowSelfApproval === true },
    { step: 'sampleData', title: 'Load sample data', done: samples > 0, count: samples },
    { step: 'lessonConfirmed', title: 'Confirm a lesson on the incident', done: stats.confirmed > 0, count: stats.confirmed },
    { step: 'approved', title: 'Approve the change and move it to Done', done: stats.approvals > 0, count: stats.approvals },
    { step: 'expiryNotified', title: 'Confirm one more lesson: the approval expires and Lessonlock comments on the change', done: stats.notices > 0, count: stats.notices },
  ];
};

// One row of "Where the gate has been seen" without work item keys: the
// project, the state in the answer's words, the page's note, the transitions
// the gate ran on with their runs, the transitions it was bypassed on, and
// the activity that makes a project count as used.
const coverageRow = (row) => ({
  key: row.key,
  name: row.name ?? row.key,
  state: COVERAGE_STATES[row.state] ?? COVERAGE_STATES[COVERAGE.NONE],
  note: row.note,
  transitions: row.transitions.map((transition) => ({
    from: transition.fromName,
    to: transition.toName,
    runs: count(transition.count),
    lastSeen: transition.lastSeen ?? null,
    lastCode: transition.lastCode ?? null,
  })),
  bypasses: (row.bypasses ?? []).map((bypass) => ({
    from: bypass.fromName,
    to: bypass.toName,
    statusChanges: count(bypass.count),
    lastSeen: bypass.lastSeen ?? null,
    open: Boolean(bypass.open),
  })),
  activity: row.activity
    ? { approvals: count(row.activity.approvals), attestations: count(row.activity.attestations), lastAt: row.activity.lastAt ?? null }
    : null,
});

// The answer. Every input comes from the store function the admin page uses:
//   settings  — store/settings getSettings
//   ai        — core/aicontrols aiSettingsState (the AI controls in force)
//   provider  — core/forgellm forgeLlmState (Forge LLM switch and cap)
//   approver  — core/approver readApproverPermission
//   levels    — store/settings privacyLevels
//   projects, moreProjects — jira listProjects, as the admin
//   stats     — store/stats counts (the checklist's counts)
//   samples   — how many sample work items the admin can see
//   coverage  — core/sightings coverageRows
//   gateways  — store/gateways listGateways
//   companionKeys — store/companionKeys listCompanionKeys
//   map       — core/lessonmap lessonMap (lesson totals, approvals as they stand)
//   aiToday   — store/aicap aiUsedOn for today, this request included
export const setupStatus = ({
  settings, ai, provider, approver, levels = {}, projects = [], moreProjects = false, stats, samples = 0,
  coverage = [], gateways = [], companionKeys = [], map, aiToday = 0, now = new Date(),
}) => {
  const fallback = fallbackLevel(settings.defaultPrivacyLevel);
  const activeGateways = gateways.filter((gateway) => !gateway.revokedAt);
  const activeKeys = companionKeys.filter((key) => !key.revokedAt);
  const componentsSeen = count(map?.totals?.components);
  const lessonScope = readLessonScope(settings.lessonScope);
  return {
    code: SETUP_CODES.OK,
    readOnly: READ_ONLY,
    asOf: now.toISOString(),
    installed: {
      checklist: checklist({ settings, stats, samples, componentsSeen, coverage }),
      lessonsConfirmed: count(stats.confirmed),
      componentsSeen,
      gateSeen: coverage.some((row) => row.transitions.length > 0),
    },
    notObserved: COVERAGE_EXPLAINED,
    gateCoverage: coverage.map(coverageRow),
    // The admin's project list stops at 100 projects, as on the page.
    moreProjects: Boolean(moreProjects),
    settings: {
      // One switch allows both (decision O).
      selfConfirmation: settings.allowSelfApproval === true,
      whoMayApprove: { permission: approver.permission, rule: approverWords(approver.permission), invalid: Boolean(approver.invalid) },
      lessonsApply: { scope: lessonScope, rule: lessonScopeWords(lessonScope) },
      gateForSubtasks: settings.gateSubtasks !== false,
      overridesByProjectAdmins: settings.allowProjectAdminOverride === true,
      defaultPrivacyLevel: fallback,
      aiEnabled: ai.settings.aiEnabled !== false,
      rovoEnabled: !rowDisabled(ai.levels, 'rovo', ai.projectAccess),
      mcpEnabled: !rowDisabled(ai.levels, 'external', ai.projectAccess),
      aiDailyCap: ai.settings.aiDailyCap,
      aiRequestsToday: count(aiToday),
      aiSettingsInvalid: [...ai.invalid],
      bypassDetector: settings.detectBypasses === true,
      forgeLlmEnabled: provider.settings.forgeLlmEnabled === true,
      forgeLlmDailyCap: provider.settings.forgeLlmDailyCap,
      forgeLlmSettingsInvalid: [...provider.invalid],
    },
    projects: projects.map((project) => {
      const level = levelOf(levels, project.id, fallback);
      const adjusted = adjustmentsAt(ai.projectAccess, project.id, level);
      return {
        key: project.key,
        name: project.name,
        privacyLevel: level,
        followsDefault: levels[project.id] === undefined || levels[project.id] === null,
        aiAccessAdjusted: Boolean(adjusted?.ok && Object.keys(adjusted.clients).length),
        ...(adjusted && !adjusted.ok ? { aiAccessInvalid: true } : {}),
      };
    }),
    gateways: {
      active: activeGateways.length,
      revoked: gateways.length - activeGateways.length,
      kinds: {
        local: activeGateways.filter((gateway) => gateway.kind === 'local').length,
        internal: activeGateways.filter((gateway) => gateway.kind === 'internal').length,
      },
    },
    companion: { paired: activeKeys.length > 0, activeKeys: activeKeys.length },
    lessons: {
      confirmed: count(map?.totals?.confirmed),
      proposed: count(map?.totals?.proposed),
      retired: count(map?.totals?.retired),
    },
    approvals: {
      current: count(map?.approvals?.current),
      expired: count(map?.approvals?.expired),
      ended: count(map?.approvals?.ended),
      read: count(map?.approvals?.read),
      total: count(map?.approvals?.total),
      truncated: Boolean(map?.approvals?.truncated),
      note: 'Approvals as they stand now: current (every component still at the knowledge version its stamp names), ' +
        'expired (the team confirmed a lesson since; the approval stays in the history), ended (superseded or revoked). ' +
        'Counted over the newest approvals read; truncated says whether older ones were left out.',
    },
  };
};
