import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UNREADABLE } from '../../src/core/aicontrols.js';
import { CODES } from '../../src/core/evaluate.js';
import { LIMITS } from '../../src/core/input.js';
import { cacheLesson, lockTimeout, postmortem, rollbackPlan } from './fixtures.mjs';

// Adversarial tests of the resolver layer's authorization and boundaries. The
// resolvers themselves run: src/resolvers/index.js, admin.js, confluence.js,
// src/companion.js and src/gate.js, with the real jira.js, service.js and core
// behind them. Two things are replaced through module hooks: the Forge SDK
// (@forge/api answers from an in-memory Jira, @forge/resolver hands the
// definitions back as an object) and the store modules under src/store, which
// become proxies to a per-test world. Nothing touches a network or a database.
// A test marked todo DEFECT fails on the current code and documents a gap.

// --- Module hooks ------------------------------------------------------------

const SRC = new URL('../../src/', import.meta.url);
const SRC_PATH = fileURLToPath(SRC);
const MOCK = 'lessonlock-mock:';
const MOCKED = new Set([
  'store/items.js', 'store/lessons.js', 'store/settings.js', 'store/audit.js', 'store/overrides.js', 'store/sendbacks.js',
  'store/sightings.js', 'store/detector.js', 'store/lessonmap.js', 'store/schema.js', 'store/aicap.js', 'store/gateways.js',
  'store/companionKeys.js', 'store/stats.js', 'lifecycle.js', 'expiry.js',
]);

const WORLD = '__lessonlockAuthzWorld';
const exportsOf = (relative) =>
  [...readFileSync(`${SRC_PATH}${relative}`, 'utf8').matchAll(/^export (?:const|let|function|class|async function) (\w+)/gm)].map((match) => match[1]);

const FORGE_MOCKS = {
  '@forge/resolver': `
    export default class Resolver {
      constructor() { this.definitions = {}; }
      define(name, work) { this.definitions[name] = work; }
      getDefinitions() { return this.definitions; }
    }`,
  '@forge/api': `
    const world = () => globalThis[${JSON.stringify(WORLD)}];
    const client = (as) => ({ requestJira: (path, options = {}) => world().jira(as, String(path), options) });
    export const asUser = () => client('user');
    export const asApp = () => client('app');
    // Forge's route encodes interpolated values and passes URLSearchParams through.
    const encoded = (value) => (value instanceof URLSearchParams ? String(value) : encodeURIComponent(String(value)));
    export const route = (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? encoded(values[index]) : ''), '');
    export const webTrigger = { getUrl: async () => 'https://example.invalid/trigger' };`,
  '@forge/sql': `
    export const sql = { prepare() { throw new Error('the database is not reachable from these tests'); } };
    export const migrationRunner = {};`,
  '@forge/events': `
    export class Queue {
      constructor({ key } = {}) { this.key = key; }
      async push(event) { globalThis[${JSON.stringify(WORLD)}]?.queued?.push({ key: this.key, event }); }
    }
    export class InvocationError extends Error {}
    export const InvocationErrorCode = {};`,
};

const storeMock = (relative) =>
  exportsOf(relative)
    .map((name) => `export const ${name} = (...args) => globalThis[${JSON.stringify(WORLD)}].call(${JSON.stringify(name)}, args);`)
    .join('\n');

registerHooks({
  resolve(specifier, context, next) {
    if (FORGE_MOCKS[specifier]) return { url: `${MOCK}${specifier}`, shortCircuit: true };
    if (specifier.startsWith('.') && context.parentURL?.startsWith(SRC.href)) {
      let path = fileURLToPath(new URL(specifier, context.parentURL));
      if (!/\.[cm]?jsx?$/.test(path) && existsSync(`${path}.js`)) path = `${path}.js`;
      const relative = path.slice(SRC_PATH.length);
      if (MOCKED.has(relative)) return { url: `${MOCK}src/${relative}`, shortCircuit: true };
      return { url: pathToFileURL(path).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(MOCK)) return next(url, context);
    const name = url.slice(MOCK.length);
    const source = FORGE_MOCKS[name] ?? storeMock(name.slice('src/'.length));
    return { format: 'module', shortCircuit: true, source };
  },
});

const { handler } = await import('../../src/resolvers/index.js');
const { adminHandler } = await import('../../src/resolvers/admin.js');
const { confluenceHandler } = await import('../../src/resolvers/confluence.js');
const { companion } = await import('../../src/companion.js');
const { gate } = await import('../../src/gate.js');
const { contextStatus } = await import('../../src/contextstatus.js');
const { DEFAULT_SETTINGS } = await import('../../src/store/settings.js');

// --- The world: people, work items, lessons, an in-memory Jira ---------------

// Account IDs carry a marker so a test can find one wherever it leaks.
const DEV = 'acct-dev';
const REV = 'acct-rev';
const RELEASE_MANAGER = 'acct-release-manager';
const PROJECT_ADMIN = 'acct-project-admin';
const JIRA_ADMIN = 'acct-jira-admin';
const PROPOSER = 'acct-proposer';
const CONFIRMER = 'acct-confirmer';
const VIEWER = 'acct-viewer';
const ACCOUNT_MARK = /acct-[a-z-]+/g;

const PAY48 = { id: '10048', key: 'PAY-48', projectId: '10000', projectKey: 'PAY', components: ['payments-db'], labels: ['rollback-plan'], assignee: DEV, type: 'Task' };
const OPS12 = { id: '10012', key: 'OPS-12', projectId: '10001', projectKey: 'OPS', components: ['payments-db'], assignee: null, type: 'Incident', description: postmortem };
// An incident in a project the viewer cannot browse.
const SEC7 = { id: '10077', key: 'SEC-7', projectId: '10002', projectKey: 'SEC', components: ['payments-db'], assignee: null, type: 'Incident', hidden: true };

const source = (item, excerpt) => ({ issueId: item.id, issueKey: item.key, projectId: item.projectId, field: 'description', excerpt });
const lesson = (base, extra) => ({
  statement: base.title,
  rationale: null,
  extractor: 'rules-v1',
  proposedBy: PROPOSER,
  proposedAt: '2026-11-01T10:00:00.000Z',
  confirmedBy: base.state === 'CONFIRMED' ? CONFIRMER : null,
  confirmedAt: base.state === 'CONFIRMED' ? '2026-11-02T10:00:00.000Z' : null,
  rejectedAt: null,
  retiredAt: null,
  ...base,
  ...extra,
});
// L1: confirmed, learned from OPS-12. L2: a field rule, from OPS-12. LP: still
// proposed on OPS-12. LH: confirmed, learned from the incident the viewer
// cannot see. L4: another component, so it never applies to PAY-48.
const L1 = () => lesson(lockTimeout, { source: source(OPS12, 'Every migration on payments-db sets lock_timeout.'), rationale: 'A migration locked the orders table.' });
const L2 = () => lesson(rollbackPlan, { source: source(OPS12, 'Schema changes carry the label `rollback-plan` before release.') });
const LP = () => lesson({ id: 'LP', title: 'Check replica lag before a backfill.', state: 'PROPOSED', components: ['payments-db'], checks: [{ id: 'C3', kind: 'ATTESTATION', title: 'Replica lag checked', rule: null }] }, { source: source(OPS12, 'Check replica lag before a backfill.') });
const LH = () => lesson({ id: 'LH', title: 'Rotate the signing key after an exposure.', state: 'CONFIRMED', components: ['payments-db'], checks: [{ id: 'C7', kind: 'ATTESTATION', title: 'Key rotated', rule: null }] }, {
  source: source(SEC7, 'The quote taken from SEC-7.'),
  rationale: 'The root cause written on SEC-7.',
});
const L4 = () => lesson(cacheLesson, { source: source(OPS12, 'Warm the cache before switching traffic.') });

// An approval of PAY-48 as the world stands: L1, L2 and LH apply to it.
const stamp = (attestations = ['A-C1', 'A-C7']) => ({ components: { 'payments-db': 2 }, lessons: ['L1', 'L2', 'LH'], attestations });
const clearanceOf = (reviewer, attestations) => ({ id: 'K1', issueId: PAY48.id, reviewer, selfApproved: false, approvedAt: '2026-11-04T10:00:00.000Z', stamp: stamp(attestations) });

const attestation = (item, checkId, by = DEV) => ({ id: `A-${checkId}`, issueId: item.id, checkId, evidence: 'Done on the call', attestedBy: by, attestedAt: '2026-11-03T10:00:00.000Z' });

const jiraItem = (item) => ({
  id: item.id,
  key: item.key,
  fields: {
    summary: `${item.key} summary`,
    issuetype: { id: '10100', name: item.type, subtask: false },
    project: { id: item.projectId, key: item.projectKey },
    components: item.components.map((name) => ({ id: '1', name })),
    labels: item.labels ?? [],
    assignee: item.assignee ? { accountId: item.assignee } : null,
    status: { statusCategory: { key: 'indeterminate' } },
    description: item.description ?? null,
  },
});

// Store functions that change something, by name: a reader such as
// approverPermissionStored is not one.
const WRITES = /^(set|add|create|update|transition|attest|approve|end|withdraw|remove|revoke|record|note|consume|mark|claim|release|enqueue)(?:[A-Z]|$)/;

const response = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

const makeWorld = () => {
  const world = {
    user: DEV,
    items: [PAY48, OPS12, SEC7],
    lessons: [L1(), L2(), LH(), L4()],
    sources: new Map(),
    proposed: [],
    versions: { 'payments-db': 2 },
    attestations: [],
    clearance: null,
    override: null,
    settings: { ...DEFAULT_SETTINGS },
    approverStored: undefined,
    appHidden: new Set(),
    // Who holds which Jira permission: account → work item ID (or 'site') → key → boolean.
    grants: {
      [DEV]: { '*': { EDIT_ISSUES: true } },
      [REV]: { '*': { EDIT_ISSUES: true } },
      [PROPOSER]: { '*': { EDIT_ISSUES: true } },
      [RELEASE_MANAGER]: { '*': { RESOLVE_ISSUES: true } },
      [PROJECT_ADMIN]: { '*': { EDIT_ISSUES: true, ADMINISTER_PROJECTS: true } },
      [JIRA_ADMIN]: { '*': { EDIT_ISSUES: true }, site: { ADMINISTER: true } },
      [VIEWER]: {},
    },
    permissionResponse: null,
    itemResponse: null,
    // The revision of each proposal (v030), and what the store answers an edit.
    revisions: new Map(),
    updateResult: true,
    // The recorded edits of each proposal (LESSON_EDITED), and what the store
    // answers a confirmation (true, 'STALE' or false).
    edits: new Map(),
    transitionResult: true,
    schemaCurrent: true,
    bulkfetchStatus: 200,
    audits: [],
    writes: [],
    calls: [],
    missing: [],
    requests: [],
    comments: [],
    logs: [],
    // Drafting with Forge LLM: the stored settings, the levels, what the
    // daily caps answer, and what was pushed to a queue.
    forgeLlmStored: {},
    levels: {},
    providerFree: true,
    aiFree: true,
    queued: [],
  };
  const visibleTo = (as, item) => (as === 'app' ? !world.appHidden.has(item.id) : !(item.hidden && world.user !== JIRA_ADMIN));
  const findItem = (ref) => world.items.find((item) => item.id === ref || item.key === ref) ?? null;
  const granted = (issueId, key) => {
    const mine = world.grants[world.user] ?? {};
    const scope = issueId ? mine[issueId] ?? mine['*'] : mine.site;
    return scope?.[key] === true;
  };
  world.jira = (as, path, options) => {
    const method = options.method ?? 'GET';
    world.requests.push({ as, method, path });
    const url = new URL(path, 'https://example.invalid');
    const body = options.body ? JSON.parse(options.body) : null;
    let match;
    if ((match = url.pathname.match(/^\/rest\/api\/3\/mypermissions$/))) {
      const issueId = url.searchParams.get('issueId');
      const key = url.searchParams.get('permissions');
      if (world.permissionResponse) return world.permissionResponse({ as, issueId, key });
      return response(200, { permissions: { [key]: { id: '1', key, havePermission: granted(issueId, key) } } });
    }
    if ((match = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/)) && method === 'POST') {
      world.comments.push({ as, issueId: decodeURIComponent(match[1]), body });
      return response(201, { id: `comment-${world.comments.length}` });
    }
    if ((match = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/)) && method === 'GET') {
      return response(200, { comments: [], total: 0 });
    }
    if ((match = url.pathname.match(/^\/rest\/api\/3\/issue\/bulkfetch$/))) {
      if (world.bulkfetchStatus !== 200) return response(world.bulkfetchStatus, {});
      const issues = body.issueIdsOrKeys.map(findItem).filter((item) => item && visibleTo(as, item)).map((item) => ({ id: item.id, key: item.key }));
      return response(200, { issues });
    }
    if ((match = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)$/))) {
      if (world.itemResponse) return world.itemResponse({ as, ref: decodeURIComponent(match[1]) });
      const item = findItem(decodeURIComponent(match[1]));
      if (!item || !visibleTo(as, item)) return response(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
      return response(200, jiraItem(item));
    }
    if ((match = url.pathname.match(/^\/rest\/api\/3\/project\/([^/]+)\/role$/))) return response(200, { Administrators: `https://example.invalid/rest/api/3/project/${match[1]}/role/10002` });
    if ((match = url.pathname.match(/^\/rest\/api\/3\/project\/[^/]+\/role\/10002$/))) return response(200, { actors: [{ actorUser: { accountId: PROJECT_ADMIN } }] });
    if (url.pathname === '/rest/api/3/project/search') return response(200, { values: [{ id: '10000', key: 'PAY', name: 'Payments', style: 'classic' }], isLast: true });
    if ((match = url.pathname.match(/^\/rest\/api\/3\/project\/(\d+)$/))) return match[1] === '10000' ? response(200, { id: '10000', key: 'PAY', name: 'Payments' }) : response(404, {});
    if ((match = url.pathname.match(/^\/rest\/api\/3\/project\/\d+\/components$/))) return response(200, [{ id: '1', name: 'payments-db' }]);
    if (url.pathname === '/rest/api/3/issuetype' || url.pathname === '/rest/api/3/status' || url.pathname === '/rest/api/3/field') return response(200, []);
    if (url.pathname === '/rest/api/3/issueLinkType') return response(200, { issueLinkTypes: [] });
    if (url.pathname === '/rest/api/3/search/jql') return response(200, { issues: [] });
    return response(404, {});
  };
  const record = (name, value) => {
    world.calls.push({ name, args: value });
    return value;
  };
  const known = new Set(['confirm', 'reject', 'retire']);
  world.store = {
    // settings
    getSettings: async () => ({ ...world.settings }),
    approverPermissionStored: async () => world.approverStored,
    incidentMarkersStored: async () => undefined,
    setSetting: async (key, value) => { world.settings[key] = value; },
    setApproverPermission: async () => {},
    setIncidentMarkers: async () => {},
    setPrivacyLevel: async () => {},
    setProjectAccess: async () => {},
    setAiAccessLevels: async () => {},
    aiSettingsStored: async () => ({}),
    projectAccessStored: async () => ({}),
    privacyLevels: async () => ({ ...world.levels }),
    forgeLlmSettingsStored: async () => ({ ...world.forgeLlmStored }),
    providerCallsOn: async () => 0,
    reserveProviderCall: async (day, limit) => record('reserveProviderCall', limit) !== undefined && world.providerFree,
    releaseProviderCall: async () => { record('releaseProviderCall', true); },
    reserveAiRequest: async (day, limit) => record('reserveAiRequest', limit) !== undefined && world.aiFree,
    releaseAiRequest: async () => { record('releaseAiRequest', true); },
    providerAuditSince: async () => [],
    defaultPrivacyLevel: async () => 'FILTERED',
    // lessons
    confirmedLessonsFor: async (components) => world.lessons.filter((candidate) => candidate.state === 'CONFIRMED' && candidate.components.some((name) => components.includes(name))),
    knowledgeVersions: async (components) => Object.fromEntries(components.map((name) => [name, world.versions[name] ?? 0])),
    getLesson: async (id) => record('getLesson', id) && (world.lessons.find((candidate) => candidate.id === id) ?? null),
    lessonsFromSource: async (issueId) => world.lessons.filter((candidate) => candidate.source?.issueId === issueId),
    lessonsConfirmedBy: async (issueId) => world.lessons.filter((candidate) => (world.sources.get(candidate.id) ?? []).some((further) => further.issueId === issueId)),
    proposedLessonsFor: async () => world.proposed,
    lessonSources: async (ids) => new Map(ids.filter((id) => world.sources.has(id)).map((id) => [id, world.sources.get(id)])),
    replacementLinks: async (ids) => new Map(ids.map((id) => [id, { predecessor: null, successor: null }])),
    groundingOf: async () => new Map(),
    declaredOf: async () => new Map(),
    pagesOf: async () => new Map(),
    revisionsOf: async (ids) => record('revisionsOf', ids) && new Map(ids.map((id) => [id, world.revisions.get(id) ?? 0])),
    linkedProjects: async () => new Map(),
    allLessons: async () => [],
    allKnowledgeVersions: async () => ({}),
    hasPendingReplacement: async () => false,
    replacedLessonId: async () => null,
    transitionLesson: async (id, action, accountId, revision) => {
      // The real store looks the action up as a property of a plain object
      // (so an array ['confirm'] reads as 'confirm') and then calls
      // transition.params: an action it does not know is a TypeError there.
      if (!known.has(String(action))) throw new TypeError('transition.params is not a function');
      record('transitionLesson', { id, action, accountId, ...(revision === null || revision === undefined ? {} : { revision }) });
      return world.transitionResult;
    },
    createProposal: async (args) => record('createProposal', args) && { created: true, id: 'L-new' },
    updateProposal: async (id, edit, revision) => record('updateProposal', { id, edit, revision }) && world.updateResult,
    addLessonSource: async (args) => record('addLessonSource', args) && { added: true, duplicate: false },
    // items
    activeAttestations: async (issueId) => world.attestations.filter((row) => row.issueId === issueId),
    activeClearance: async (issueId) => (world.clearance?.issueId === issueId ? world.clearance : null),
    attest: async (args) => record('attest', args) && { ok: true, id: 'A-new' },
    withdrawAttestation: async (args) => record('withdrawAttestation', args) && true,
    approve: async (args) => record('approve', args) && { ok: true, id: 'K-new' },
    endClearance: async (args) => record('endClearance', args) && Boolean(world.clearance),
    endClearanceById: async (args) => record('endClearanceById', args) && world.clearance?.id === args.id,
    // overrides
    latestOverride: async () => world.override,
    addOverride: async (args) => record('addOverride', args) && 'O-new',
    revokeOverride: async (id, accountId) => record('revokeOverride', { id, accountId }) && true,
    consumeOverride: async (id, transition) => record('consumeOverride', { id, transition }) && world.consumeResult !== false,
    // send-backs and sightings
    latestSendBack: async () => null,
    lastApprovedAt: async () => null,
    addSendBack: async (args) => record('addSendBack', args) && 'S-new',
    lastSightingIn: async () => null,
    recordActivity: async () => {},
    recordSighting: async () => {},
    listSightings: async () => [],
    listActivity: async () => [],
    // audit
    audit: async (entry) => { world.audits.push(entry); },
    lessonEdits: async (ids) => record('lessonEdits', ids) && new Map(ids.filter((id) => world.edits.has(id)).map((id) => [id, world.edits.get(id)])),
    auditBlocked: async ({ actor, issueId = null, lessonId = null, path, secrets, fields = [], count = 1, rationale = false }) => {
      world.audits.push({ actor, action: 'LESSON_BLOCKED', issueId, lessonId, detail: { path, kinds: secrets.map((hit) => hit.kind), fields, count, ...(rationale ? { rationale: true } : {}) } });
    },
    recentAudit: async () => [],
    auditSince: async () => [],
    aiAccessSince: async () => [],
    // schema and the rest of the admin page
    ensureSchema: async () => world.schemaCurrent,
    queueExpiryNotices: async () => false,
    listMigrations: async () => [],
    invocationsOf: async () => ({ today: 0, month: 0 }),
    listBypasses: async () => [],
    lessonRows: async () => [],
    sourceRows: async () => [],
    lastAttestationRows: async () => [],
    recentClearanceRows: async () => ({ clearances: [], total: 0 }),
    overrideRows: async () => [],
    noticeRows: async () => [],
    aiUsedOn: async () => 0,
    listGateways: async () => [],
    addGateway: async () => {},
    revokeGateway: async () => true,
    listCompanionKeys: async () => [],
    addCompanionKey: async () => ({ added: true }),
    revokeCompanionKey: async () => true,
    companionKeyById: async () => null,
    recordCompanionNonce: async () => true,
    noteCompanionUse: async () => {},
    counts: async () => ({}),
  };
  world.call = (name, args) => {
    if (WRITES.test(name)) world.writes.push(name);
    const work = world.store[name];
    if (!work) {
      world.missing.push(name);
      throw new Error(`no mock for ${name}`);
    }
    return work(...args);
  };
  world.called = (name) => world.calls.filter((entry) => entry.name === name).map((entry) => entry.args);
  return world;
};

let world;
const fresh = () => {
  world = makeWorld();
  globalThis[WORLD] = world;
  return world;
};

const context = (item, accountId) => ({ accountId, siteUrl: 'https://example.invalid', extension: item ? { issue: { id: item.id, key: item.key } } : {} });

// Calls a resolver as a person: the account comes from the context, as in
// Forge, and the in-memory Jira answers its permission questions as that
// person. A store function the world lacks fails the test instead of turning
// into an INTERNAL refusal that looks like a safe outcome.
const call = async (name, { payload = {}, item = PAY48, as = DEV, handlers = handler } = {}) => {
  world.user = as;
  const result = await handlers[name]({ payload, context: context(item, as) });
  assert.deepEqual(world.missing, [], `store functions without a mock: ${world.missing.join(', ')}`);
  return result;
};

const refused = (result, code, note = '') => {
  assert.equal(result.ok, false, `${note} expected a refusal, got ${JSON.stringify(result)}`);
  assert.equal(result.code, code, `${note} ${JSON.stringify(result)}`);
};

const EVIDENCE = 'Ran the migration with lock_timeout on the staging copy.';
// A reason the app's scanner refuses (a password assigned in text) and that
// the repository's hook does not count, so the test can be committed.
const WITH_SECRET = 'Rollback tested; db password=Hunter2abc123 rotated after.';

before(() => {
  mock.method(console, 'log', (line) => world?.logs.push(String(line)));
  mock.method(console, 'error', (line) => world?.logs.push(String(line)));
});
after(() => mock.restoreAll());

// --- The work item and the person come from the server context ---------------

test('the work item and the account come from the server context; a payload naming another work item or person changes nothing', async () => {
  fresh();
  const result = await call('attest', {
    payload: { issueId: OPS12.id, issueKey: OPS12.key, accountId: VIEWER, checkId: 'C1', evidence: EVIDENCE },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const [stored] = world.called('attest');
  assert.equal(stored.issueId, PAY48.id);
  assert.equal(stored.accountId, DEV);
  assert.equal(world.audits.at(-1).actor, DEV);
  assert.equal(world.audits.at(-1).issueId, PAY48.id);
});

test('a context without a work item is refused before Jira is asked anything', async () => {
  fresh();
  for (const name of ['getPanel', 'attest', 'approve', 'revoke', 'overrideBlock', 'addLesson', 'linkLesson', 'requestAppAccess']) {
    refused(await call(name, { item: null, payload: { checkId: 'C1', evidence: EVIDENCE, statement: 'A lesson', lessonId: 'LH', quote: 'twelve chars or more', to: 'both' } }), 'NOT_VISIBLE', name);
  }
  assert.deepEqual(world.requests, []);
  assert.deepEqual(world.writes, []);
});

test('a work item Jira hides from the person is NOT_VISIBLE for every panel resolver, and nothing is written', async () => {
  fresh();
  const names = ['getPanel', 'attest', 'withdraw', 'approve', 'sendBack', 'overrideBlock', 'revokeOverride', 'revoke', 'proposeLessons', 'addLesson', 'linkLesson', 'requestAppAccess'];
  for (const name of names) {
    refused(await call(name, { item: SEC7, payload: { checkId: 'C7', evidence: EVIDENCE, reason: 'A reason long enough', statement: 'A lesson', lessonId: 'L1', quote: 'twelve chars or more', to: 'both' } }), 'NOT_VISIBLE', name);
  }
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
});

test('a person who may see but not edit the work item cannot attest, withdraw, propose, write or link; approving, sending back and revoking need the rule', async () => {
  fresh();
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  world.clearance = clearanceOf(REV);
  for (const name of ['attest', 'withdraw', 'revokeOverride', 'overrideBlock', 'proposeLessons', 'addLesson', 'linkLesson', 'requestAppAccess']) {
    refused(await call(name, { as: VIEWER, payload: { checkId: 'C1', evidence: EVIDENCE, reason: 'A reason long enough', statement: 'A lesson', lessonId: 'LH', quote: 'twelve chars or more', to: 'both' } }), 'NOT_ALLOWED', name);
  }
  for (const name of ['approve', 'sendBack', 'revoke']) {
    refused(await call(name, { as: VIEWER, payload: { reason: 'A reason long enough' } }), 'NOT_APPROVER', name);
  }
  // A lesson is decided under the permission on its incident.
  for (const name of ['decideLesson', 'updateLesson', 'replaceLesson']) {
    refused(await call(name, { as: VIEWER, item: OPS12, payload: { lessonId: 'L1', action: 'retire', title: 'T', statement: 'S', components: ['payments-db'], checks: [] } }), 'NOT_ALLOWED', name);
  }
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
});

// --- The permission lookup fails closed --------------------------------------

test('a permission answer that is an error, empty, without the flag or false never grants; a thrown one is INTERNAL and writes nothing', async () => {
  fresh();
  const answers = [
    ['500', () => response(500, {})],
    ['empty body', () => response(200, {})],
    ['no flag', ({ key }) => response(200, { permissions: { [key]: { key } } })],
    ['false', ({ key }) => response(200, { permissions: { [key]: { key, havePermission: false } } })],
    ['another key', ({ key }) => response(200, { permissions: { BROWSE_PROJECTS: { key: 'BROWSE_PROJECTS', havePermission: true }, [key]: undefined } })],
  ];
  for (const [note, answer] of answers) {
    world.permissionResponse = answer;
    refused(await call('attest', { payload: { checkId: 'C1', evidence: EVIDENCE } }), 'NOT_ALLOWED', note);
    refused(await call('approve', { as: REV }), 'NOT_APPROVER', note);
    refused(await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: 'A reason long enough' } }), 'NOT_ALLOWED', note);
  }
  world.permissionResponse = () => { throw new Error('socket hang up'); };
  refused(await call('attest', { payload: { checkId: 'C1', evidence: EVIDENCE } }), 'INTERNAL');
  refused(await call('approve', { as: REV }), 'INTERNAL');
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
});

test('a permission flag that is not the boolean true does not grant', async () => {
  fresh();
  world.permissionResponse = ({ key }) => response(200, { permissions: { [key]: { key, havePermission: 'false' } } });
  refused(await call('attest', { payload: { checkId: 'C1', evidence: EVIDENCE } }), 'NOT_ALLOWED');
  assert.deepEqual(world.writes, []);
});

test('Jira failing to read the work item fails closed as INTERNAL for every write, and nothing is stored', async () => {
  fresh();
  world.itemResponse = () => response(500, {});
  for (const name of ['attest', 'approve', 'sendBack', 'overrideBlock', 'revoke', 'addLesson', 'proposeLessons']) {
    refused(await call(name, { as: PROJECT_ADMIN, payload: { checkId: 'C1', evidence: EVIDENCE, reason: 'A reason long enough', statement: 'A lesson' } }), 'INTERNAL', name);
  }
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
});

// --- Who may approve (decision S3) ------------------------------------------

test('the approver rule is the stored permission, asked of Jira as the person; the payload cannot name another, and an editor without it is refused', async () => {
  fresh();
  world.approverStored = 'RESOLVE_ISSUES';
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  const result = await call('approve', { as: REV, payload: { permission: 'EDIT_ISSUES', permissions: 'EDIT_ISSUES' } });
  refused(result, 'NOT_APPROVER');
  assert.match(result.message, /only people with the Jira permission Resolve issues on the work item may approve PAY-48/);
  const asked = world.requests.filter((request) => request.path.includes('/mypermissions')).map((request) => new URL(request.path, 'https://example.invalid').searchParams.get('permissions'));
  assert.deepEqual(asked, ['RESOLVE_ISSUES']);
  refused(await call('sendBack', { as: REV, payload: { reason: 'The rollback plan is missing a step.' } }), 'NOT_APPROVER');
  assert.deepEqual(world.writes, []);
  // The panel tells the editor so, without asking twice.
  const panel = await call('getPanel', { as: REV });
  assert.deepEqual(panel.review, { allowed: false, restricted: true, rule: 'people with the Jira permission Resolve issues on the work item' });
  // A release manager who may resolve but not edit approves.
  const approved = await call('approve', { as: RELEASE_MANAGER });
  assert.equal(approved.ok, true, JSON.stringify(approved));
  assert.equal(world.called('approve')[0].reviewer, RELEASE_MANAGER);
  assert.equal(world.called('approve')[0].selfApproved, false);
});

test('an approver rule that cannot be read falls back to Administer projects: an editor who may resolve is refused', async () => {
  fresh();
  world.approverStored = UNREADABLE;
  world.grants[REV] = { '*': { EDIT_ISSUES: true, RESOLVE_ISSUES: true } };
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  refused(await call('approve', { as: REV }), 'NOT_APPROVER');
  const asked = world.requests.filter((request) => request.path.includes('/mypermissions')).map((request) => new URL(request.path, 'https://example.invalid').searchParams.get('permissions'));
  assert.deepEqual(asked, ['ADMINISTER_PROJECTS']);
  assert.deepEqual(world.writes, []);
  const approved = await call('approve', { as: PROJECT_ADMIN });
  assert.equal(approved.ok, true, JSON.stringify(approved));
});

test('Revoke approval can be pressed by anyone who may approve, as the README promises, and by nobody else', async () => {
  fresh();
  world.approverStored = 'RESOLVE_ISSUES';
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  world.clearance = clearanceOf(RELEASE_MANAGER);
  // An editor without the chosen permission may not approve, so may not revoke.
  const editor = await call('revoke', { as: REV });
  refused(editor, 'NOT_APPROVER');
  assert.match(editor.message, /only people with the Jira permission Resolve issues on the work item may approve PAY-48, send it back or revoke its approval/);
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  // The release manager who may resolve but not edit revokes.
  const result = await call('revoke', { as: RELEASE_MANAGER });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(world.called('endClearance'), [{ issueId: PAY48.id, reason: 'REVOKED', accountId: RELEASE_MANAGER }]);
  const entry = world.audits.at(-1);
  assert.equal(entry.action, 'CLEARANCE_REVOKED');
  assert.equal(entry.actor, RELEASE_MANAGER);
  assert.deepEqual(entry.detail.versions, { 'payments-db': 2 });
  assert.match(entry.detail.stamp, /^[0-9a-f]{12}$/);
  // With the default rule, any editor revokes; a person who may not edit does not.
  fresh();
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  world.clearance = clearanceOf(REV);
  refused(await call('revoke', { as: RELEASE_MANAGER }), 'NOT_APPROVER');
  assert.equal((await call('revoke', { as: REV })).ok, true);
});

test('the assignee does not revoke the approval of their own work item unless self-approval is allowed, as they do not approve it', async () => {
  fresh();
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  world.clearance = clearanceOf(REV);
  const refusal = await call('revoke');
  refused(refusal, 'SELF_APPROVAL_NOT_ALLOWED');
  assert.match(refusal.message, /You are the assignee\. Another person who may approve revokes the approval/);
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  world.settings.allowSelfApproval = 'true';
  refused(await call('revoke'), 'SELF_APPROVAL_NOT_ALLOWED', 'a switch stored as anything but true is off');
  world.settings.allowSelfApproval = true;
  const revoked = await call('revoke');
  assert.equal(revoked.ok, true, JSON.stringify(revoked));
  assert.equal(world.audits.at(-1).action, 'CLEARANCE_REVOKED');
  // Nothing left to revoke.
  world.clearance = null;
  refused(await call('revoke'), 'NO_APPROVAL');
});

// --- The assignee rule and the self-approval switch (decision O) ------------

test('the assignee cannot approve, send back or override their own work item unless the switch is on, and the switch is recorded in the audit log', async () => {
  fresh();
  world.grants[DEV]['*'].ADMINISTER_PROJECTS = true;
  world.settings.allowProjectAdminOverride = true;
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  refused(await call('approve'), 'SELF_APPROVAL_NOT_ALLOWED');
  refused(await call('sendBack', { payload: { reason: 'The rollback plan is missing a step.' } }), 'SELF_APPROVAL_NOT_ALLOWED');
  world.attestations = [];
  refused(await call('overrideBlock', { payload: { reason: 'Hotfix reviewed on the call.' } }), 'SELF_APPROVAL_NOT_ALLOWED');
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  world.settings.allowSelfApproval = true;
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  const approved = await call('approve');
  assert.equal(approved.ok, true, JSON.stringify(approved));
  assert.equal(world.called('approve')[0].selfApproved, true);
  assert.equal(world.audits.at(-1).action, 'CLEARANCE_APPROVED');
  assert.equal(world.audits.at(-1).detail.selfApproved, true);
});

test('a self-approval switch stored as anything but true counts as off for approving, as it does for the panel and for overrides', async () => {
  fresh();
  world.settings.allowSelfApproval = 'false';
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  refused(await call('approve'), 'SELF_APPROVAL_NOT_ALLOWED');
  refused(await call('sendBack', { payload: { reason: 'The rollback plan is missing a step.' } }), 'SELF_APPROVAL_NOT_ALLOWED');
  assert.deepEqual(world.writes, []);
});

test('an unassigned work item is approved by anyone the rule allows, and the approval is not marked as self-approved', async () => {
  fresh();
  world.items = [{ ...PAY48, assignee: null }, OPS12, SEC7];
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  const approved = await call('approve');
  assert.equal(approved.ok, true, JSON.stringify(approved));
  assert.equal(world.called('approve')[0].selfApproved, false);
  assert.equal(world.audits.at(-1).detail.selfApproved, false);
});

// --- The proposer does not confirm (decision O) -----------------------------

test('the proposer cannot confirm their own lesson, may reject it, and with the switch on the confirmation is marked', async () => {
  fresh();
  world.lessons.push(LP());
  refused(await call('decideLesson', { as: PROPOSER, item: OPS12, payload: { lessonId: 'LP', action: 'confirm', revision: 0 } }), 'SELF_CONFIRMATION_NOT_ALLOWED');
  assert.deepEqual(world.called('transitionLesson'), []);
  const rejected = await call('decideLesson', { as: PROPOSER, item: OPS12, payload: { lessonId: 'LP', action: 'reject' } });
  assert.equal(rejected.ok, true, JSON.stringify(rejected));
  assert.deepEqual(world.called('transitionLesson'), [{ id: 'LP', action: 'reject', accountId: PROPOSER }]);
  assert.equal(world.audits.at(-1).action, 'LESSON_REJECTED');
  assert.equal('selfConfirmed' in world.audits.at(-1).detail, false);
  world.settings.allowSelfApproval = true;
  const confirmed = await call('decideLesson', { as: PROPOSER, item: OPS12, payload: { lessonId: 'LP', action: 'confirm', revision: 0 } });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  assert.equal(world.audits.at(-1).action, 'LESSON_CONFIRMED');
  assert.equal(world.audits.at(-1).detail.selfConfirmed, true);
  // Another person confirms without the switch, and the entry carries no mark.
  world.settings.allowSelfApproval = false;
  const byAnother = await call('decideLesson', { as: DEV, item: OPS12, payload: { lessonId: 'LP', action: 'confirm', revision: 0 } });
  assert.equal(byAnother.ok, true, JSON.stringify(byAnother));
  assert.equal('selfConfirmed' in world.audits.at(-1).detail, false);
});

test('a proposal with no known proposer is confirmed by anyone who may edit the incident, by the incident and not by the panel they stand in', async () => {
  fresh();
  world.lessons.push({ ...LP(), proposedBy: null });
  // Confirmed from the panel of another work item: the permission is on the incident.
  const confirmed = await call('decideLesson', { as: DEV, item: PAY48, payload: { lessonId: 'LP', action: 'confirm', revision: 0 } });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  const edits = world.requests.filter((request) => request.path.includes('/mypermissions')).map((request) => new URL(request.path, 'https://example.invalid').searchParams.get('issueId'));
  assert.deepEqual(edits, [OPS12.id]);
});

test('deciding a lesson checks visibility and Edit issues on the incident it came from, and a lesson ID of another type is not looked up', async () => {
  fresh();
  world.lessons.push(LP());
  world.grants[DEV] = { [PAY48.id]: { EDIT_ISSUES: true }, [OPS12.id]: { EDIT_ISSUES: false } };
  refused(await call('decideLesson', { item: PAY48, payload: { lessonId: 'LP', action: 'confirm' } }), 'NOT_ALLOWED');
  refused(await call('decideLesson', { item: PAY48, payload: { lessonId: 'LH', action: 'retire' } }), 'NOT_VISIBLE');
  for (const lessonId of [42, ['LP'], { id: 'LP' }, { value: 'LP' }, null, undefined]) {
    refused(await call('decideLesson', { item: OPS12, payload: { lessonId, action: 'confirm' } }), 'LESSON_NOT_FOUND', JSON.stringify(lessonId));
  }
  assert.deepEqual(world.called('getLesson'), ['LP', 'LH']);
  assert.deepEqual(world.writes, []);
});

test('a decision that is not confirm, reject or retire is refused as INVALID_INPUT, prototype property names included', async () => {
  fresh();
  world.lessons.push(LP());
  for (const action of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    refused(await call('decideLesson', { item: OPS12, payload: { lessonId: 'LP', action } }), 'INVALID_INPUT', action);
  }
  assert.deepEqual(world.called('getLesson'), []);
});

test('a decision wrapped in an array is refused; it is not a confirmation that skips the self-confirmation rule and the expiry notice', async () => {
  fresh();
  world.lessons.push(LP());
  refused(await call('decideLesson', { as: PROPOSER, item: OPS12, payload: { lessonId: 'LP', action: ['confirm'] } }), 'INVALID_INPUT');
  assert.deepEqual(world.called('getLesson'), []);
  assert.deepEqual(world.called('transitionLesson'), []);
});

test('unknown decisions that are not prototype names are refused before the lesson is read', async () => {
  fresh();
  world.lessons.push(LP());
  for (const action of ['approve', 'CONFIRM', '', 7, { value: 'confirm' }]) {
    refused(await call('decideLesson', { item: OPS12, payload: { lessonId: 'LP', action } }), 'INVALID_INPUT', JSON.stringify(action));
  }
  assert.deepEqual(world.called('getLesson'), []);
  assert.deepEqual(world.writes, []);
});

// --- Override by a project admin (decision T) --------------------------------

test('an override needs the switch, then Administer Projects asked of Jira as the person, before the reason is even read', async () => {
  fresh();
  refused(await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: 'Hotfix reviewed on the call.' } }), 'OVERRIDE_DISABLED');
  world.settings.allowProjectAdminOverride = true;
  // An editor who is not a project admin, with a reason that would also be refused: the role comes first.
  refused(await call('overrideBlock', { as: REV, payload: { reason: 'short' } }), 'NOT_PROJECT_ADMIN');
  for (const answer of [() => response(500, {}), () => response(200, {}), ({ key }) => response(200, { permissions: { [key]: { havePermission: false } } })]) {
    world.permissionResponse = ({ key, ...rest }) => (key === 'ADMINISTER_PROJECTS' ? answer({ key, ...rest }) : response(200, { permissions: { [key]: { havePermission: true } } }));
    refused(await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: 'Hotfix reviewed on the call.' } }), 'NOT_PROJECT_ADMIN');
  }
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.comments, []);
  assert.deepEqual(world.audits, []);
});

test('the override reason is a string of 10 to 2000 characters, kept as typed; the grant names the person from the context', async () => {
  fresh();
  world.settings.allowProjectAdminOverride = true;
  for (const reason of ['', 'too short', 'x'.repeat(9), '  nine ch  ', 'x'.repeat(2001), ['Hotfix reviewed on the call.'], { value: 'Hotfix reviewed on the call.' }, 42, null]) {
    refused(await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason } }), 'INVALID_INPUT', JSON.stringify(reason));
  }
  assert.deepEqual(world.writes, []);
  const granted = await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: ' x'.repeat(1000), grantedBy: VIEWER } });
  assert.equal(granted.ok, true, JSON.stringify(granted));
  const [override] = world.called('addOverride');
  assert.equal(override.reason.length, 1999, 'ends trimmed, the rest as typed');
  assert.equal(override.grantedBy, PROJECT_ADMIN);
  assert.equal(override.issueId, PAY48.id);
  assert.equal(override.code, CODES.CHECKS_OPEN);
  assert.deepEqual(override.versions, { 'payments-db': 2 });
  assert.equal(world.comments[0].as, 'user', 'the comment is posted as the administrator');
  assert.equal(world.audits.at(-1).action, 'OVERRIDE_GRANTED');
  assert.equal(world.audits.at(-1).actor, PROJECT_ADMIN);
  // The ten-character bound: exactly ten passes.
  fresh();
  world.settings.allowProjectAdminOverride = true;
  const ten = await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: 'x'.repeat(10) } });
  assert.equal(ten.ok, true, JSON.stringify(ten));
});

test('an override is refused while one stands, on a work item that passes, and never on a block the gate cannot read', async () => {
  fresh();
  world.settings.allowProjectAdminOverride = true;
  world.override = { id: 'O1', issueId: PAY48.id, grantedBy: PROJECT_ADMIN, reason: 'Hotfix', code: CODES.CHECKS_OPEN, versions: { 'payments-db': 2 }, grantedAt: new Date(Date.now() - 3600000).toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(), consumedAt: null, revokedAt: null };
  refused(await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: 'Hotfix reviewed on the call.' } }), 'OVERRIDE_STANDING');
  world.override = null;
  world.items = [{ ...PAY48, components: [] }, OPS12, SEC7];
  refused(await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: 'Hotfix reviewed on the call.' } }), 'NOT_BLOCKED');
  // The app cannot read the work item: the person's own read still works, the gate's would not.
  world.items = [PAY48, OPS12, SEC7];
  world.appHidden.add(PAY48.id);
  const panel = await call('getPanel', { as: PROJECT_ADMIN });
  assert.equal(panel.item.appCanRead, false);
  assert.equal(panel.item.viewerCanEdit, true);
  assert.deepEqual(world.writes, []);
});

test('an override reason with a secret is refused and audited by kind only; nothing is granted, posted or quoted', async () => {
  fresh();
  world.settings.allowProjectAdminOverride = true;
  refused(await call('overrideBlock', { as: PROJECT_ADMIN, payload: { reason: WITH_SECRET } }), 'SECRET_FOUND');
  assert.deepEqual(world.called('addOverride'), []);
  assert.deepEqual(world.comments, []);
  assert.equal(world.audits.length, 1);
  assert.equal(world.audits[0].action, 'LESSON_BLOCKED');
  assert.deepEqual(world.audits[0].detail, { path: 'override', kinds: ['PASSWORD_ASSIGNMENT'], fields: ['reason'], count: 1 });
  assert.doesNotMatch(JSON.stringify([world.audits, world.logs]), /Hunter2/);
});

test('revoking an override needs Administer Projects; an editor cannot, and nothing stands to revoke without one', async () => {
  fresh();
  world.override = { id: 'O1', issueId: PAY48.id, grantedBy: PROJECT_ADMIN, reason: 'Hotfix', code: CODES.CHECKS_OPEN, versions: { 'payments-db': 2 }, grantedAt: new Date(Date.now() - 3600000).toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(), consumedAt: null, revokedAt: null };
  refused(await call('revokeOverride', { as: REV }), 'NOT_PROJECT_ADMIN');
  assert.deepEqual(world.writes, []);
  const revoked = await call('revokeOverride', { as: PROJECT_ADMIN });
  assert.equal(revoked.ok, true, JSON.stringify(revoked));
  assert.deepEqual(world.called('revokeOverride'), [{ id: 'O1', accountId: PROJECT_ADMIN }]);
  world.override = null;
  refused(await call('revokeOverride', { as: PROJECT_ADMIN }), 'NO_OVERRIDE');
});

test('the gate uses an override up exactly once: when another transition used it first, this one is blocked by the block it overrode', async () => {
  fresh();
  world.override = { id: 'O1', issueId: PAY48.id, grantedBy: PROJECT_ADMIN, reason: 'Hotfix', code: CODES.CHECKS_OPEN, versions: { 'payments-db': 2 }, grantedAt: new Date(Date.now() - 3600000).toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(), consumedAt: null, revokedAt: null };
  const event = { issue: { id: PAY48.id, key: PAY48.key }, transition: { from: { id: '1' }, to: { id: '2' } } };
  world.consumeResult = false;
  const lost = await gate(event);
  assert.equal(lost.result, false);
  assert.match(lost.errorMessage, /^Lessonlock: CHECKS_OPEN\. The override of this block was just used by another transition/);
  assert.equal(world.audits.some((entry) => entry.action === 'OVERRIDE_USED'), false);
  world.consumeResult = true;
  const through = await gate(event);
  assert.deepEqual(through, { result: true });
  assert.deepEqual(world.called('consumeOverride').map((entry) => entry.id), ['O1', 'O1']);
  const used = world.audits.find((entry) => entry.action === 'OVERRIDE_USED');
  assert.equal(used.actor, null);
  assert.deepEqual(used.detail, { key: 'PAY-48', code: 'CHECKS_OPEN', from: '1', to: '2' });
});

test('the panel asks whether the viewer administers the project only when overrides are on and the work item is blocked', async () => {
  fresh();
  let panel = await call('getPanel', { as: PROJECT_ADMIN });
  assert.equal(panel.viewerIsProjectAdmin, false);
  assert.equal(world.requests.some((request) => request.path.includes('ADMINISTER_PROJECTS')), false);
  world.settings.allowProjectAdminOverride = true;
  panel = await call('getPanel', { as: PROJECT_ADMIN });
  assert.equal(panel.viewerIsProjectAdmin, true);
  assert.equal(panel.settings.allowProjectAdminOverride, true);
  world.requests = [];
  world.items = [{ ...PAY48, components: [] }, OPS12, SEC7];
  panel = await call('getPanel', { as: PROJECT_ADMIN });
  assert.equal(panel.evaluation.gate.pass, true);
  assert.equal(panel.viewerIsProjectAdmin, false);
  assert.equal(world.requests.some((request) => request.path.includes('ADMINISTER_PROJECTS')), false, 'a passing work item asks nothing');
});

// --- Visibility of other incidents -------------------------------------------

test('the panel hides the key, the quote and the root cause of an incident the viewer cannot see, counts it, and names nothing of it', async () => {
  fresh();
  // PAY-48 confirms LH as a further incident; a proposal on SEC-7 and one on OPS-12 name its component.
  world.sources = new Map([['LH', [{ issueId: PAY48.id, issueKey: PAY48.key, excerpt: 'A quote in PAY-48 itself.', addedAt: '2026-11-05T10:00:00.000Z' }]]]);
  world.proposed = [
    { id: 'P-ops', title: 'A proposal written on OPS-12.', sourceId: OPS12.id, sourceKey: OPS12.key, projectId: OPS12.projectId, component: 'payments-db' },
    { id: 'P-sec', title: 'A proposal written on SEC-7, unconfirmed.', sourceId: SEC7.id, sourceKey: SEC7.key, projectId: SEC7.projectId, component: 'payments-db' },
  ];
  const panel = await call('getPanel');
  assert.equal(panel.ok, true, JSON.stringify(panel));
  const [linked] = panel.linked;
  assert.equal(linked.id, 'LH');
  assert.deepEqual(linked.source, { field: 'description', issueKey: null, excerpt: null, hidden: true });
  assert.equal(linked.rationale, null);
  assert.deepEqual(panel.provenance.LH.sources.map((entry) => [entry.issueKey, entry.quote, entry.hidden ?? false]), [[null, null, true], ['PAY-48', 'A quote in PAY-48 itself.', false]]);
  assert.equal(panel.provenance.LH.hidden, 1);
  assert.equal(panel.provenance.LH.incidents, 2);
  assert.deepEqual(panel.provenance.L1.sources.map((entry) => entry.issueKey), ['OPS-12']);
  assert.deepEqual(panel.pending, [{ component: 'payments-db', count: 2, lessons: [{ id: 'P-ops', title: 'A proposal written on OPS-12.', sourceKey: 'OPS-12' }], hidden: 1 }]);
  const text = JSON.stringify(panel);
  assert.doesNotMatch(text, /SEC-7|taken from SEC-7|root cause written on SEC-7|unconfirmed/);
  // The viewer still sees the lesson itself: it applies to this work item's component.
  assert.ok(panel.evaluation.lessons.some((applied) => applied.id === 'LH'));
});

test('when the visibility check itself fails, every other incident is hidden rather than shown by mistake', async () => {
  fresh();
  world.sources = new Map([['LH', [{ issueId: PAY48.id, issueKey: PAY48.key, excerpt: 'A quote in PAY-48 itself.', addedAt: '2026-11-05T10:00:00.000Z' }]]]);
  world.bulkfetchStatus = 500;
  const panel = await call('getPanel');
  assert.equal(panel.ok, true, JSON.stringify(panel));
  assert.deepEqual(panel.provenance.L1.sources.map((entry) => entry.hidden ?? false), [true]);
  assert.equal(panel.linked[0].source.hidden, true);
  // The work item itself stays visible to its own viewer.
  assert.deepEqual(panel.provenance.LH.sources.map((entry) => entry.hidden ?? false), [true, false]);
});

test('an incident the viewer cannot see is also hidden from Link an existing lesson, while a visible one is offered', async () => {
  fresh();
  world.settings.lessonScope = 'project';
  // From the panel of OPS-12 (an incident): LH is learned elsewhere and shares the component, but SEC-7 is hidden.
  const hidden = await call('getPanel', { item: OPS12 });
  assert.equal(hidden.ok, true, JSON.stringify(hidden));
  assert.deepEqual(hidden.elsewhere, []);
  // Seen by a Jira admin, who can browse SEC-7 in this world, it is offered by title only.
  const seen = await call('getPanel', { item: OPS12, as: JIRA_ADMIN });
  assert.deepEqual(seen.elsewhere, [{ id: 'LH', title: 'Rotate the signing key after an exposure.' }]);
});

test('the panel sends no account ID it does not show', async () => {
  fresh();
  world.sources = new Map([['LH', [{ issueId: PAY48.id, issueKey: PAY48.key, excerpt: 'A quote in PAY-48 itself.', addedAt: '2026-11-05T10:00:00.000Z' }]]]);
  world.attestations = [attestation(PAY48, 'C1')];
  const panel = await call('getPanel');
  const shown = [/^sourced\.\d+\.proposedBy$/, /^linked\.\d+\.proposedBy$/, /^reviewer$/, /^override\.grantedBy$/, /^sentBack\.reviewer$/, /^evaluation\.lessons\.\d+\.checks\.\d+\.attestation\.attestedBy$/];
  const found = [];
  const walk = (value, path) => {
    if (typeof value === 'string') {
      if (ACCOUNT_MARK.test(value) && !shown.some((pattern) => pattern.test(path))) found.push(path);
      ACCOUNT_MARK.lastIndex = 0;
    } else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) walk(inner, path ? `${path}.${key}` : key);
    }
  };
  walk(panel, '');
  assert.deepEqual(found, []);
});

test('no account ID reaches an audit detail or a log line through a review, a request for access or a refusal', async () => {
  fresh();
  world.appHidden.add(PAY48.id);
  const asked = await call('requestAppAccess', { payload: { to: 'both' } });
  assert.deepEqual(asked, { ok: true, to: 'both', mentioned: 1, ms: asked.ms });
  assert.match(JSON.stringify(world.comments[0].body), new RegExp(PROJECT_ADMIN), 'the mention goes to Jira, as the UI needs');
  world.appHidden.clear();
  await call('attest', { payload: { checkId: 'C1', evidence: EVIDENCE } });
  await call('attest', { payload: { checkId: 'C7', evidence: EVIDENCE } });
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  await call('approve', { as: REV });
  world.clearance = { id: 'K-new', issueId: PAY48.id, reviewer: REV, selfApproved: false, approvedAt: '2026-11-04T10:00:00.000Z', stamp: world.called('approve')[0].stamp };
  await call('revoke', { as: REV });
  refused(await call('approve', { as: VIEWER }), 'NOT_APPROVER');
  refused(await call('attest', { payload: { checkId: 'C1', evidence: WITH_SECRET } }), 'SECRET_FOUND');
  assert.ok(world.audits.length >= 6);
  assert.doesNotMatch(JSON.stringify(world.audits.map((entry) => entry.detail)), ACCOUNT_MARK);
  assert.doesNotMatch(world.logs.join('\n'), ACCOUNT_MARK);
  // The actor column is the only place an account stands.
  assert.ok(world.audits.every((entry) => entry.actor === DEV || entry.actor === REV));
});

test('a request for access goes only to recipients the app knows, never by a prototype name, and not when the app can read', async () => {
  fresh();
  world.appHidden.add(PAY48.id);
  for (const to of ['constructor', 'toString', '__proto__', ['project'], { value: 'project' }, 'everyone', '', null]) {
    refused(await call('requestAppAccess', { payload: { to } }), 'INVALID_INPUT', JSON.stringify(to));
  }
  world.appHidden.clear();
  refused(await call('requestAppAccess', { payload: { to: 'project' } }), 'APP_CAN_READ');
  assert.deepEqual(world.comments, []);
  assert.deepEqual(world.audits, []);
});

// --- Admin-only resolvers ----------------------------------------------------

// A payload that names every field an admin resolver might read, with values
// that would be accepted from an administrator.
const ADMIN_PAYLOAD = {
  value: true, admin: true, isAdmin: true, accountId: JIRA_ADMIN, level: 'OPEN', projectId: '10000', permission: 'RESOLVE_ISSUES', scope: 'project',
  kind: 'audit', days: 7, setting: 'aiEnabled', row: 'external', variant: 'full', reset: true, publicKey: 'A'.repeat(43), name: 'gateway',
  model: 'local-model', input: 1, output: 1, componentId: '1', keyId: 'k'.repeat(32), gatewayId: 'g', label: 'workspace', types: ['Incident'], labels: [],
};

test('every admin resolver refuses a person who is not a Jira administrator, a project administrator included, and writes and audits nothing', async () => {
  fresh();
  const names = Object.keys(adminHandler);
  assert.ok(names.length >= 27, `admin resolvers found: ${names.length}`);
  for (const as of [PROJECT_ADMIN, DEV, VIEWER]) {
    for (const name of names) {
      refused(await call(name, { as, payload: ADMIN_PAYLOAD, handlers: adminHandler }), 'NOT_ADMIN', `${name} as ${as}`);
    }
  }
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  assert.deepEqual(world.calls, []);
  // Only the one question was asked of Jira per call: global ADMINISTER, as the person.
  const paths = [...new Set(world.requests.map((request) => `${request.as} ${request.path}`))];
  assert.deepEqual(paths, ['user /rest/api/3/mypermissions?permissions=ADMINISTER']);
});

test('the admin check fails closed when Jira answers an error, a partial body or throws', async () => {
  fresh();
  for (const answer of [() => response(500, {}), () => response(200, {}), () => response(200, { permissions: { ADMINISTER: { key: 'ADMINISTER' } } }), () => response(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: true } } })]) {
    world.permissionResponse = answer;
    refused(await call('setSelfApproval', { as: JIRA_ADMIN, payload: { value: true }, handlers: adminHandler }), 'NOT_ADMIN');
  }
  world.permissionResponse = () => { throw new Error('socket hang up'); };
  refused(await call('setSelfApproval', { as: JIRA_ADMIN, payload: { value: true }, handlers: adminHandler }), 'INTERNAL');
  assert.deepEqual(world.writes, []);
  assert.equal(world.settings.allowSelfApproval, false);
});

test('an administrator\'s payloads are validated: prototype names, other types and unknown values are refused and the switches never turn on by accident', async () => {
  fresh();
  const admin = (name, payload) => call(name, { as: JIRA_ADMIN, payload, handlers: adminHandler });
  for (const permission of ['constructor', 'BROWSE_PROJECTS', 'ADMINISTER', ['RESOLVE_ISSUES'], { value: 'RESOLVE_ISSUES' }]) {
    refused(await admin('setApproverPermission', { permission }), 'INVALID_INPUT', JSON.stringify(permission));
  }
  for (const scope of ['constructor', 'everywhere', ['project'], 1]) refused(await admin('setLessonScope', { scope }), 'INVALID_INPUT', JSON.stringify(scope));
  for (const value of ['true', 1, 'on', ['true'], { value: true }]) {
    refused(await admin('setGateSubtasks', { value }), 'INVALID_INPUT', JSON.stringify(value));
    refused(await admin('setDetectBypasses', { value }), 'INVALID_INPUT', JSON.stringify(value));
    // The two older switches take anything, but only the boolean true turns them on.
    assert.deepEqual(await admin('setSelfApproval', { value }).then(({ value: stored }) => stored), false, JSON.stringify(value));
    assert.deepEqual(await admin('setProjectAdminOverride', { value }).then(({ value: stored }) => stored), false, JSON.stringify(value));
  }
  assert.equal(world.settings.allowSelfApproval, false);
  assert.equal(world.settings.allowProjectAdminOverride, false);
  for (const level of ['constructor', 'open', 'PUBLIC', 'toString', { value: 'OPEN' }]) refused(await admin('setPrivacyLevel', { projectId: '10000', level }), 'INVALID_INPUT', JSON.stringify(level));
  for (const projectId of ['10000 OR 1=1', 'PAY', 10000, '', '1'.repeat(19), '../10000']) {
    refused(await admin('setPrivacyLevel', { projectId, level: 'OPEN' }), 'PROJECT_NOT_FOUND', JSON.stringify(projectId));
  }
  assert.equal(world.requests.some((request) => request.path.includes('/rest/api/3/project/')), false, 'a project ID that is not digits is not sent to Jira');
  refused(await admin('setAiControl', { setting: 'constructor', value: true }), 'INVALID_INPUT');
  refused(await admin('setAiControl', { setting: 'allowSelfApproval', value: true }), 'INVALID_INPUT', 'only AI controls through this door');
  refused(await admin('exportData', { kind: 'constructor' }), 'INVALID_INPUT');
  refused(await admin('exportData', { kind: 'audit', days: 8 }), 'INVALID_INPUT');
  refused(await admin('exportData', { kind: 'audit', days: '7; DROP' }), 'INVALID_INPUT');
  refused(await admin('addGateway', { name: 'gateway', kind: 'constructor', publicKey: 'A'.repeat(43) }), 'INVALID_INPUT');
  assert.deepEqual(world.writes.filter((name) => name !== 'setSetting'), []);
});

test('a privacy level is one of the three words, not a list holding one', async () => {
  fresh();
  const admin = (name, payload) => call(name, { as: JIRA_ADMIN, payload, handlers: adminHandler });
  refused(await admin('setPrivacyLevel', { projectId: '10000', level: ['OPEN'] }), 'INVALID_INPUT');
  refused(await admin('setDefaultPrivacyLevel', { level: ['SEALED'] }), 'INVALID_INPUT');
  assert.deepEqual(world.writes, []);
});

test('a model price cannot be set under a name Object\'s prototype already has: the row would read as present or set the prototype', async () => {
  fresh();
  const admin = (name, payload) => call(name, { as: JIRA_ADMIN, payload, handlers: adminHandler });
  // The key is the name in lower case, so only the lower-case prototype names collide.
  for (const model of ['constructor', '__proto__', ' Constructor ', '__PROTO__']) {
    refused(await admin('setAiPrice', { model, input: 1, output: 2 }), 'INVALID_INPUT', model);
  }
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.settings.aiPrices, {});
  const priced = await admin('setAiPrice', { model: 'local-model', input: 1, output: 2 });
  assert.equal(priced.ok, true, JSON.stringify(priced));
  // A name that only looks like a prototype property is an ordinary row.
  const spelled = await admin('setAiPrice', { model: 'toString', input: 3, output: 4 });
  assert.equal(spelled.ok, true, JSON.stringify(spelled));
  assert.deepEqual(world.settings.aiPrices, { 'local-model': { model: 'local-model', input: 1, output: 2 }, tostring: { model: 'toString', input: 3, output: 4 } });
  assert.deepEqual(Object.getPrototypeOf(world.settings.aiPrices), Object.prototype);
});

test('removing a model price that is not an own row of the table is refused, prototype names included, and the table is not rewritten', async () => {
  fresh();
  const admin = (name, payload) => call(name, { as: JIRA_ADMIN, payload, handlers: adminHandler });
  world.settings.aiPrices = { 'local-model': { model: 'local-model', input: 1, output: 2 } };
  for (const model of ['constructor', '__proto__', 'toString', 'other-model', '', null, ['local-model']]) {
    refused(await admin('removeAiPrice', { model }), 'INVALID_INPUT', JSON.stringify(model));
  }
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  const removed = await admin('removeAiPrice', { model: 'LOCAL-MODEL' });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.deepEqual(world.settings.aiPrices, {});
});

// --- Input at the boundary of the panel ----------------------------------------

test('evidence is 3 to 2000 characters of plain text on an attestation check that applies right now; nothing else is stored', async () => {
  fresh();
  for (const evidence of ['', 'ok', '  ok  ', 'x'.repeat(LIMITS.evidence + 1), { value: EVIDENCE }, [EVIDENCE], 42, null]) {
    refused(await call('attest', { payload: { checkId: 'C1', evidence } }), 'INVALID_INPUT', JSON.stringify(evidence));
  }
  // C2 is a field rule, C4 belongs to a lesson of another component, C3 to a lesson still proposed.
  world.lessons.push(LP());
  for (const checkId of ['C2', 'C4', 'C3', 'C-none', undefined, ['C1'], { value: 'C1' }]) {
    refused(await call('attest', { payload: { checkId, evidence: EVIDENCE } }), 'CHECK_NOT_APPLICABLE', JSON.stringify(checkId));
    refused(await call('withdraw', { payload: { checkId } }), 'CHECK_NOT_APPLICABLE', JSON.stringify(checkId));
  }
  assert.deepEqual(world.writes, []);
  const atLimit = await call('attest', { payload: { checkId: 'C1', evidence: 'x'.repeat(LIMITS.evidence) } });
  assert.equal(atLimit.ok, true, JSON.stringify(atLimit));
  const three = await call('attest', { payload: { checkId: 'C1', evidence: ' abc ' } });
  assert.equal(three.ok, true, JSON.stringify(three));
  assert.equal(world.called('attest')[1].evidence, 'abc');
});

test('evidence with a secret is refused, audited by kind only, and never stored or logged', async () => {
  fresh();
  refused(await call('attest', { payload: { checkId: 'C1', evidence: WITH_SECRET } }), 'SECRET_FOUND');
  assert.deepEqual(world.called('attest'), []);
  assert.equal(world.audits.length, 1);
  assert.equal(world.audits[0].action, 'ATTESTATION_BLOCKED');
  assert.deepEqual(world.audits[0].detail.kinds, ['PASSWORD_ASSIGNMENT']);
  assert.doesNotMatch(JSON.stringify([world.audits, world.logs]), /Hunter2/);
});

test('a lesson written by hand is a bounded string; a confirmed lesson cannot be edited and a proposed one cannot be replaced; lists have their limits', async () => {
  fresh();
  world.lessons.push(LP());
  for (const statement of ['', ' ', 'x'.repeat(LIMITS.statement + 1), ['A lesson'], { value: 'A lesson' }, 7, null]) {
    refused(await call('addLesson', { item: OPS12, payload: { statement } }), 'INVALID_INPUT', JSON.stringify(statement));
  }
  const written = await call('addLesson', { item: OPS12, payload: { statement: 'Set lock_timeout on every migration.', accountId: VIEWER } });
  assert.equal(written.ok, true, JSON.stringify(written));
  const [proposal] = world.called('createProposal');
  assert.equal(proposal.accountId, DEV);
  assert.deepEqual(proposal.source, { issueId: OPS12.id, issueKey: OPS12.key, projectId: OPS12.projectId, field: 'manual' });
  refused(await call('updateLesson', { item: OPS12, payload: { lessonId: 'L1' } }), 'NOT_EDITABLE');
  refused(await call('replaceLesson', { item: OPS12, payload: { lessonId: 'LP' } }), 'NOT_REPLACEABLE');
  const edit = { lessonId: 'LP', title: 'Title', statement: 'Statement', components: ['payments-db'], checks: [{ kind: 'ATTESTATION', title: 'Check' }], revision: 0 };
  refused(await call('updateLesson', { item: OPS12, payload: { ...edit, checks: Array.from({ length: LIMITS.checks + 1 }, () => edit.checks[0]) } }), 'INVALID_INPUT', 'eleven checks');
  refused(await call('updateLesson', { item: OPS12, payload: { ...edit, components: Array.from({ length: LIMITS.components + 1 }, (_, index) => `component-${index}`) } }), 'INVALID_INPUT', 'eleven components');
  refused(await call('updateLesson', { item: OPS12, payload: { ...edit, title: 'x'.repeat(LIMITS.title + 1) } }), 'INVALID_INPUT', 'a long title');
  refused(await call('updateLesson', { item: OPS12, payload: { ...edit, checks: [{ kind: 'constructor', title: 'Check' }] } }), 'INVALID_INPUT', 'a check of unknown kind');
  refused(await call('updateLesson', { item: OPS12, payload: { ...edit, checks: [{ kind: 'FIELD_RULE', label: 'two words' }] } }), 'INVALID_INPUT', 'a label with a space');
  assert.deepEqual(world.called('updateProposal'), []);
  const updated = await call('updateLesson', { item: OPS12, payload: edit });
  assert.equal(updated.ok, true, JSON.stringify(updated));
});

test('an edit of a proposal names the revision it was made on: missing or malformed is refused before anything is written, a stale one is EDITED_MEANWHILE, and the panel shows each proposal its revision', async () => {
  fresh();
  world.lessons.push(LP());
  world.revisions.set('LP', 4);
  const edit = { lessonId: 'LP', title: 'Title', statement: 'Statement', components: ['payments-db'], checks: [{ kind: 'ATTESTATION', title: 'Check' }] };
  // Fail closed: no revision is not "skip the check".
  for (const revision of [undefined, null, -1, 1.5, '4', '', [4], { value: 4 }, true, Number.NaN, Infinity, 2 ** 53]) {
    const payload = revision === undefined ? edit : { ...edit, revision };
    refused(await call('updateLesson', { item: OPS12, payload }), 'INVALID_INPUT', JSON.stringify(revision) ?? 'undefined');
  }
  assert.deepEqual(world.called('updateProposal'), []);
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  // The revision reaches the store as sent, and the store decides.
  world.updateResult = 'STALE';
  const stale = await call('updateLesson', { item: OPS12, payload: { ...edit, revision: 3 } });
  refused(stale, 'EDITED_MEANWHILE');
  assert.match(stale.message, /Someone edited this proposal while you were editing it/);
  assert.deepEqual(world.called('updateProposal').map(({ revision }) => revision), [3]);
  assert.deepEqual(world.audits, [], 'a refused edit is not audited as an edit');
  world.updateResult = false;
  refused(await call('updateLesson', { item: OPS12, payload: { ...edit, revision: 4 } }), 'NOT_EDITABLE');
  world.updateResult = true;
  const saved = await call('updateLesson', { item: OPS12, payload: { ...edit, revision: 4 } });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(world.audits.map(({ action, lessonId }) => [action, lessonId]), [['LESSON_EDITED', 'LP']]);
  // While v030 is pending the edit waits for it instead of failing on the column.
  world.schemaCurrent = false;
  refused(await call('updateLesson', { item: OPS12, payload: { ...edit, revision: 4 } }), 'SCHEMA_PENDING');
  assert.equal(world.called('updateProposal').length, 3);
  // The panel gives each proposal its revision; a confirmed lesson none.
  world.schemaCurrent = true;
  const panel = await call('getPanel', { item: OPS12 });
  assert.equal(panel.ok, true, JSON.stringify(panel));
  const byId = Object.fromEntries(panel.sourced.map((lesson) => [lesson.id, lesson.revision]));
  assert.equal(byId.LP, 4);
  assert.equal(byId.L1, null);
  assert.deepEqual(world.called('revisionsOf').at(-1), panel.sourced.filter((lesson) => lesson.state === 'PROPOSED').map((lesson) => lesson.id));
});

test('linking needs a confirmed lesson learned elsewhere that shares a component, and a quote of at least 12 characters that stands in the description', async () => {
  fresh();
  world.lessons.push(LP());
  const link = (lessonId, quote) => call('linkLesson', { item: OPS12, payload: { lessonId, quote } });
  refused(await link('LP', 'Checkout was down for 40 minutes.'), 'NOT_LINKABLE', 'still proposed');
  refused(await link('L1', 'Checkout was down for 40 minutes.'), 'NOT_LINKABLE', 'learned from this very incident');
  refused(await link('L4', 'Checkout was down for 40 minutes.'), 'NOT_LINKABLE', 'another component');
  refused(await link(42, 'Checkout was down for 40 minutes.'), 'LESSON_NOT_FOUND');
  refused(await link('LH', 'Not anywhere in it'), 'QUOTE_NOT_FOUND');
  refused(await link('LH', 'Checkout'), 'INVALID_INPUT', 'under twelve characters');
  refused(await link('LH', ['Checkout was down for 40 minutes.']), 'INVALID_INPUT');
  assert.deepEqual(world.writes, []);
  const linked = await link('LH', '"checkout   was down for 40 minutes."');
  assert.equal(linked.ok, true, JSON.stringify(linked));
  const [added] = world.called('addLessonSource');
  assert.equal(added.excerpt, 'Checkout was down for 40 minutes.', 'the text of the description is stored, not what was typed');
  assert.equal(added.accountId, DEV);
});

test('a send-back needs the approver rule and a reason of 10 to 2000 characters; the lesson it proposes is optional and the comment is the reviewer\'s own', async () => {
  fresh();
  for (const reason of ['', 'short', 'x'.repeat(9), 'x'.repeat(LIMITS.statement + 1), ['A reason long enough'], { value: 'A reason long enough' }, null]) {
    refused(await call('sendBack', { as: REV, payload: { reason } }), 'INVALID_INPUT', JSON.stringify(reason));
  }
  assert.deepEqual(world.writes, []);
  const sent = await call('sendBack', { as: REV, payload: { reason: 'The rollback plan is missing a step.', propose: false } });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.lessonId, null);
  assert.deepEqual(world.called('createProposal'), []);
  assert.equal(world.called('addSendBack')[0].reviewer, REV);
  assert.equal(world.comments[0].as, 'user');
  const proposedToo = await call('sendBack', { as: REV, payload: { reason: 'The rollback plan is missing a step.' } });
  assert.equal(proposedToo.lessonId, 'L-new');
  assert.equal(world.called('createProposal')[0].extractor, 'review');
  world.clearance = clearanceOf(REV, []);
  world.attestations = [];
  // CHECKS_OPEN with a current approval: the approval is VALID, so the send-back is refused.
  refused(await call('sendBack', { as: REV, payload: { reason: 'The rollback plan is missing a step.' } }), 'SEND_BACK_APPROVED');
  assert.deepEqual([...world.called('endClearance'), ...world.called('endClearanceById')], [], 'no approval was ended: there was none, then a current one');
});

test('a reviewer who may approve but not edit sends the work item back without a lesson, and is told so', async () => {
  fresh();
  world.approverStored = 'RESOLVE_ISSUES';
  const reason = 'The rollback plan is missing a step.';
  const sent = await call('sendBack', { as: RELEASE_MANAGER, payload: { reason } });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.lessonId, null);
  assert.equal(sent.notProposed, true);
  assert.deepEqual(world.called('createProposal'), []);
  assert.equal(world.audits.some((entry) => entry.action === 'LESSON_PROPOSED'), false);
  // The send-back itself happens: the reason is kept, the comment posted as the person, the act audited.
  assert.deepEqual(world.called('addSendBack'), [{ issueId: PAY48.id, reviewer: RELEASE_MANAGER, reason, lessonId: null }]);
  assert.equal(world.comments.length, 1);
  assert.equal(world.comments[0].as, 'user');
  const entry = world.audits.at(-1);
  assert.equal(entry.action, 'APPROVAL_SENT_BACK');
  assert.equal(entry.actor, RELEASE_MANAGER);
  assert.equal(entry.detail.notProposed, 'NOT_EDITOR');
  assert.equal(entry.detail.reason, reason);
  // Edit issues is asked of Jira as the person, on this work item.
  const editAsked = world.requests.filter((request) => request.path.includes('/mypermissions') && request.path.includes('EDIT_ISSUES'));
  assert.equal(editAsked.length, 1);
  assert.equal(editAsked[0].as, 'user');
  assert.match(editAsked[0].path, new RegExp(`issueId=${PAY48.id}`));
  assert.deepEqual([...world.called('endClearance'), ...world.called('endClearanceById')], [], 'there was no approval to end');

  // Unticked: no lesson was wanted, so nothing is asked and nothing is said.
  world.requests = [];
  const unticked = await call('sendBack', { as: RELEASE_MANAGER, payload: { reason, propose: false } });
  assert.equal(unticked.ok, true, JSON.stringify(unticked));
  assert.equal(unticked.notProposed, false);
  assert.equal(world.audits.at(-1).detail.notProposed, undefined);
  assert.equal(world.requests.some((request) => request.path.includes('EDIT_ISSUES')), false);

  // A permission answer that fails is a no: still sent back, no lesson.
  world.permissionResponse = ({ key }) => (key === 'EDIT_ISSUES' ? response(500, {}) : response(200, { permissions: { [key]: { key, havePermission: true } } }));
  const failed = await call('sendBack', { as: REV, payload: { reason } });
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.equal(failed.notProposed, true);
  assert.deepEqual(world.called('createProposal'), []);
  world.permissionResponse = null;

  // A reviewer who may also edit proposes the lesson, as before.
  world.grants[REV] = { '*': { EDIT_ISSUES: true, RESOLVE_ISSUES: true } };
  const proposed = await call('sendBack', { as: REV, payload: { reason } });
  assert.equal(proposed.lessonId, 'L-new');
  assert.equal(proposed.notProposed, false);
  assert.equal(world.called('createProposal').length, 1);
});

test('a send-back ends an expired approval, so retiring the lesson that expired it does not let the work item through as approved', async () => {
  const event = { issue: { id: PAY48.id, key: PAY48.key }, transition: { from: { id: '1' }, to: { id: '2' } } };
  const expiredApproval = () => ({ ...clearanceOf(REV), stamp: { components: { 'payments-db': 1 }, lessons: ['L1', 'L2'], attestations: ['A-C1'] } });
  const retireLH = () => {
    world.lessons = world.lessons.map((candidate) => (candidate.id === 'LH' ? { ...candidate, state: 'RETIRED', retiredAt: '2026-11-05T10:00:00.000Z' } : candidate));
  };
  // The store ends only the approval it is told to, while it is the active one.
  const endingStore = () => {
    world.store.endClearanceById = async (args) => {
      world.calls.push({ name: 'endClearanceById', args });
      const ends = world.clearance?.id === args.id;
      if (ends) world.clearance = null;
      return ends;
    };
  };

  // The gap: approved before LH was confirmed, so the approval has expired; once
  // LH is retired the same approval is current again and the gate lets it through.
  fresh();
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  world.clearance = expiredApproval();
  assert.equal((await gate(event)).result, false);
  retireLH();
  assert.deepEqual(await gate(event), { result: true }, 'without a send-back the expired approval comes back');

  // With a send-back in between, it stays ended.
  fresh();
  endingStore();
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  world.clearance = expiredApproval();
  const panel = await call('getPanel', { as: REV });
  assert.equal(panel.evaluation.clearance.status, 'EXPIRED');
  const sent = await call('sendBack', { as: REV, payload: { reason: 'The rollback plan is missing a step.' } });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.approvalEnded, true);
  assert.deepEqual(world.called('endClearanceById'), [{ issueId: PAY48.id, id: 'K1', reason: 'SENT_BACK', accountId: REV }]);
  const entry = world.audits.at(-1);
  assert.equal(entry.action, 'APPROVAL_SENT_BACK');
  assert.match(entry.detail.endedApproval.stamp, /^[0-9a-f]{12}$/);
  assert.equal(entry.detail.endedApproval.stamp, panel.evaluation.clearance.stampHash, 'the stamp the panel showed');
  assert.deepEqual(entry.detail.endedApproval.versions, { 'payments-db': 1 });
  retireLH();
  const blocked = await gate(event);
  assert.equal(blocked.result, false);
  assert.match(blocked.errorMessage, /^Lessonlock: APPROVAL_MISSING\./);
  assert.equal((await call('getPanel', { as: REV })).evaluation.clearance.status, 'NONE');

  // A send-back on a work item with no approval ends nothing and says nothing of one.
  const again = await call('sendBack', { as: REV, payload: { reason: 'A second reason, long enough.' } });
  assert.equal(again.approvalEnded, false);
  assert.equal(world.audits.at(-1).detail.endedApproval, undefined);
  assert.equal(world.called('endClearanceById').length, 1);
});

// --- Confluence and the companion ------------------------------------------------

test('the Confluence menu proposes only for a person who may edit the incident, found by its key alone', async () => {
  fresh();
  const extension = { selectedText: 'Every migration on payments-db sets lock_timeout.', content: { id: '123456', type: 'page' }, space: { key: 'ENG' } };
  const propose = (as, payload) => {
    world.user = as;
    return confluenceHandler.proposeFromPage({ payload, context: { ...context(null, as), extension } });
  };
  for (const issueKey of [OPS12.id, 'ops-12 OR 1=1', ['OPS-12'], { value: 'OPS-12' }, '']) {
    refused(await confluenceHandler.getIncident({ payload: { issueKey }, context: context(null, DEV) }), 'INVALID_INPUT', JSON.stringify(issueKey));
  }
  refused(await propose(VIEWER, { issueKey: 'OPS-12', statement: 'Set lock_timeout on every migration.' }), 'NOT_ALLOWED');
  refused(await propose(DEV, { issueKey: 'SEC-7', statement: 'Set lock_timeout on every migration.' }), 'NOT_VISIBLE');
  refused(await propose(DEV, { issueKey: 'OPS-12', statement: 'Set lock_timeout on every migration.', components: ['checkout-cache'] }), 'INVALID_INPUT', 'a component the incident does not have');
  assert.deepEqual(world.writes, []);
  world.user = VIEWER;
  const seen = await confluenceHandler.getIncident({ payload: { issueKey: 'ops-12' }, context: context(null, VIEWER) });
  assert.equal(seen.incident.canEdit, false);
  const proposed = await propose(DEV, { issueKey: 'ops-12', statement: 'Set lock_timeout on every migration.' });
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  assert.equal(world.called('createProposal')[0].accountId, DEV);
  assert.equal(world.called('createProposal')[0].source.issueId, OPS12.id);
});

test('the companion web trigger answers unauthorized to an unsigned or malformed request before Jira or a key is consulted', async () => {
  fresh();
  const requests = [
    { method: 'POST', headers: {}, body: JSON.stringify({ issueKey: 'PAY-48' }) },
    { method: 'GET', headers: { 'x-lessonlock-key': 'a'.repeat(32), 'x-lessonlock-timestamp': '1', 'x-lessonlock-nonce': 'a'.repeat(22), 'x-lessonlock-signature': 'a'.repeat(86) }, body: '' },
    { method: 'POST', headers: { 'x-lessonlock-key': 'not-a-key-id', 'x-lessonlock-timestamp': '1', 'x-lessonlock-nonce': 'a'.repeat(22), 'x-lessonlock-signature': 'a'.repeat(86) }, body: '{}' },
    { method: 'POST', headers: { 'x-lessonlock-key': 'a'.repeat(32), 'x-lessonlock-timestamp': '1', 'x-lessonlock-nonce': 'a'.repeat(22), 'x-lessonlock-signature': 'a'.repeat(86) }, body: 'x'.repeat(3000) },
  ];
  for (const request of requests) assert.deepEqual(await companion(request), { outputKey: 'unauthorized' });
  // A well-formed envelope with an unknown key: the store is asked for the key and nothing else.
  assert.deepEqual(await companion({ method: 'POST', headers: { 'x-lessonlock-key': 'a'.repeat(32), 'x-lessonlock-timestamp': String(Math.floor(Date.now() / 1000)), 'x-lessonlock-nonce': 'a'.repeat(22), 'x-lessonlock-signature': 'a'.repeat(86) }, body: '{}' }), { outputKey: 'unauthorized' });
  assert.deepEqual(world.requests, []);
  assert.deepEqual(world.audits, []);
  assert.deepEqual(world.writes, []);
});

// --- Drafting with Forge LLM (core/forgellm.js, src/forgellm.js) ---------------

test('Forge LLM: the button needs edit permission and the admin\'s switch; a refusal is audited and nothing is reserved or queued', async () => {
  fresh();
  refused(await call('draftWithForgeLlm', { item: OPS12, as: VIEWER }), 'NOT_ALLOWED');
  assert.deepEqual(world.audits, []);
  // Off by default: refused by the switch, audited, no slot taken.
  const off = await call('draftWithForgeLlm', { item: OPS12, payload: { issueId: PAY48.id } });
  refused(off, 'FORGE_LLM_REFUSED');
  assert.match(off.message, /switched off on this site/);
  assert.equal(world.audits.length, 1);
  assert.equal(world.audits[0].action, 'PROVIDER_REFUSED');
  assert.equal(world.audits[0].actor, DEV);
  assert.equal(world.audits[0].issueId, OPS12.id);
  assert.deepEqual({ reason: world.audits[0].detail.reason, scope: world.audits[0].detail.scope }, { reason: 'DISABLED', scope: 'provider' });
  // SEALED: refused by the level once the switch is on.
  world.forgeLlmStored = { forgeLlmEnabled: true };
  world.levels = { [OPS12.projectId]: 'SEALED' };
  const sealed = await call('draftWithForgeLlm', { item: OPS12 });
  refused(sealed, 'FORGE_LLM_REFUSED');
  assert.match(sealed.message, /SEALED/);
  assert.equal(world.audits.at(-1).detail.reason, 'SEALED');
  assert.deepEqual(world.called('reserveProviderCall'), []);
  assert.deepEqual(world.called('reserveAiRequest'), []);
  assert.deepEqual(world.queued, []);
  assert.deepEqual(world.called('createProposal'), []);
});

test('Forge LLM: at OPEN the job is queued for the incident of the context, as the person, with both daily slots taken', async () => {
  fresh();
  world.forgeLlmStored = { forgeLlmEnabled: true, forgeLlmDailyCap: 7 };
  world.levels = { [OPS12.projectId]: 'OPEN' };
  const result = await call('draftWithForgeLlm', { item: OPS12, payload: { issueId: PAY48.id, accountId: VIEWER, level: 'OPEN' } });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.queued, true);
  assert.match(result.text, /within a minute/);
  assert.deepEqual(world.called('reserveProviderCall'), [7]);
  assert.equal(world.called('reserveAiRequest').length, 1);
  assert.equal(world.queued.length, 1);
  const { key, event } = world.queued[0];
  assert.equal(key, 'lessonlock-forge-llm');
  assert.equal(event.body.issueId, OPS12.id);
  assert.equal(event.body.issueKey, OPS12.key);
  assert.equal(event.body.accountId, DEV);
  assert.equal(event.body.level, 'OPEN');
  assert.deepEqual(event.body.components, ['payments-db']);
  assert.match(event.body.postmortem, /Every migration on payments-db sets lock_timeout\./);
  // Nothing is stored by the resolver: the consumer does that.
  assert.deepEqual(world.called('createProposal'), []);
  assert.deepEqual(world.audits, []);
  assert.ok(!world.logs.some((line) => line.includes(DEV)), 'no account ID in a log line');
});

test('Forge LLM: the Forge LLM cap refuses before the AI cap; the AI cap refusing hands the Forge LLM slot back', async () => {
  fresh();
  world.forgeLlmStored = { forgeLlmEnabled: true };
  world.levels = { [OPS12.projectId]: 'FILTERED' };
  world.providerFree = false;
  refused(await call('draftWithForgeLlm', { item: OPS12 }), 'FORGE_LLM_REFUSED');
  assert.deepEqual({ reason: world.audits.at(-1).detail.reason, scope: world.audits.at(-1).detail.scope }, { reason: 'CAP', scope: 'provider' });
  assert.deepEqual(world.called('reserveAiRequest'), []);
  world.providerFree = true;
  world.aiFree = false;
  refused(await call('draftWithForgeLlm', { item: OPS12 }), 'FORGE_LLM_REFUSED');
  assert.deepEqual({ reason: world.audits.at(-1).detail.reason, scope: world.audits.at(-1).detail.scope }, { reason: 'CAP', scope: 'ai' });
  assert.equal(world.called('releaseProviderCall').length, 1);
  assert.deepEqual(world.queued, []);
});

test('Forge LLM: the panel hides the button while the switch is off and shows it on an incident once it is on', async () => {
  fresh();
  const off = await call('getPanel', { item: OPS12 });
  assert.equal(off.ok, true, JSON.stringify(off));
  assert.deepEqual(off.forgeLlm, { shown: false, available: false, text: null });
  world.settings.forgeLlmEnabled = true;
  world.forgeLlmStored = { forgeLlmEnabled: true };
  world.levels = { [OPS12.projectId]: 'OPEN' };
  const on = await call('getPanel', { item: OPS12 });
  assert.deepEqual(on.forgeLlm, { shown: true, available: true, text: null });
  world.levels = { [OPS12.projectId]: 'SEALED' };
  const sealed = await call('getPanel', { item: OPS12 });
  assert.equal(sealed.forgeLlm.available, false);
  assert.match(sealed.forgeLlm.text, /SEALED/);
  // Not an incident: no button.
  assert.equal((await call('getPanel', { item: PAY48 })).forgeLlm.shown, false);
});

test('Forge LLM: only a Jira administrator changes its settings, and only to valid values', async () => {
  fresh();
  refused(await call('setForgeLlm', { as: DEV, handlers: adminHandler, payload: { setting: 'forgeLlmEnabled', value: true } }), 'NOT_ADMIN');
  assert.equal(world.settings.forgeLlmEnabled, false);
  for (const payload of [
    { setting: 'forgeLlmEnabled', value: 'true' },
    { setting: 'forgeLlmDailyCap', value: -1 },
    { setting: 'forgeLlmDailyCap', value: '2.5' },
    { setting: 'aiEnabled', value: false },
    { setting: '__proto__', value: true },
  ]) {
    refused(await call('setForgeLlm', { as: JIRA_ADMIN, handlers: adminHandler, payload }), 'INVALID_INPUT', JSON.stringify(payload));
  }
  assert.equal(world.settings.forgeLlmEnabled, false);
  const on = await call('setForgeLlm', { as: JIRA_ADMIN, handlers: adminHandler, payload: { setting: 'forgeLlmEnabled', value: true } });
  assert.equal(on.ok, true, JSON.stringify(on));
  assert.equal(world.settings.forgeLlmEnabled, true);
  const cap = await call('setForgeLlm', { as: JIRA_ADMIN, handlers: adminHandler, payload: { setting: 'forgeLlmDailyCap', value: '5' } });
  assert.equal(cap.value, 5);
  assert.deepEqual(world.audits.map((entry) => [entry.action, entry.detail.setting, entry.detail.value]), [
    ['SETTING_CHANGED', 'forgeLlmEnabled', true],
    ['SETTING_CHANGED', 'forgeLlmDailyCap', 5],
  ]);
});

// --- The gate's status in the right-hand column (jira:issueContext) ----------

test('the column\'s status is read as the person: a work item Jira hides is NOT_VISIBLE, and a context without one asks Jira nothing', async () => {
  fresh();
  refused(await call('getContextStatus', { item: SEC7 }), 'NOT_VISIBLE');
  world.requests = [];
  refused(await call('getContextStatus', { item: null }), 'NOT_VISIBLE');
  assert.deepEqual(world.requests, []);
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
});

test('the column shows the reason code, counts and the stamp hash, and no lesson, check, quote or account; it writes nothing', async () => {
  fresh();
  world.attestations = [attestation(PAY48, 'C1'), attestation(PAY48, 'C7')];
  world.clearance = clearanceOf(REV);
  const result = await call('getContextStatus', { as: VIEWER });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.key, PAY48.key);
  assert.equal(result.status.code, CODES.CLEARED);
  assert.match(result.status.lines.join(' '), /Approved · stamp [0-9a-f]{12}\./);
  const text = JSON.stringify(result);
  for (const lesson of [L1(), L2(), LH()]) {
    assert.ok(!text.includes(lesson.title), lesson.title);
    assert.ok(!text.includes(lesson.source.excerpt), lesson.source.excerpt);
    for (const check of lesson.checks) assert.ok(!text.includes(check.title), check.title);
  }
  assert.equal(text.match(ACCOUNT_MARK), null);
  assert.ok(!text.includes(SEC7.key), 'nothing of the incident the viewer cannot see');
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
});

test('the column waits for the database like the panel, and asks the two notices only when lessons apply', async () => {
  fresh();
  world.schemaCurrent = false;
  refused(await call('getContextStatus'), 'SCHEMA_PENDING');
  fresh();
  world.items = [{ ...PAY48, components: ['frontend'] }, OPS12, SEC7];
  const none = await call('getContextStatus');
  assert.equal(none.status.code, CODES.NO_LESSONS);
  assert.equal(none.status.appearance, null);
  assert.ok(!world.requests.some((request) => request.as === 'app'), 'no read as the app for a work item no lesson applies to');
  fresh();
  world.appHidden.add(PAY48.id);
  const hidden = await call('getContextStatus');
  assert.ok(hidden.status.lines.some((line) => line.startsWith('Lessonlock cannot see this work item as an app')));
  assert.ok(hidden.status.lines.some((line) => line.startsWith('The gate has not run in this project yet')), 'lastSightingIn answers null in this world');
});

test('the collapsed lozenge is what the gate would answer, read as the app: one word only, nothing where no lesson applies, and nothing written', async () => {
  fresh();
  const payload = (item) => ({ cloudId: 'c', extension: { type: 'jira:issueContext', issue: { id: item.id, key: item.key }, project: { id: item.projectId, key: item.projectKey } } });
  const blocked = await contextStatus(payload(PAY48));
  assert.deepEqual(blocked, { status: { type: 'lozenge', value: { label: 'Blocked', type: 'removed' } } });
  assert.ok(world.logs.some((line) => line.includes('"code":"CHECKS_OPEN"')), 'the log keeps the reason code');
  assert.ok(world.requests.every((request) => request.as === 'app'), 'read as the app, as the gate reads');
  world.items = [{ ...PAY48, components: ['frontend'] }, OPS12, SEC7];
  assert.deepEqual(await contextStatus(payload(PAY48)), {});
  // The app cannot read the work item: the gate would block it as unverifiable.
  fresh();
  world.appHidden.add(PAY48.id);
  assert.deepEqual(await contextStatus(payload(PAY48)), { status: { type: 'lozenge', value: { label: 'Blocked', type: 'removed' } } });
  // No work item, a database not ready, an evaluation that throws: the label stands alone.
  assert.deepEqual(await contextStatus({}), {});
  world.schemaCurrent = false;
  assert.deepEqual(await contextStatus(payload(PAY48)), {});
  fresh();
  world.store.activeAttestations = async () => { throw new Error('timeout'); };
  assert.deepEqual(await contextStatus(payload(PAY48)), {});
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  assert.equal(world.logs.join('\n').match(ACCOUNT_MARK), null);
});

// --- Two people for a lesson decision (code review 2026-12-21) ---------------

const editEntry = (actor, revision, at = '2026-12-21T10:00:00.000Z', id = 1) => ({ id, at, actor, detail: revision === undefined ? null : { revision } });
const confirmLP = (as, revision, item = OPS12) => call('decideLesson', { as, item, payload: { lessonId: 'LP', action: 'confirm', revision } });
const askedAdmin = () => world.requests
  .filter((request) => request.path.includes('/mypermissions') && request.path.includes('ADMINISTER_PROJECTS'))
  .map((request) => [request.as, new URL(request.path, 'https://example.invalid').searchParams.get('issueId')]);

test('a confirmation names the revision of the proposal the panel showed: missing or malformed is refused before anything is written, and a proposal edited since is EDITED_MEANWHILE', async () => {
  fresh();
  world.lessons.push(LP());
  // Fail closed: no revision is not "skip the check".
  for (const revision of [undefined, null, -1, 1.5, '0', '', [0], { value: 0 }, true, Number.NaN, Infinity, 2 ** 53]) {
    const payload = { lessonId: 'LP', action: 'confirm', ...(revision === undefined ? {} : { revision }) };
    refused(await call('decideLesson', { item: OPS12, payload }), 'INVALID_INPUT', JSON.stringify(revision) ?? 'undefined');
  }
  assert.deepEqual(world.called('transitionLesson'), []);
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  // The revision reaches the store as sent, and the store's guard decides.
  world.transitionResult = 'STALE';
  const stale = await confirmLP(DEV, 0);
  refused(stale, 'EDITED_MEANWHILE');
  assert.match(stale.message, /after the panel showed it to you, so it was not confirmed/);
  assert.deepEqual(world.called('transitionLesson'), [{ id: 'LP', action: 'confirm', accountId: DEV, revision: 0 }]);
  assert.deepEqual(world.audits, [], 'a refused confirmation is not audited');
  world.transitionResult = false;
  refused(await confirmLP(DEV, 0), 'STATE_CHANGED');
  // While v030 is pending the confirmation waits for it.
  world.transitionResult = true;
  world.schemaCurrent = false;
  refused(await confirmLP(DEV, 0), 'SCHEMA_PENDING');
  assert.equal(world.called('transitionLesson').length, 2);
  world.schemaCurrent = true;
  const confirmed = await confirmLP(DEV, 0);
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  assert.equal(world.audits.at(-1).action, 'LESSON_CONFIRMED');
  // An edit on record that saved a later version: refused before the store is asked.
  world.edits.set('LP', [editEntry(REV, 3)]);
  const before = world.called('transitionLesson').length;
  refused(await confirmLP(DEV, 2), 'EDITED_MEANWHILE');
  assert.equal(world.called('transitionLesson').length, before);
  // Reject and retire name no revision.
  const rejected = await call('decideLesson', { item: OPS12, payload: { lessonId: 'LP', action: 'reject' } });
  assert.equal(rejected.ok, true, JSON.stringify(rejected));
  assert.deepEqual(world.called('transitionLesson').at(-1), { id: 'LP', action: 'reject', accountId: DEV });
});

test('the person who edited a proposal last does not confirm it, may still reject it, the proposer may, and with the switch on the confirmation is marked as theirs', async () => {
  fresh();
  world.lessons.push(LP());
  // Out of order on purpose: the entry with the highest revision is the last edit.
  world.edits.set('LP', [editEntry(DEV, 2, '2026-12-21T10:00:00.000Z', 9), editEntry(REV, 1, '2026-12-21T10:00:00.000Z', 20)]);
  const refusal = await confirmLP(DEV, 2);
  refused(refusal, 'EDITOR_CONFIRMATION_NOT_ALLOWED');
  assert.match(refusal.message, /You edited this proposal last, so another person confirms it/);
  assert.deepEqual(world.called('transitionLesson'), []);
  assert.deepEqual(world.called('lessonEdits'), [['LP']]);
  const rejected = await call('decideLesson', { as: DEV, item: OPS12, payload: { lessonId: 'LP', action: 'reject' } });
  assert.equal(rejected.ok, true, JSON.stringify(rejected));
  // The proposer did not write the version shown (DEV did), so the proposer
  // may confirm it (since 2026-12-21), and nothing is marked.
  const byProposer = await confirmLP(PROPOSER, 2);
  assert.equal(byProposer.ok, true, JSON.stringify(byProposer));
  assert.equal('selfConfirmed' in world.audits.at(-1).detail, false);
  // An earlier editor is free once someone else edited after them.
  const byEarlier = await confirmLP(REV, 2);
  assert.equal(byEarlier.ok, true, JSON.stringify(byEarlier));
  assert.equal('selfConfirmed' in world.audits.at(-1).detail, false);
  assert.equal('editedLast' in world.audits.at(-1).detail, false);
  // A single-user site: the switch lets the last editor confirm, and says so.
  world.settings.allowSelfApproval = true;
  const own = await confirmLP(DEV, 2);
  assert.equal(own.ok, true, JSON.stringify(own));
  assert.equal(world.audits.at(-1).action, 'LESSON_CONFIRMED');
  assert.equal(world.audits.at(-1).detail.selfConfirmed, true);
  assert.equal(world.audits.at(-1).detail.editedLast, true);
  // Stored as anything but true, the switch is off.
  world.settings.allowSelfApproval = 'true';
  refused(await confirmLP(DEV, 2), 'EDITOR_CONFIRMATION_NOT_ALLOWED');
});

test('a draft with no proposer (an MCP or Forge LLM draft) edited by one person is confirmed by another, not by them', async () => {
  fresh();
  world.lessons.push({ ...LP(), proposedBy: null, extractor: 'mcp' });
  world.edits.set('LP', [editEntry(DEV, 1)]);
  refused(await confirmLP(DEV, 1), 'EDITOR_CONFIRMATION_NOT_ALLOWED');
  const byAnother = await confirmLP(REV, 1);
  assert.equal(byAnother.ok, true, JSON.stringify(byAnother));
  assert.deepEqual(world.called('transitionLesson'), [{ id: 'LP', action: 'confirm', accountId: REV, revision: 1 }]);
});

test('a proposal whose revision moved past every recorded edit is confirmed by nobody until it is edited again; an edit recorded before 4.6.0 counts by its time', async () => {
  fresh();
  world.lessons.push(LP());
  // Edited (revision 1) with no edit on record: who made it is not known.
  const unknown = await confirmLP(REV, 1);
  refused(unknown, 'EDIT_NOT_RECORDED');
  assert.match(unknown.message, /edit and save the proposal again, and another person confirms it/);
  world.edits.set('LP', [editEntry(DEV, 1)]);
  refused(await confirmLP(REV, 2), 'EDIT_NOT_RECORDED');
  world.settings.allowSelfApproval = true;
  refused(await confirmLP(REV, 2), 'EDIT_NOT_RECORDED', 'the switch does not open it');
  world.settings.allowSelfApproval = false;
  assert.deepEqual(world.called('transitionLesson'), []);
  // Entries written before this release carry no revision: the newest names the editor.
  world.edits.set('LP', [editEntry(REV, undefined, '2026-12-01T10:00:00.000Z', 1), editEntry(DEV, undefined, '2026-12-02T10:00:00.000Z', 2)]);
  refused(await confirmLP(DEV, 3), 'EDITOR_CONFIRMATION_NOT_ALLOWED');
  const byOlder = await confirmLP(REV, 3);
  assert.equal(byOlder.ok, true, JSON.stringify(byOlder));
  // Never edited: revision 0 needs no entry.
  fresh();
  world.lessons.push(LP());
  const fresh0 = await confirmLP(DEV, 0);
  assert.equal(fresh0.ok, true, JSON.stringify(fresh0));
});

test('an edit of a proposal records the revision it saved, so the next confirmation knows who edited it last', async () => {
  fresh();
  world.lessons.push(LP());
  const edit = { lessonId: 'LP', title: 'Title', statement: 'Statement', components: ['payments-db'], checks: [{ kind: 'ATTESTATION', title: 'Check' }], revision: 4 };
  const saved = await call('updateLesson', { as: REV, item: OPS12, payload: edit });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(world.audits.map(({ actor, action, detail }) => [actor, action, detail.revision]), [[REV, 'LESSON_EDITED', 5]]);
  // What the audit store would hand back for it.
  world.edits.set('LP', world.audits.map((entry, index) => ({ id: index + 1, at: '2026-12-21T10:00:00.000Z', actor: entry.actor, detail: entry.detail })));
  refused(await confirmLP(REV, 5), 'EDITOR_CONFIRMATION_NOT_ALLOWED');
  const byAnother = await confirmLP(DEV, 5);
  assert.equal(byAnother.ok, true, JSON.stringify(byAnother));
});

test('retiring a lesson needs Administer Projects on the project of its incident, asked of Jira as the person; the assignee of a change it blocks cannot retire it, and the single-user switch does not open it', async () => {
  fresh();
  // DEV may edit OPS-12 and is the assignee of PAY-48, which L1 blocks.
  const asDev = await call('decideLesson', { as: DEV, item: PAY48, payload: { lessonId: 'L1', action: 'retire' } });
  refused(asDev, 'RETIRE_NOT_PROJECT_ADMIN');
  assert.match(asDev.message, /propose a replacement with Replace/);
  assert.deepEqual(askedAdmin(), [['user', OPS12.id]], 'asked on the incident, not on the work item the panel stands in');
  assert.deepEqual(world.called('transitionLesson'), []);
  assert.deepEqual(world.writes, []);
  assert.deepEqual(world.audits, []);
  world.settings.allowSelfApproval = true;
  refused(await call('decideLesson', { as: DEV, item: OPS12, payload: { lessonId: 'L1', action: 'retire' } }), 'RETIRE_NOT_PROJECT_ADMIN');
  world.settings.allowSelfApproval = false;
  // A failed answer from Jira is no.
  world.permissionResponse = ({ key }) => (key === 'ADMINISTER_PROJECTS' ? response(500, {}) : response(200, { permissions: { [key]: { key, havePermission: true } } }));
  refused(await call('decideLesson', { as: PROJECT_ADMIN, item: OPS12, payload: { lessonId: 'L1', action: 'retire' } }), 'RETIRE_NOT_PROJECT_ADMIN');
  world.permissionResponse = null;
  assert.deepEqual(world.called('transitionLesson'), []);
  // A project admin who may edit the incident retires it.
  const retired = await call('decideLesson', { as: PROJECT_ADMIN, item: OPS12, payload: { lessonId: 'L1', action: 'retire' } });
  assert.equal(retired.ok, true, JSON.stringify(retired));
  assert.deepEqual(world.called('transitionLesson'), [{ id: 'L1', action: 'retire', accountId: PROJECT_ADMIN }]);
  assert.equal(world.audits.at(-1).action, 'LESSON_RETIRED');
  assert.equal(world.audits.at(-1).actor, PROJECT_ADMIN);
  // Administer Projects alone is not enough: the edit permission on the incident still applies.
  world.grants[PROJECT_ADMIN] = { '*': { EDIT_ISSUES: false, ADMINISTER_PROJECTS: true } };
  refused(await call('decideLesson', { as: PROJECT_ADMIN, item: OPS12, payload: { lessonId: 'L1', action: 'retire' } }), 'NOT_ALLOWED');
});

test('confirming a replacement still retires the lesson it replaces without asking for Administer Projects: the second person is the confirmer', async () => {
  fresh();
  world.lessons.push(LP());
  world.store.replacedLessonId = async () => 'L1';
  const confirmed = await confirmLP(DEV, 0);
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  assert.equal(confirmed.replaced, lockTimeout.title);
  assert.deepEqual(world.called('transitionLesson'), [
    { id: 'LP', action: 'confirm', accountId: DEV, revision: 0 },
    { id: 'L1', action: 'retire', accountId: DEV },
  ]);
  assert.deepEqual(askedAdmin(), []);
});

test('the panel says who may retire and closes Confirm for the last editor and for a proposal whose last edit is not on record', async () => {
  fresh();
  world.lessons.push(LP());
  world.revisions.set('LP', 2);
  world.edits.set('LP', [editEntry(DEV, 2)]);
  let panel = await call('getPanel', { as: DEV, item: OPS12 });
  assert.equal(panel.ok, true, JSON.stringify(panel));
  assert.equal(panel.viewerMayRetire, false);
  assert.deepEqual(askedAdmin(), [['user', OPS12.id]], 'asked once, because the incident has a confirmed lesson');
  const lp = (answer) => answer.sourced.find((lesson) => lesson.id === 'LP');
  assert.deepEqual([lp(panel).editedLast, lp(panel).editUnrecorded, lp(panel).revision], [true, false, 2]);
  assert.deepEqual(world.called('lessonEdits').at(-1), ['LP'], 'read for proposals only');
  // Confirmed lessons carry neither flag.
  assert.deepEqual(panel.sourced.filter((lesson) => lesson.state !== 'PROPOSED').map((lesson) => [lesson.editedLast, lesson.editUnrecorded]).flat().filter(Boolean), []);
  panel = await call('getPanel', { as: REV, item: OPS12 });
  assert.deepEqual([lp(panel).editedLast, lp(panel).editUnrecorded], [false, false]);
  panel = await call('getPanel', { as: PROJECT_ADMIN, item: OPS12 });
  assert.equal(panel.viewerMayRetire, true);
  // Revision 3 with the last recorded edit at 2.
  world.revisions.set('LP', 3);
  panel = await call('getPanel', { as: REV, item: OPS12 });
  assert.deepEqual([lp(panel).editedLast, lp(panel).editUnrecorded], [false, true]);
  // The edits cannot be read: the panel still loads, and the server decides on the press.
  world.store.lessonEdits = async () => { throw new Error('audit log unreachable'); };
  panel = await call('getPanel', { as: DEV, item: OPS12 });
  assert.equal(panel.ok, true, JSON.stringify(panel));
  assert.deepEqual([lp(panel).editedLast, lp(panel).editUnrecorded], [false, false]);
  // The work item without lessons from it asks nothing about retiring.
  world.requests = [];
  panel = await call('getPanel', { as: PROJECT_ADMIN, item: PAY48 });
  assert.equal(panel.viewerMayRetire, false);
  assert.deepEqual(askedAdmin(), []);
  assert.equal(world.logs.join('\n').match(ACCOUNT_MARK), null);
});
