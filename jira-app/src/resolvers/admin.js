import { webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { AI_SETTINGS, MAX_DAILY_CAP, parseCap, utcDayStart } from '../core/aicontrols.js';
import { summarizeAiUsage, USAGE_DAYS, USAGE_ROW_LIMIT, usageSince } from '../core/aiusage.js';
import { describeAudit } from '../core/audit.js';
import { fingerprintOf, newPairingCode } from '../core/companion.js';
import { auditCsv, cut, EXPORT_LIMITS, exportAuditDetail, exportSince, lessonsExport, parseExportRequest } from '../core/export.js';
import { fallbackLevel, isPrivacyLevel, levelOf } from '../core/privacy.js';
import { SAMPLE_LABEL, sampleItems } from '../core/sample.js';
import { createIssue, creatableIssueTypes, getProject, keysOf, listProjects, projectComponents, searchKeys, userIsJiraAdmin } from '../jira';
import { ensureSchema } from '../lifecycle';
import { logError, logEvent } from '../log';
import { aiAccessSince, aiRequestsSince, audit, auditSince, recentAudit } from '../store/audit';
import { allKnowledgeVersions, allLessons, declaredOf, groundingOf, lessonSources, replacementLinks } from '../store/lessons';
import { companionPairing, companionSecret, getSettings, privacyLevels, setCompanionSecret, setPrivacyLevel, setSetting } from '../store/settings';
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
  const [settings, levels, { projects, more }, stats, samples, aiToday] = await Promise.all([
    getSettings(),
    privacyLevels(),
    listProjects(),
    counts(),
    existingSamples().catch(() => []),
    aiRequestsSince(utcDayStart()),
  ]);
  const fallback = fallbackLevel(settings.defaultPrivacyLevel);
  return {
    settings,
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
  const kind = typeof payload.setting === 'string' && Object.hasOwn(AI_SETTINGS, payload.setting) ? AI_SETTINGS[payload.setting] : null;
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
  const entries = await aiAccessSince(usageSince(now), USAGE_ROW_LIMIT);
  return summarizeAiUsage(entries, { now, days: USAGE_DAYS, truncated: entries.length >= USAGE_ROW_LIMIT });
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
