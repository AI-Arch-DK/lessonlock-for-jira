import { webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { ACCESS_LEVELS, ACCESS_ROWS, adjustmentsAt, adjustmentsToReset, allowedVariants, changeLevels, changeProjectAccess, defaultLevels, FOLLOW, rowLevels, variantOf } from '../core/access.js';
import { aiSettingsState, EDITABLE_AI_SETTINGS, MAX_DAILY_CAP, parseCap, utcDay } from '../core/aicontrols.js';
import { MAX_PRICE, MAX_PRICED_MODELS, monthStart, parsePrice, priceKey, pricesOf, summarizeAiCost } from '../core/aicost.js';
import { parseModel } from '../core/declared.js';
import { FALLBACK_LIST_PRICE, FALLBACK_MODEL, FORGE_LLM_SETTINGS, forgeLlmState, LIST_PRICE, MAX_COMPLETION_TOKENS, MODEL, summarizeProviderCalls } from '../core/forgellm.js';
import { summarizeAiUsage, USAGE_DAYS, USAGE_ROW_LIMIT, usageSince } from '../core/aiusage.js';
import { APPROVER_OPTIONS, approverWords, parseApproverPermission, readApproverPermission } from '../core/approver.js';
import { describeAudit } from '../core/audit.js';
import { lessonScopeWords, parseLessonScope, readLessonScope } from '../core/scope.js';
import { fingerprintOf, MAX_COMPANION_KEYS, parseCompanionKey, parseLabel } from '../core/companion.js';
import { GATEWAY_KINDS, gatewayConfig, gatewayKeyConflict, MAX_ACTIVE_GATEWAYS, newGatewayId, parseGatewayName, parsePublicKey } from '../core/gateway.js';
import { auditCsv, cut, EXPORT_LIMITS, exportAuditDetail, exportSince, lessonsExport, parseExportRequest } from '../core/export.js';
import { DEFAULT_INCIDENT_WORDS, describeIncidentMarkers, isIncident, parseIncidentMarkers, readIncidentMarkers } from '../core/incident.js';
import { fallbackLevel, isPrivacyLevel, levelOf } from '../core/privacy.js';
import { SAMPLE_LABEL, sampleItems } from '../core/sample.js';
import { coverageRows } from '../core/sightings.js';
import { TRIGGER_KEY } from '../core/bypass.js';
import { CLEARANCE_READ_LIMIT, lessonMap } from '../core/lessonmap.js';
import { createIssue, creatableIssueTypes, getProject, issueTypeNames, keysOf, listProjects, projectComponents, searchKeys, statusNames, userIsJiraAdmin } from '../jira';
import { listActivity, listSightings } from '../store/sightings';
import { invocationsOf, listBypasses } from '../store/detector';
import { lastAttestationRows, lessonRows, noticeRows, overrideRows, recentClearanceRows, sourceRows } from '../store/lessonmap';
import { listMigrations } from '../store/schema';
import { ensureSchema } from '../lifecycle';
import { logError, logEvent } from '../log';
import { aiUsedOn, providerCallsOn } from '../store/aicap';
import { aiAccessSince, audit, auditSince, providerAuditSince, recentAudit } from '../store/audit';
import { addGateway, listGateways, revokeGateway } from '../store/gateways';
import { allKnowledgeVersions, allLessons, declaredOf, groundingOf, lessonSources, pagesOf, replacementLinks } from '../store/lessons';
import { addCompanionKey, listCompanionKeys, revokeCompanionKey } from '../store/companionKeys';
import { aiSettingsStored, approverPermissionStored, defaultPrivacyLevel, forgeLlmSettingsStored, getSettings, incidentMarkersStored, privacyLevels, projectAccessStored, setAiAccessLevels, setApproverPermission, setIncidentMarkers, setPrivacyLevel, setProjectAccess, setSetting } from '../store/settings';
import { counts } from '../store/stats';
import { defineOn, UserError } from './common';

// Resolvers behind the admin page (jira:adminPage). Jira shows the page only
// to administrators; every resolver checks it again on the server, because a
// resolver can be called without the page. Every change is audited.

const resolver = new Resolver();
const define = defineOn(resolver);

const requireAdmin = async () => {
  if (!(await userIsJiraAdmin())) throw new UserError('NOT_ADMIN');
};

const PROJECT_ID = /^[0-9]{1,18}$/;

const projectOf = async (projectId) => {
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) throw new UserError('PROJECT_NOT_FOUND');
  const project = await getProject(projectId);
  if (!project) throw new UserError('PROJECT_NOT_FOUND');
  return project;
};

// Sample work items that already exist, in any project the admin can see.
const existingSamples = () => searchKeys(`labels = "${SAMPLE_LABEL}" ORDER BY created ASC`);

// A project's AI access as the page shows it (decision P): for each client,
// the level table's combination at the project's level, the adjustment when
// there is one, and the combinations its level allows.
const projectAiAccess = (ai, projectId, level) => {
  const adjusted = adjustmentsAt(ai.projectAccess, projectId, level);
  return {
    invalid: Boolean(adjusted && !adjusted.ok),
    adjusted: Boolean(adjusted?.ok && Object.keys(adjusted.clients).length),
    clients: Object.fromEntries(ACCESS_ROWS.map((row) => [row, {
      level: variantOf(rowLevels(ai.levels, row)[level]),
      adjusted: adjusted?.ok && adjusted.clients[row] ? variantOf(adjusted.clients[row]) : null,
      allowed: allowedVariants(row, level),
    }])),
  };
};

const aiStateNow = async () => {
  const [stored, projects] = await Promise.all([aiSettingsStored(), projectAccessStored()]);
  return aiSettingsState(stored, projects);
};

define('getAdmin', async () => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const [settings, levels, { projects, more }, stats, samples, aiToday, ai, gateways, incidentStored, issueTypes, approverStored, providerStored, providerToday] = await Promise.all([
    getSettings(),
    privacyLevels(),
    listProjects(),
    counts(),
    existingSamples().catch(() => []),
    aiUsedOn(utcDay()),
    aiStateNow(),
    listGateways(),
    incidentMarkersStored(),
    issueTypeNames().catch(() => []),
    approverPermissionStored(),
    forgeLlmSettingsStored(),
    providerCallsOn(utcDay()),
  ]);
  const incident = readIncidentMarkers(incidentStored);
  // Drafting with Atlassian-hosted Claude (core/forgellm.js): the switch and
  // the cap in force, and a stored value that is not valid (it refuses every
  // call until set again, and the switch counts as off).
  const provider = forgeLlmState(providerStored);
  // Where the gate has been seen (S7): sightings and activity per project,
  // status IDs named through Jira; with the transitions the detector saw go
  // through without the gate, and what the detector costs (S8).
  const today = utcDay();
  const [sightings, activity, statuses, bypasses, invocations] = await Promise.all([
    listSightings(),
    listActivity(),
    statusNames(),
    listBypasses(),
    invocationsOf(TRIGGER_KEY, { day: today, month: today.slice(0, 7) }),
  ]);
  const coverage = coverageRows({ projects, sightings, activity, bypasses, statusNames: statuses });
  const approver = readApproverPermission(approverStored);
  // The AI controls as the gate reads them (K3): an invalid stored value is
  // listed and refuses every AI request; the page shows the defaults in force.
  const fallback = fallbackLevel(settings.defaultPrivacyLevel);
  return {
    // lessonScope as the gate reads it: anything but "project" is the site.
    settings: { ...settings, ...ai.settings, lessonScope: readLessonScope(settings.lessonScope) },
    aiProblems: ai.invalid,
    // The level table in force (decision P), and which combinations each
    // client may take at each level, so the page offers only those.
    aiAccessLevels: Object.fromEntries(ACCESS_ROWS.map((row) => [
      row,
      ai.levels[row] ? Object.fromEntries(ACCESS_LEVELS.map((level) => [level, variantOf(ai.levels[row][level])])) : null,
    ])),
    aiAccessAllowed: Object.fromEntries(ACCESS_ROWS.map((row) => [row, Object.fromEntries(ACCESS_LEVELS.map((level) => [level, allowedVariants(row, level)]))])),
    aiToday,
    maxDailyCap: MAX_DAILY_CAP,
    forgeLlm: {
      enabled: provider.settings.forgeLlmEnabled,
      dailyCap: provider.settings.forgeLlmDailyCap,
      problems: provider.invalid,
      today: providerToday,
      model: MODEL,
      maxOutputTokens: MAX_COMPLETION_TOKENS,
      listPrice: LIST_PRICE,
      fallbackModel: FALLBACK_MODEL,
      fallbackListPrice: FALLBACK_LIST_PRICE,
    },
    // The local AI gateways (decision Q) with their public keys.
    gateways,
    defaultPrivacyLevel: fallback,
    projects: projects.map((project) => {
      const level = levelOf(levels, project.id, fallback);
      return {
        ...project,
        privacyLevel: level,
        // No level of its own: the project follows the default above.
        privacyInherited: levels[project.id] === undefined || levels[project.id] === null,
        aiAccess: projectAiAccess(ai, project.id, level),
      };
    }),
    moreProjects: more,
    stats,
    coverage,
    // The detector of transitions that bypass the gate (S8): its switch and
    // its invocations today and this month, UTC.
    detector: { enabled: settings.detectBypasses === true, ...invocations },
    samples: samples.map((sample) => ({ ...sample, incident: isIncident(sample, incident.markers) })),
    // What counts as an incident (TD-LL-012): the rule in force, whether a
    // stored value was not valid, and the site's work item types to choose.
    // Who may approve and send back (decision S3): the rule in force, and
    // whether a stored value could not be read (then the strictest choice).
    approver: {
      permission: approver.permission,
      invalid: approver.invalid,
      rule: approverWords(approver.permission),
      options: APPROVER_OPTIONS,
    },
    incidentMarkers: {
      markers: incident.markers,
      invalid: incident.invalid,
      rule: describeIncidentMarkers(incident.markers),
      defaultWords: DEFAULT_INCIDENT_WORDS,
      issueTypes,
    },
  };
});

define('setSelfApproval', async ({ payload, accountId }) => {
  await requireAdmin();
  const value = payload.value === true;
  await setSetting('allowSelfApproval', value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'allowSelfApproval', value } });
  return { value };
});

// Overrides of a block by project admins (core/override.js): off by default.
define('setProjectAdminOverride', async ({ payload, accountId }) => {
  await requireAdmin();
  const value = payload.value === true;
  await setSetting('allowProjectAdminOverride', value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'allowProjectAdminOverride', value } });
  return { value };
});

// Who may approve and send back (decision S3, core/approver.js): anyone who
// may edit the work item (the default; the row is removed) or people with one
// Jira permission on it.
define('setApproverPermission', async ({ payload, accountId }) => {
  await requireAdmin();
  const parsed = parseApproverPermission(payload.permission);
  if (!parsed.ok) throw new UserError('INVALID_INPUT', parsed.message);
  await setApproverPermission(parsed.permission, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'approverPermission', value: parsed.permission } });
  return { permission: parsed.permission, rule: approverWords(parsed.permission) };
});

// Where lessons apply (decision S2, core/scope.js): across the site (the
// default) or only in the project of the incident they came from.
define('setLessonScope', async ({ payload, accountId }) => {
  await requireAdmin();
  const parsed = parseLessonScope(payload.scope);
  if (!parsed.ok) throw new UserError('INVALID_INPUT', parsed.message);
  await setSetting('lessonScope', parsed.scope, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'lessonScope', value: parsed.scope } });
  return { scope: parsed.scope, rule: lessonScopeWords(parsed.scope) };
});

// Whether the gate applies to sub-tasks (decision S4, core/subtask.js): on by
// default.
define('setGateSubtasks', async ({ payload, accountId }) => {
  await requireAdmin();
  if (typeof payload.value !== 'boolean') throw new UserError('INVALID_INPUT', 'A switch is on or off.');
  await setSetting('gateSubtasks', payload.value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'gateSubtasks', value: payload.value } });
  return { value: payload.value };
});

// The detector of transitions that bypass the gate (decision S8,
// core/bypass.js): off by default, then it only counts its invocations.
define('setDetectBypasses', async ({ payload, accountId }) => {
  await requireAdmin();
  if (typeof payload.value !== 'boolean') throw new UserError('INVALID_INPUT', 'A switch is on or off.');
  await setSetting('detectBypasses', payload.value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'detectBypasses', value: payload.value } });
  return { value: payload.value };
});

// The lesson map (core/lessonmap.js): what the lessons add up to by
// component, from the tables as they are; each number since the date this
// installation created its table. Read only, no account IDs.
define('getLessonMap', async () => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const [lessons, sources, attestations, { clearances, total }, overrides, notices, versions, migrations] = await Promise.all([
    lessonRows(),
    sourceRows(),
    lastAttestationRows(),
    recentClearanceRows(CLEARANCE_READ_LIMIT),
    overrideRows(),
    noticeRows(),
    allKnowledgeVersions(),
    listMigrations(),
  ]);
  return {
    ...lessonMap({ lessons, sources, attestations, clearances, clearancesTotal: total, overrides, notices, versions, migrations, now: Date.now() }),
    readLimit: CLEARANCE_READ_LIMIT,
  };
});

// AI controls (core/aicontrols.js): the three switches and the daily limit.
define('setAiControl', async ({ payload, accountId }) => {
  await requireAdmin();
  // The client switches of A2 are rows of the AI access table now (P).
  const kind = typeof payload.setting === 'string' && Object.hasOwn(EDITABLE_AI_SETTINGS, payload.setting) ? EDITABLE_AI_SETTINGS[payload.setting] : null;
  if (!kind) throw new UserError('INVALID_INPUT', 'Unknown AI control.');
  let value;
  if (kind === 'boolean') {
    if (typeof payload.value !== 'boolean') throw new UserError('INVALID_INPUT', 'A switch is on or off.');
    value = payload.value;
  } else {
    value = parseCap(payload.value);
    if (value === null) throw new UserError('INVALID_INPUT', `The daily limit is a whole number from 0 (no limit) to ${MAX_DAILY_CAP}.`);
  }
  await setSetting(payload.setting, value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: payload.setting, value } });
  return { setting: payload.setting, value };
});

// Drafting with Atlassian-hosted Claude (core/forgellm.js): its switch and its
// daily cap of calls, apart from the AI controls above.
define('setForgeLlm', async ({ payload, accountId }) => {
  await requireAdmin();
  const kind = typeof payload.setting === 'string' && Object.hasOwn(FORGE_LLM_SETTINGS, payload.setting) ? FORGE_LLM_SETTINGS[payload.setting] : null;
  if (!kind) throw new UserError('INVALID_INPUT', 'Unknown Forge LLM setting.');
  let value;
  if (kind === 'boolean') {
    if (typeof payload.value !== 'boolean') throw new UserError('INVALID_INPUT', 'A switch is on or off.');
    value = payload.value;
  } else {
    value = parseCap(payload.value);
    if (value === null) throw new UserError('INVALID_INPUT', `The daily limit is a whole number from 0 (no limit) to ${MAX_DAILY_CAP}.`);
  }
  await setSetting(payload.setting, value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: payload.setting, value } });
  return { setting: payload.setting, value };
});

// Model prices for the cost estimate on the AI usage tab (core/aicost.js):
// USD per 1M input and output tokens, keyed by the model's name as clients
// declare it. One settings row holds the table; every change is audited.
const PRICE_INPUT = `A price is a number of dollars per 1M tokens from 0 to ${MAX_PRICE}.`;

// The table is a plain object keyed by the model's name, so a name that
// Object's prototype already has (constructor, __proto__) would read as a
// price that is not there, or set the prototype instead of a row.
const reservedPriceKey = (key) => key === null || key in Object.prototype;

define('setAiPrice', async ({ payload, accountId }) => {
  await requireAdmin();
  const model = parseModel(payload.model);
  if (!model) throw new UserError('INVALID_INPUT', 'Name the model as the AI client declares it.');
  const input = parsePrice(payload.input);
  const output = parsePrice(payload.output);
  if (input === null || output === null) throw new UserError('INVALID_INPUT', PRICE_INPUT);
  const table = pricesOf((await getSettings()).aiPrices);
  const key = priceKey(model);
  if (reservedPriceKey(key)) throw new UserError('INVALID_INPUT', 'This name cannot be used for a model.');
  if (!Object.hasOwn(table, key) && Object.keys(table).length >= MAX_PRICED_MODELS) {
    throw new UserError('INVALID_INPUT', `The price table holds at most ${MAX_PRICED_MODELS} models. Remove one first.`);
  }
  table[key] = { model, input, output };
  await setSetting('aiPrices', table, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'aiPrice', model, input, output } });
  return { model, input, output };
});

define('removeAiPrice', async ({ payload, accountId }) => {
  await requireAdmin();
  const table = pricesOf((await getSettings()).aiPrices);
  const key = priceKey(payload.model);
  if (reservedPriceKey(key) || !Object.hasOwn(table, key)) throw new UserError('INVALID_INPUT', 'This model has no price.');
  const { model } = table[key];
  delete table[key];
  await setSetting('aiPrices', table, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'aiPriceRemoved', model } });
  return { model };
});

define('setAiBudget', async ({ payload, accountId }) => {
  await requireAdmin();
  const value = parsePrice(payload.value);
  if (value === null) throw new UserError('INVALID_INPUT', `The monthly budget is a number of dollars from 0 (none) to ${MAX_PRICE}.`);
  await setSetting('aiMonthlyBudget', value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'aiMonthlyBudget', value } });
  return { value };
});

// A level change resets a project's AI access adjustments to the new level's
// defaults (decision P, core/access.js adjustmentsToReset): each set is
// removed and audited with the level and the cause.
const resetAdjustments = async ({ stored, levelBefore, levelNow, accountId, cause, projectKeys = {} }) => {
  for (const { projectId, projectKey, level } of adjustmentsToReset(stored, { levelBefore, levelNow })) {
    await setProjectAccess(projectId, null, accountId);
    const key = projectKeys[projectId] ?? projectKey;
    await audit({
      actor: accountId,
      action: 'SETTING_CHANGED',
      detail: { setting: 'projectAiAccess', projectId, ...(key ? { projectKey: key } : {}), reset: true, level, cause },
    });
  }
};

define('setPrivacyLevel', async ({ payload, accountId }) => {
  await requireAdmin();
  if (!isPrivacyLevel(payload.level)) throw new UserError('INVALID_INPUT', 'Unknown privacy level.');
  const project = await projectOf(payload.projectId);
  const [levels, fallback, stored] = await Promise.all([privacyLevels(), defaultPrivacyLevel(), projectAccessStored()]);
  await setPrivacyLevel(project.id, payload.level, accountId);
  await audit({
    actor: accountId,
    action: 'SETTING_CHANGED',
    detail: { setting: 'privacyLevel', projectId: project.id, projectKey: project.key, value: payload.level },
  });
  await resetAdjustments({
    stored: Object.hasOwn(stored, project.id) ? { [project.id]: stored[project.id] } : {},
    levelBefore: () => levelOf(levels, project.id, fallback),
    levelNow: () => payload.level,
    accountId,
    cause: 'privacyLevel',
    projectKeys: { [project.id]: project.key },
  });
  return { projectId: project.id, level: payload.level };
});

// The level of projects without their own (decision M, A3). Every reader
// picks it up on its next call; the adjustments of the projects whose level
// it changes are reset.
define('setDefaultPrivacyLevel', async ({ payload, accountId }) => {
  await requireAdmin();
  if (!isPrivacyLevel(payload.level)) throw new UserError('INVALID_INPUT', 'Unknown privacy level.');
  const [levels, before, stored] = await Promise.all([privacyLevels(), defaultPrivacyLevel(), projectAccessStored()]);
  await setSetting('defaultPrivacyLevel', payload.level, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'defaultPrivacyLevel', value: payload.level } });
  await resetAdjustments({
    stored,
    levelBefore: (projectId) => levelOf(levels, projectId, before),
    levelNow: (projectId) => levelOf(levels, projectId, payload.level),
    accountId,
    cause: 'defaultPrivacyLevel',
  });
  return { level: payload.level };
});

// One change of the AI access level table (decision P, core/access.js): a
// client's combination at a level, or a declared row given levels of its own
// or back to "same as external clients". The whole table in force is read,
// changed and stored, so the first change also stores an older
// installation's choices (the first table, the A2 switches) as the level
// table. A combination outside the SEALED limits is refused with the reason;
// reading checks the same and fails closed.
define('setAiAccess', async ({ payload, accountId }) => {
  await requireAdmin();
  // The way out of an invalid stored table: back to the defaults (the
  // behaviour before decision P), audited like any other change.
  if (payload.reset === true) {
    await setAiAccessLevels(defaultLevels(), accountId);
    await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'aiAccessLevels', reset: true } });
    return { reset: true };
  }
  const state = await aiStateNow();
  if (state.invalid.some((key) => key === 'aiAccessLevels' || key === 'aiAccess')) {
    throw new UserError('SETTING_INVALID', 'The stored AI access table is not valid; reset it below before changing it.');
  }
  const change = changeLevels(state.levels, {
    row: payload.row,
    level: payload.level ?? null,
    variant: payload.variant ?? null,
    sameAsExternal: payload.sameAsExternal === true,
    ownLevels: payload.ownLevels === true,
  });
  if (!change.ok) throw new UserError(change.code, change.message);
  await setAiAccessLevels(change.levels, accountId);
  await audit({
    actor: accountId,
    action: 'SETTING_CHANGED',
    detail: {
      setting: 'aiAccessLevels',
      row: payload.row,
      ...(payload.sameAsExternal === true ? { sameAsExternal: true } : payload.ownLevels === true ? { ownLevels: true } : { level: payload.level }),
      from: change.from,
      to: change.to,
    },
  });
  return { from: change.from, to: change.to };
});

// One change of a project's AI access adjustments (decision P), at the
// project's level now: a client's combination, FOLLOW to let the level table
// decide again, or reset to drop them all. Checked against the SEALED limits
// as the level table is; the gate checks the stored set again on every read.
define('setProjectAiAccess', async ({ payload, accountId }) => {
  await requireAdmin();
  const project = await projectOf(payload.projectId);
  const [levels, fallback, state] = await Promise.all([privacyLevels(), defaultPrivacyLevel(), aiStateNow()]);
  const level = levelOf(levels, project.id, fallback);
  if (payload.reset === true) {
    await setProjectAccess(project.id, null, accountId);
    await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'projectAiAccess', projectId: project.id, projectKey: project.key, reset: true, level } });
    return { projectId: project.id, reset: true };
  }
  if (state.invalid.some((key) => key === 'aiAccessLevels' || key === 'aiAccess')) {
    throw new UserError('SETTING_INVALID', 'The stored AI access table is not valid; reset it before adjusting a project.');
  }
  const current = adjustmentsAt(state.projectAccess, project.id, level);
  if (current && !current.ok) {
    throw new UserError('SETTING_INVALID', `The stored AI access of ${project.key} is not valid; set it back to the level's defaults first.`);
  }
  const change = changeProjectAccess(current, { levels: state.levels, row: payload.row, level, variant: payload.variant, projectKey: project.key });
  if (!change.ok) throw new UserError(change.code, change.message);
  await setProjectAccess(project.id, change.value, accountId);
  await audit({
    actor: accountId,
    action: 'SETTING_CHANGED',
    detail: {
      setting: 'projectAiAccess',
      projectId: project.id,
      projectKey: project.key,
      level,
      row: payload.row,
      from: change.from,
      to: change.to,
      levelVariant: change.levelVariant,
    },
  });
  return { projectId: project.id, from: change.from, to: change.to, follows: change.to === FOLLOW };
});

// Local AI gateways (decision Q, core/gateway.js). The admin registers a
// gateway's Ed25519 public key, which the gateway printed when it made its
// keys; Lessonlock answers with the gateway's ID for its configuration. No
// secret is involved. Adding and revoking are SETTING_CHANGED entries.
define('addGateway', async ({ payload, accountId }) => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const name = parseGatewayName(payload.name);
  if (!name.ok) throw new UserError('INVALID_INPUT', name.message);
  if (typeof payload.kind !== 'string' || !Object.hasOwn(GATEWAY_KINDS, payload.kind)) throw new UserError('INVALID_INPUT', 'Choose where the gateway runs.');
  const key = parsePublicKey(payload.publicKey);
  if (!key.ok) throw new UserError('INVALID_INPUT', key.message);
  const existing = await listGateways();
  const conflict = gatewayKeyConflict(existing, key.publicKey);
  if (conflict) throw new UserError('INVALID_INPUT', conflict.message);
  if (existing.filter((gateway) => !gateway.revokedAt).length >= MAX_ACTIVE_GATEWAYS) {
    throw new UserError('INVALID_INPUT', `At most ${MAX_ACTIVE_GATEWAYS} gateways can be active. Revoke one first.`);
  }
  const gatewayId = newGatewayId();
  await addGateway({ gatewayId, name: name.name, kind: payload.kind, publicKey: key.publicKey });
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'aiGateway', gatewayId, name: name.name, kind: payload.kind, publicKey: key.publicKey, added: true } });
  logEvent('gateway-added', { kind: payload.kind });
  return { gateway: { gatewayId, name: name.name, kind: payload.kind, publicKey: key.publicKey }, config: gatewayConfig({ gatewayId, kind: payload.kind }) };
});

define('revokeGateway', async ({ payload, accountId }) => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const gateway = (await listGateways()).find((candidate) => candidate.gatewayId === payload.gatewayId);
  if (!gateway) throw new UserError('INVALID_INPUT', 'This gateway does not exist.');
  if (!(await revokeGateway(gateway.gatewayId))) throw new UserError('INVALID_INPUT', 'This gateway is revoked already.');
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'aiGateway', gatewayId: gateway.gatewayId, name: gateway.name, kind: gateway.kind, revoked: true } });
  logEvent('gateway-revoked', { kind: gateway.kind });
  return { gatewayId: gateway.gatewayId };
});

// What counts as an incident (TD-LL-012, core/incident.js): the admin's work
// item types and labels, or back to the default words. Every change is a
// SETTING_CHANGED entry with the lists.
define('setIncidentMarkers', async ({ payload, accountId }) => {
  await requireAdmin();
  if (payload.reset === true) {
    await setIncidentMarkers(null, accountId);
    await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'incidentMarkers', reset: true } });
    return { markers: null, rule: describeIncidentMarkers(null) };
  }
  const parsed = parseIncidentMarkers({ types: payload.types, labels: payload.labels });
  if (!parsed.ok) throw new UserError('INVALID_INPUT', parsed.message);
  await setIncidentMarkers(parsed.markers, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'incidentMarkers', types: parsed.markers.types, labels: parsed.markers.labels } });
  return { markers: parsed.markers, rule: describeIncidentMarkers(parsed.markers) };
});

define('getAudit', async () => {
  await requireAdmin();
  const entries = await recentAudit(50);
  const keys = await keysOf([...new Set(entries.map((entry) => entry.issueId).filter(Boolean))]);
  return {
    entries: entries.map((entry) => ({
      id: entry.id,
      at: entry.at,
      actor: entry.actor,
      // A request the AI controls refused names the key the client asked
      // about; nobody looked it up, so it has no work item ID.
      issueKey: entry.issueId ? keys[entry.issueId] ?? entry.detail?.key ?? null : entry.detail?.key ?? null,
      issueId: entry.issueId,
      ...describeAudit(entry),
    })),
  };
});

// Export (A6, core/export.js): the audit log of a period as CSV, or every
// lesson as JSON, returned as text for the page to show. Each export is an
// audit entry with what and how many rows; the entry is written after the
// read, so an export never lists itself.
define('exportData', async ({ payload, context, accountId }) => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const request = parseExportRequest(payload);
  if (!request) throw new UserError('INVALID_INPUT', 'Unknown export.');
  const now = new Date();
  let result;
  if (request.kind === 'audit') {
    const limit = EXPORT_LIMITS.audit;
    const { rows, truncated } = cut(await auditSince(exportSince(now, request.days), limit + 1), limit);
    const keys = await keysOf([...new Set(rows.map((entry) => entry.issueId).filter(Boolean))]);
    const csv = auditCsv(rows.slice().reverse(), keys);
    result = { kind: 'audit', days: request.days, format: 'csv', text: csv.text, rows: csv.rows, truncated, limit };
  } else {
    const limit = EXPORT_LIMITS.lessons;
    const { rows, truncated } = cut(await allLessons(limit + 1), limit);
    const ids = rows.map((lesson) => lesson.id);
    const [sources, links, grounding, declared, pages, versions] = await Promise.all([
      lessonSources(ids),
      replacementLinks(ids),
      groundingOf(ids),
      declaredOf(ids),
      pagesOf(ids),
      allKnowledgeVersions(),
    ]);
    const data = lessonsExport(rows, { sources, links, grounding, declared, pages, siteUrl: context?.siteUrl, versions, exportedAt: now.toISOString(), truncated, limit });
    result = { kind: 'lessons', days: null, format: 'json', text: JSON.stringify(data, null, 2), rows: rows.length, truncated, limit };
  }
  await audit({ actor: accountId, action: 'EXPORT', detail: exportAuditDetail(result) });
  logEvent('export', { kind: result.kind, rows: result.rows, truncated: result.truncated });
  return result;
});

// AI usage (A5): the AI client requests of the last 30 days from the audit
// log, counted on the server so the page gets totals, not entries.
define('getAiUsage', async () => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const now = new Date();
  // The window reaches back to the start of the month too, for the cost
  // estimate of the current month (core/aicost.js).
  const window = usageSince(now);
  const month = monthStart(now);
  const [entries, settings, providerEntries] = await Promise.all([
    aiAccessSince(month < window ? month : window, USAGE_ROW_LIMIT),
    getSettings(),
    // Forge LLM calls of the month, with the tokens the model reported.
    providerAuditSince(month, USAGE_ROW_LIMIT),
  ]);
  const truncated = entries.length >= USAGE_ROW_LIMIT;
  return {
    ...summarizeAiUsage(entries, { now, days: USAGE_DAYS, truncated }),
    cost: summarizeAiCost(entries, { prices: settings.aiPrices, budget: settings.aiMonthlyBudget, now, truncated }),
    provider: summarizeProviderCalls(providerEntries, { prices: settings.aiPrices, now, truncated: providerEntries.length >= USAGE_ROW_LIMIT }),
  };
});

define('getComponents', async ({ payload }) => {
  await requireAdmin();
  const project = await projectOf(payload.projectId);
  return { components: await projectComponents(project.id) };
});

// Creates the sample incident and change in the chosen project, as the admin.
// If sample work items exist already, it returns them instead of creating
// more.
define('loadSampleData', async ({ payload, accountId }) => {
  await requireAdmin();
  const project = await projectOf(payload.projectId);
  const existing = await searchKeys(`project = ${project.id} AND labels = "${SAMPLE_LABEL}" ORDER BY created ASC`);
  if (existing.length) return { created: [], existing };
  const component = (await projectComponents(project.id)).find((candidate) => candidate.id === String(payload.componentId));
  if (!component) throw new UserError('COMPONENT_NOT_FOUND');
  const items = sampleItems({ projectId: project.id, component, types: await creatableIssueTypes(project.id) });
  if (!items) throw new UserError('NO_ISSUE_TYPES');
  const created = [];
  for (const item of items) {
    const outcome = await createIssue(item.fields);
    if (!outcome.ok) {
      logEvent('sample-create-refused', { project: project.key, role: item.role, status: outcome.status });
      throw new UserError('SAMPLE_FAILED', `Jira did not create the sample ${item.role}: ${outcome.message}`);
    }
    created.push({ role: item.role, id: outcome.id, key: outcome.key });
  }
  await audit({ actor: accountId, action: 'SAMPLE_DATA_LOADED', detail: { projectKey: project.key, keys: created.map((item) => item.key) } });
  logEvent('sample-data-loaded', { project: project.key, created: created.length });
  return { created, existing: [] };
});

// --- Bitbucket companion (core/companion.js) -------------------------------

const COMPANION_TRIGGER = 'lessonlock-companion';

// The URL the companion calls. It is fixed per installation and environment;
// the platform gives it to the app itself, so nobody has to run the CLI.
const companionUrl = async () => {
  try {
    return await webTrigger.getUrl(COMPANION_TRIGGER);
  } catch (error) {
    logError('companion-url', error);
    return null;
  }
};

// The companion installations paired with this site, by their public keys.
// The admin page shows each key's fingerprint, which the companion's settings
// page shows too, so the two sides can be compared.
const companionStatus = async () => {
  const [keys, url] = await Promise.all([listCompanionKeys(), companionUrl()]);
  return {
    url,
    maxKeys: MAX_COMPANION_KEYS,
    keys: keys.map((key) => ({
      keyId: key.keyId,
      label: key.label,
      fingerprint: fingerprintOf(key.publicKey),
      createdAt: key.createdAt,
      revokedAt: key.revokedAt,
      lastSeenAt: key.lastSeenAt,
      lastWorkspace: key.lastWorkspace,
      lastRepository: key.lastRepository,
      requests: key.requests,
    })),
  };
};

define('getCompanion', async () => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  return { companion: await companionStatus() };
});

// Adds the public key a companion installation shows on its settings page.
// Lessonlock keeps no secret of the companion: the private key never leaves
// the companion's own secret store.
define('addCompanionKey', async ({ payload, accountId }) => {
  await requireAdmin();
  const key = parseCompanionKey(payload.publicKey);
  if (!key.ok) throw new UserError('INVALID_INPUT', key.message);
  const label = parseLabel(payload.label);
  if (!label.ok) throw new UserError('INVALID_INPUT', label.message);
  const active = (await listCompanionKeys()).filter((existing) => !existing.revokedAt);
  if (active.length >= MAX_COMPANION_KEYS) {
    throw new UserError('INVALID_INPUT', `At most ${MAX_COMPANION_KEYS} companion keys can be active. Revoke one first.`);
  }
  const outcome = await addCompanionKey({ keyId: key.keyId, label: label.label, publicKey: key.publicKey });
  if (!outcome.added) {
    throw new UserError(
      'INVALID_INPUT',
      outcome.existing?.revokedAt
        ? 'This key was revoked and cannot be added again. Replace the key pair in the companion and add the new public key.'
        : 'This key is already added.',
    );
  }
  const fingerprint = fingerprintOf(key.publicKey);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'companionKey', label: label.label, fingerprint, value: true } });
  return { fingerprint, companion: await companionStatus() };
});

define('revokeCompanionKey', async ({ payload, accountId }) => {
  await requireAdmin();
  const keyId = typeof payload.keyId === 'string' ? payload.keyId : '';
  const key = (await listCompanionKeys()).find((existing) => existing.keyId === keyId);
  if (!key || !(await revokeCompanionKey(keyId))) throw new UserError('INVALID_INPUT', 'This key is not active.');
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'companionKey', label: key.label, fingerprint: fingerprintOf(key.publicKey), value: false } });
  return { companion: await companionStatus() };
});

export const adminHandler = resolver.getDefinitions();
