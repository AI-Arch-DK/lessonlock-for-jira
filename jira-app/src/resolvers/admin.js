import { webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { describeAudit } from '../core/audit.js';
import { fingerprintOf, newPairingCode } from '../core/companion.js';
import { DEFAULT_PRIVACY_LEVEL, isPrivacyLevel, levelOf } from '../core/privacy.js';
import { SAMPLE_LABEL, sampleItems } from '../core/sample.js';
import { createIssue, creatableIssueTypes, getProject, keysOf, listProjects, projectComponents, searchKeys, userIsJiraAdmin } from '../jira';
import { ensureSchema } from '../lifecycle';
import { logError, logEvent } from '../log';
import { audit, recentAudit } from '../store/audit';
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
  const [settings, levels, { projects, more }, stats, samples] = await Promise.all([
    getSettings(),
    privacyLevels(),
    listProjects(),
    counts(),
    existingSamples().catch(() => []),
  ]);
  return {
    settings,
    defaultPrivacyLevel: DEFAULT_PRIVACY_LEVEL,
    projects: projects.map((project) => ({ ...project, privacyLevel: levelOf(levels, project.id) })),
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

define('getAudit', async () => {
  await requireAdmin();
  const entries = await recentAudit(50);
  const keys = await keysOf([...new Set(entries.map((entry) => entry.issueId).filter(Boolean))]);
  return {
    entries: entries.map((entry) => ({
      id: entry.id,
      at: entry.at,
      actor: entry.actor,
      issueKey: entry.issueId ? keys[entry.issueId] ?? entry.detail?.key ?? null : null,
      issueId: entry.issueId,
      ...describeAudit(entry),
    })),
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
