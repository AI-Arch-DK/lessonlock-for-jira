import { webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { ACCESS_LEVELS, ACCESS_ROWS, allowedCells, changeAccess, DEFAULT_ACCESS } from '../core/access.js';
import { aiSettingsState, EDITABLE_AI_SETTINGS, MAX_DAILY_CAP, parseCap, utcDay } from '../core/aicontrols.js';
import { MAX_PRICE, MAX_PRICED_MODELS, monthStart, parsePrice, priceKey, pricesOf, summarizeAiCost } from '../core/aicost.js';
import { parseModel } from '../core/declared.js';
import { summarizeAiUsage, USAGE_DAYS, USAGE_ROW_LIMIT, usageSince } from '../core/aiusage.js';
import { describeAudit } from '../core/audit.js';
import { fingerprintOf, newPairingCode } from '../core/companion.js';
import { auditCsv, cut, EXPORT_LIMITS, exportAuditDetail, exportSince, lessonsExport, parseExportRequest } from '../core/export.js';
import { fallbackLevel, isPrivacyLevel, levelOf } from '../core/privacy.js';
import { SAMPLE_LABEL, sampleItems } from '../core/sample.js';
import { createIssue, creatableIssueTypes, getProject, keysOf, listProjects, projectComponents, searchKeys, userIsJiraAdmin } from '../jira';
import { ensureSchema } from '../lifecycle';
import { logError, logEvent } from '../log';
import { aiUsedOn } from '../store/aicap';
import { aiAccessSince, audit, auditSince, recentAudit } from '../store/audit';
import { allKnowledgeVersions, allLessons, declaredOf, groundingOf, lessonSources, replacementLinks } from '../store/lessons';
import { aiSettingsStored, companionPairing, companionSecret, getSettings, privacyLevels, setAiAccess, setCompanionSecret, setPrivacyLevel, setSetting } from '../store/settings';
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

define('getAdmin', async () => {
  await requireAdmin();
  if (!(await ensureSchema())) throw new UserError('SCHEMA_PENDING');
  const [settings, levels, { projects, more }, stats, samples, aiToday, aiStored] = await Promise.all([
    getSettings(),
    privacyLevels(),
    listProjects(),
    counts(),
    existingSamples().catch(() => []),
    aiUsedOn(utcDay()),
    aiSettingsStored(),
  ]);
  // The AI controls as the gate reads them (K3): an invalid stored value is
  // listed and refuses every AI request; the page shows the defaults in force.
  const ai = aiSettingsState(aiStored);
  const fallback = fallbackLevel(settings.defaultPrivacyLevel);
  return {
    settings: { ...settings, ...ai.settings },
    aiProblems: ai.invalid,
    // The AI access table in force (decision P), and which cells each row may
    // take at each level, so the page offers only those.
    aiAccess: ai.access,
    aiAccessAllowed: Object.fromEntries(ACCESS_ROWS.map((row) => [row, Object.fromEntries(ACCESS_LEVELS.map((level) => [level, allowedCells(row, level)]))])),
    aiToday,
    maxDailyCap: MAX_DAILY_CAP,
    defaultPrivacyLevel: fallback,
    projects: projects.map((project) => ({
      ...project,
      privacyLevel: levelOf(levels, project.id, fallback),
      // No level of its own: the project follows the default above.
      privacyInherited: levels[project.id] === undefined || levels[project.id] === null,
    })),
    moreProjects: more,
    stats,
    samples,
  };
});

define('setSelfApproval', async ({ payload, accountId }) => {
  await requireAdmin();
  const value = payload.value === true;
  await setSetting('allowSelfApproval', value, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'allowSelfApproval', value } });
  return { value };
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

// Model prices for the cost estimate on the AI usage tab (core/aicost.js):
// USD per 1M input and output tokens, keyed by the model's name as clients
// declare it. One settings row holds the table; every change is audited.
const PRICE_INPUT = `A price is a number of dollars per 1M tokens from 0 to ${MAX_PRICE}.`;

define('setAiPrice', async ({ payload, accountId }) => {
  await requireAdmin();
  const model = parseModel(payload.model);
  if (!model) throw new UserError('INVALID_INPUT', 'Name the model as the AI client declares it.');
  const input = parsePrice(payload.input);
  const output = parsePrice(payload.output);
  if (input === null || output === null) throw new UserError('INVALID_INPUT', PRICE_INPUT);
  const table = pricesOf((await getSettings()).aiPrices);
  const key = priceKey(model);
  if (!table[key] && Object.keys(table).length >= MAX_PRICED_MODELS) {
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
  if (!key || !table[key]) throw new UserError('INVALID_INPUT', 'This model has no price.');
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

define('setPrivacyLevel', async ({ payload, accountId }) => {
  await requireAdmin();
  if (!isPrivacyLevel(payload.level)) throw new UserError('INVALID_INPUT', 'Unknown privacy level.');
  const project = await projectOf(payload.projectId);
  await setPrivacyLevel(project.id, payload.level, accountId);
  await audit({
    actor: accountId,
    action: 'SETTING_CHANGED',
    detail: { setting: 'privacyLevel', projectId: project.id, projectKey: project.key, value: payload.level },
  });
  return { projectId: project.id, level: payload.level };
});

// The level of projects without their own (decision M, A3). Every reader
// picks it up on its next call.
define('setDefaultPrivacyLevel', async ({ payload, accountId }) => {
  await requireAdmin();
  if (!isPrivacyLevel(payload.level)) throw new UserError('INVALID_INPUT', 'Unknown privacy level.');
  await setSetting('defaultPrivacyLevel', payload.level, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'defaultPrivacyLevel', value: payload.level } });
  return { level: payload.level };
});

// One change of the AI access table (decision P, core/access.js): a cell,
// or a declared row back to "same as external clients". The whole table in
// force is read, changed and stored, so the first change also stores the A2
// switches of an older installation as rows. A cell outside the SEALED limits
// is refused with the reason; reading checks the same and fails closed.
define('setAiAccess', async ({ payload, accountId }) => {
  await requireAdmin();
  // The way out of an invalid stored table: back to the defaults (the
  // behaviour before decision P), audited like any other change.
  if (payload.reset === true) {
    const matrix = JSON.parse(JSON.stringify(DEFAULT_ACCESS));
    await setAiAccess(matrix, accountId);
    await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'aiAccess', reset: true } });
    return { access: matrix };
  }
  const state = aiSettingsState(await aiSettingsStored());
  if (state.invalid.includes('aiAccess')) throw new UserError('SETTING_INVALID', 'The stored AI access table is not valid; reset it below before changing a cell.');
  const change = changeAccess(state.access, {
    row: payload.row,
    level: payload.level ?? null,
    cell: payload.cell ?? null,
    sameAsExternal: payload.sameAsExternal === true,
    ownLevels: payload.ownLevels === true,
  });
  if (!change.ok) throw new UserError(change.code, change.message);
  await setAiAccess(change.matrix, accountId);
  await audit({
    actor: accountId,
    action: 'SETTING_CHANGED',
    detail: {
      setting: 'aiAccess',
      row: payload.row,
      ...(payload.sameAsExternal === true ? { sameAsExternal: true } : payload.ownLevels === true ? { ownLevels: true } : { level: payload.level }),
      from: change.from,
      to: change.to,
    },
  });
  return { access: change.matrix };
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
define('exportData', async ({ payload, accountId }) => {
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
    const [sources, links, grounding, declared, versions] = await Promise.all([
      lessonSources(ids),
      replacementLinks(ids),
      groundingOf(ids),
      declaredOf(ids),
      allKnowledgeVersions(),
    ]);
    const data = lessonsExport(rows, { sources, links, grounding, declared, versions, exportedAt: now.toISOString(), truncated, limit });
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
  const [entries, settings] = await Promise.all([aiAccessSince(month < window ? month : window, USAGE_ROW_LIMIT), getSettings()]);
  return {
    ...summarizeAiUsage(entries, { now, days: USAGE_DAYS, truncated: entries.length >= USAGE_ROW_LIMIT }),
    cost: summarizeAiCost(entries, { prices: settings.aiPrices, budget: settings.aiMonthlyBudget, now }),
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

const companionStatus = async () => {
  const [secret, pairing, url] = await Promise.all([companionSecret(), companionPairing(), companionUrl()]);
  return { paired: Boolean(secret), fingerprint: fingerprintOf(secret), pairing, url };
};

define('getCompanion', async () => {
  await requireAdmin();
  return { companion: await companionStatus() };
});

// Generates a pairing code and returns it once; the admin pastes it into the
// companion. Earlier codes stop working at that moment.
define('generatePairingCode', async ({ accountId }) => {
  await requireAdmin();
  const code = newPairingCode();
  await setCompanionSecret(code, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'companionSecret', value: true } });
  return { code, companion: await companionStatus() };
});

define('revokePairingCode', async ({ accountId }) => {
  await requireAdmin();
  await setCompanionSecret(null, accountId);
  await audit({ actor: accountId, action: 'SETTING_CHANGED', detail: { setting: 'companionSecret', value: false } });
  return { companion: await companionStatus() };
});

export const adminHandler = resolver.getDefinitions();
