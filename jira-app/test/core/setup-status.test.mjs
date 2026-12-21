import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { defaultLevels } from '../../src/core/access.js';
import { describeAudit } from '../../src/core/audit.js';
import { COVERAGE_EXPLAINED, NOT_OBSERVED_NOTE } from '../../src/core/sightings.js';
import { decideSetupRequest, observedClient, SETUP_CODES, setupStatus } from '../../src/core/setupstatus.js';
import { aiSettingsState } from '../../src/core/aicontrols.js';
import { forgeLlmState } from '../../src/core/forgellm.js';

// The setup status for an administrator's AI assistant (2026-11-23):
// src/setup.js driven for real, as rovo-expiry-audit.adversarial.test.mjs
// drives src/rovo.js. The Forge packages are replaced by small fakes through
// Node's in-thread module hooks; the settings and the audit log are the real
// stores over a fake database, src/jira.js asks a fake Jira, and the other
// stores the handler reads are fakes that answer from the world a test builds.
//   real:  setup, jira, log, store/settings, store/audit, store/sql, core/*
//   fake:  @forge/api, @forge/sql, and the stores of lessons, the lesson map,
//          gateways, companion keys, sightings, the detector, the counts, the
//          daily counter and the schema check.

const SRC = new URL('../../src/', import.meta.url).href;

const dataUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const fakesOf = (file) =>
  [...readFileSync(new URL(file), 'utf8').matchAll(/^export (?:const|async function|function) (\w+)/gm)]
    .map(([, name]) => `export const ${name} = (...args) => (globalThis.__world.fakes.${name} ?? (() => { throw new Error('not faked: ${name}'); }))(...args);`)
    .join('\n');

const FAKE_PACKAGES = {
  '@forge/api': `
    export const route = (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? (values[index] instanceof URLSearchParams ? values[index].toString() : encodeURIComponent(String(values[index]))) : ''), '');
    const requester = (as) => ({ requestJira: (path, options = {}) => globalThis.__world.jira({ as, path: String(path), method: options.method ?? 'GET', body: options.body ?? null }) });
    export const asApp = () => requester('app');
    export const asUser = () => requester('user');
    export const webTrigger = {};
    export const privacy = {};
  `,
  '@forge/sql': `
    const execute = (text, params) => Promise.resolve({ rows: globalThis.__world.sql(text, params) });
    export const sql = { prepare: (text) => ({ bindParams: (...params) => ({ execute: () => execute(text, params) }), execute: () => execute(text, []) }) };
    export const migrationRunner = {};
  `,
};

const FAKE_SOURCES = new Set([
  'store/lessons.js', 'store/lessonmap.js', 'store/gateways.js', 'store/companionKeys.js', 'store/sightings.js',
  'store/detector.js', 'store/stats.js', 'store/aicap.js', 'lifecycle.js',
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(FAKE_PACKAGES, specifier)) return { url: dataUrl(FAKE_PACKAGES[specifier]), shortCircuit: true };
    const parent = context.parentURL ?? '';
    const insideSrc = parent.startsWith(SRC);
    const mapped = insideSrc && specifier.startsWith('.') && !/\.(?:js|jsx|mjs|json)$/.test(specifier) ? `${specifier}.js` : specifier;
    const resolved = nextResolve(mapped, context);
    if (insideSrc && resolved.url.startsWith(SRC) && FAKE_SOURCES.has(resolved.url.slice(SRC.length))) {
      return { url: dataUrl(fakesOf(resolved.url)), shortCircuit: true };
    }
    return resolved;
  },
});

const { getSetupStatus } = await import('../../src/setup.js');

// --- The world a test builds ---------------------------------------------

const ACCOUNT = '5be24ad8b1653240376955d2'; // must never be found in an answer, a log line or an audit detail
const PUBLIC_KEY = 'q1Yf7Wm2bN0pR8sT4uV6xZ9aC3dE5gH7jK1lM3nP5rS';
const GATEWAY_ID = '7e0b6a1c9d2f4e3a8b5c6d7e8f9a0b1c';
const LESSON_TEXT = 'Every migration on payments-db sets lock_timeout.';

const response = (status, body) => new Response(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body), { status });

const freshWorld = () => {
  const world = {
    admin: true,
    requests: [],
    audit: [],
    settings: new Map(),
    logs: [],
    slots: Infinity,
    slotsTaken: 0,
    schemaReady: true,
    reads: [],
    projects: [
      { id: '10001', key: 'PAY', name: 'Payments', style: 'classic' },
      { id: '10002', key: 'OPS', name: 'Operations', style: 'classic' },
      { id: '10003', key: 'WEB', name: 'Web', style: 'classic' },
    ],
    samples: [{ id: '10042', key: 'PAY-1', fields: { summary: 'Sample incident with a secret summary', issuetype: { name: 'Task' }, labels: ['lessonlock-sample'] } }],
  };
  world.jira = async ({ as, path, method }) => {
    world.requests.push({ as, path, method });
    const [pathname, query = ''] = path.split('?');
    if (pathname === '/rest/api/3/mypermissions') {
      const key = new URLSearchParams(query).get('permissions');
      if (typeof world.admin === 'number') return response(world.admin, {});
      return response(200, { permissions: { [key]: { havePermission: key === 'ADMINISTER' && world.admin === true } } });
    }
    if (pathname === '/rest/api/3/project/search') return response(200, { values: world.projects, isLast: true });
    if (pathname === '/rest/api/3/search/jql') return response(200, { issues: world.samples });
    if (pathname === '/rest/api/3/status') return response(200, [{ id: '3', name: 'In Progress' }, { id: '10001', name: 'Done' }]);
    return response(404, {});
  };
  world.sql = (text, params) => {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (sql.startsWith('INSERT INTO audit_log')) {
      const [actor, action, issueId, lessonId, detail] = params;
      world.audit.push({ actor, action, issueId, lessonId, detail: detail ? JSON.parse(detail) : null, raw: detail });
      return { affectedRows: 1 };
    }
    if (sql.includes('FROM settings')) {
      world.reads.push('settings');
      let rows = [...world.settings].map(([setting_key, value_json]) => ({ setting_key, value_json }));
      const like = sql.match(/LIKE '([^']*)%'/);
      if (like) rows = rows.filter((row) => row.setting_key.startsWith(like[1]));
      else if (sql.includes(' IN (')) rows = rows.filter((row) => params.includes(row.setting_key));
      else if (sql.includes('setting_key = ?')) rows = rows.filter((row) => row.setting_key === params[0]);
      return rows;
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  const read = (name, value) => async () => {
    world.reads.push(name);
    return typeof value === 'function' ? value() : value;
  };
  world.fakes = {
    reserveAiRequest: async () => {
      if (world.slotsTaken >= world.slots) return false;
      world.slotsTaken += 1;
      return true;
    },
    aiUsedOn: read('aiUsedOn', () => world.slotsTaken),
    ensureSchema: async () => world.schemaReady,
    counts: read('counts', { proposed: 2, confirmed: 3, approvals: 1, notices: 0 }),
    listGateways: read('listGateways', [
      { gatewayId: GATEWAY_ID, name: 'Laptop of a developer', kind: 'local', publicKey: PUBLIC_KEY, createdAt: '2026-11-08T10:00:00.000Z', revokedAt: null, lastUsedAt: null },
      { gatewayId: 'b'.repeat(32), name: 'Old', kind: 'internal', publicKey: 'x'.repeat(43), createdAt: '2026-11-01T10:00:00.000Z', revokedAt: '2026-11-02T10:00:00.000Z', lastUsedAt: null },
    ]),
    listCompanionKeys: read('listCompanionKeys', [{ keyId: 'k1', label: 'Workspace of a team', publicKey: PUBLIC_KEY, revokedAt: null, lastWorkspace: 'team-space', lastRepository: 'payments' }]),
    listSightings: read('listSightings', [
      { projectKey: 'PAY', projectId: '10001', fromStatus: '3', toStatus: '10001', count: 4, firstSeen: '2026-11-10T10:00:00.000Z', lastSeen: '2026-11-20T10:00:00.000Z', lastCode: 'CLEARED', lastPass: true, lastIssueKey: 'PAY-7' },
    ]),
    listActivity: read('listActivity', [{ projectKey: 'OPS', projectId: '10002', approvals: 1, attestations: 2, lastAt: '2026-11-21T10:00:00.000Z' }]),
    listBypasses: read('listBypasses', []),
    lessonRows: read('lessonRows', [
      { id: 'L1', state: 'CONFIRMED', title: LESSON_TEXT, confirmedAt: '2026-11-10T10:00:00.000Z', components: ['payments-db'], sourceIssueId: '10042' },
      { id: 'L2', state: 'CONFIRMED', title: 'Second confirmed lesson text', confirmedAt: '2026-11-11T10:00:00.000Z', components: ['payments-db'], sourceIssueId: '10042' },
      { id: 'L3', state: 'CONFIRMED', title: 'Third', confirmedAt: '2026-11-12T10:00:00.000Z', components: ['web-cdn'], sourceIssueId: '10043' },
      { id: 'L4', state: 'PROPOSED', title: 'Proposed lesson text', components: ['payments-db'] },
      { id: 'L5', state: 'PROPOSED', title: 'Another proposal', components: ['payments-db'] },
      { id: 'L6', state: 'RETIRED', title: 'Retired lesson text', confirmedAt: '2026-11-09T10:00:00.000Z', components: ['payments-db'] },
    ]),
    recentClearanceRows: read('recentClearanceRows', {
      clearances: [
        { approvedAt: '2026-11-20T10:00:00.000Z', active: true, endedReason: null, stamp: { components: { 'payments-db': 2 }, lessons: ['L1', 'L2'], approvedBy: ACCOUNT } },
        { approvedAt: '2026-11-15T10:00:00.000Z', active: true, endedReason: null, stamp: { components: { 'web-cdn': 0 }, lessons: [] } },
        { approvedAt: '2026-11-12T10:00:00.000Z', active: false, endedReason: 'SUPERSEDED', stamp: { components: { 'payments-db': 1 } } },
      ],
      total: 3,
    }),
    allKnowledgeVersions: read('allKnowledgeVersions', { 'payments-db': 2, 'web-cdn': 1 }),
  };
  return world;
};

const inWorld = async (setup, body) => {
  const world = freshWorld();
  setup?.(world);
  const original = { log: console.log, error: console.error };
  console.log = (...args) => world.logs.push(args.join(' '));
  console.error = (...args) => world.logs.push(args.join(' '));
  globalThis.__world = world;
  try {
    return await body(world);
  } finally {
    console.log = original.log;
    console.error = original.error;
  }
};

const ROVO_CONTEXT = { accountId: ACCOUNT, agentId: 'agent-1', cloudId: 'cloud-1', moduleKey: 'lessonlock-agent' };
const MCP_CONTEXT = { cloudId: 'cloud-1', moduleKey: 'lessonlock-mcp' };

const levelsWithRowOff = (row) => {
  const levels = defaultLevels();
  levels[row] = { OPEN: { allowed: false, names: false, text: false }, FILTERED: { allowed: false, names: false, text: false }, SEALED: { allowed: false, names: false, text: false } };
  return JSON.stringify(levels);
};

// Nothing of the caller, of a gateway or companion key, of a work item's or a lesson's text leaks.
const assertNothingPrivate = (world, text) => {
  for (const secret of [ACCOUNT, PUBLIC_KEY, GATEWAY_ID, LESSON_TEXT, 'Sample incident with a secret summary', 'Laptop of a developer', 'Workspace of a team', 'team-space']) {
    assert.ok(!text.includes(secret), `the answer does not contain ${secret}`);
    for (const entry of world.audit) assert.ok(!(entry.raw ?? '').includes(secret), `no audit detail contains ${secret}`);
    for (const line of world.logs) assert.ok(!line.includes(secret), `no log line contains ${secret}`);
  }
};

// --- The handler ------------------------------------------------------------

for (const [who, context] of Object.entries({ rovo: ROVO_CONTEXT, mcp: MCP_CONTEXT })) {
  test(`${who}: an administrator gets the setup status, one slot is taken, and the request is an audited SENT entry`, async () => {
    await inWorld(null, async (world) => {
      const text = await getSetupStatus({ context });
      const answer = JSON.parse(text);
      assert.equal(answer.code, 'OK');
      assert.deepEqual(Object.keys(answer), ['code', 'readOnly', 'asOf', 'installed', 'notObserved', 'gateCoverage', 'moreProjects', 'settings', 'projects', 'gateways', 'companion', 'lessons', 'approvals']);
      assert.equal(world.slotsTaken, 1);
      // Asked of Jira as the caller.
      const permission = world.requests.find((request) => request.path.startsWith('/rest/api/3/mypermissions'));
      assert.equal(permission.as, 'user');
      assert.match(permission.path, /permissions=ADMINISTER/);
      assert.ok(world.requests.every((request) => request.as === 'user' && request.method !== 'PUT' && request.method !== 'DELETE'));
      assert.ok(world.requests.filter((request) => request.method === 'POST').every((request) => request.path === '/rest/api/3/search/jql'), 'the only POST is the search for sample work items');
      assert.equal(world.audit.length, 1);
      const [entry] = world.audit;
      assert.equal(entry.action, 'AI_ACCESS');
      assert.deepEqual(entry.detail, { client: who, purpose: 'setup', decision: 'SENT', bytes: text.length });
      assert.equal(entry.actor, context.accountId ?? null, 'the actor column as for every AI request; never in the detail');
      assert.equal(entry.issueId, null);
      assert.match(describeAudit({ action: entry.action, detail: entry.detail }).detail, /setup status for an administrator; setup status sent/);
      assertNothingPrivate(world, text);
    });
  });

  test(`${who}: a caller who is not a Jira administrator gets the code NOT_ADMIN and nothing else, audited as a refusal`, async () => {
    await inWorld((world) => { world.admin = false; }, async (world) => {
      const text = await getSetupStatus({ context });
      assert.equal(text, '{"code":"NOT_ADMIN"}');
      assert.deepEqual(world.requests.map((request) => request.path.split('?')[0]), ['/rest/api/3/mypermissions'], 'nothing but the permission is asked of Jira');
      assert.deepEqual(world.reads.filter((name) => name !== 'settings'), [], 'no store of the setup is read');
      assert.equal(world.audit.length, 1);
      assert.deepEqual(world.audit[0].detail, { client: who, purpose: 'setup', decision: 'DENIED', reason: 'NOT_ADMIN', bytes: text.length });
      assert.match(describeAudit({ action: 'AI_ACCESS', detail: world.audit[0].detail }).detail, /refused; not a Jira administrator/);
      assertNothingPrivate(world, text);
    });
  });

  test(`${who}: a permission check Jira does not answer counts as not an administrator`, async () => {
    await inWorld((world) => { world.admin = 500; }, async () => {
      assert.equal(await getSetupStatus({ context }), '{"code":"NOT_ADMIN"}');
    });
  });

  test(`${who}: the main switch off refuses before anything is asked of Jira, takes no slot, and is an audited denial`, async () => {
    await inWorld((world) => world.settings.set('aiEnabled', 'false'), async (world) => {
      const answer = JSON.parse(await getSetupStatus({ context }));
      assert.equal(answer.code, 'DISABLED');
      assert.match(answer.message, /AI assistants are disabled by the Jira administrator\./);
      assert.deepEqual(world.requests, []);
      assert.equal(world.slotsTaken, 0);
      assert.deepEqual([world.audit[0].detail.decision, world.audit[0].detail.reason, world.audit[0].detail.purpose, world.audit[0].detail.client], ['DENIED', 'DISABLED', 'setup', who]);
      assert.equal(world.audit[0].detail.row, undefined, 'the whole site, not one row');
    });
  });

  for (const row of ['rovo', 'external']) {
    test(`${who}: the ${row} row switched off refuses, whoever asks, since Lessonlock cannot tell the agent from an MCP client`, async () => {
      await inWorld((world) => world.settings.set('aiAccessLevels', levelsWithRowOff(row)), async (world) => {
        const answer = JSON.parse(await getSetupStatus({ context }));
        assert.equal(answer.code, 'DISABLED');
        assert.deepEqual(world.requests, []);
        assert.equal(world.slotsTaken, 0);
        assert.equal(world.audit[0].detail.row, row);
      });
    });
  }

  test(`${who}: the daily limit reached refuses with CAP before anything is asked of Jira`, async () => {
    await inWorld((world) => { world.settings.set('aiDailyCap', '5'); world.slots = 0; }, async (world) => {
      const answer = JSON.parse(await getSetupStatus({ context }));
      assert.equal(answer.code, 'CAP');
      assert.match(answer.message, /daily limit of 5 AI requests/);
      assert.deepEqual(world.requests, []);
      assert.deepEqual([world.audit[0].detail.decision, world.audit[0].detail.reason], ['DENIED', 'CAP']);
    });
  });
}

test('a stored AI setting that is not valid refuses with SETTING_INVALID and names the setting in the audit entry', async () => {
  await inWorld((world) => world.settings.set('aiDailyCap', '"many"'), async (world) => {
    const answer = JSON.parse(await getSetupStatus({ context: ROVO_CONTEXT }));
    assert.equal(answer.code, 'SETTING_INVALID');
    assert.deepEqual(world.requests, []);
    assert.deepEqual(world.audit[0].detail.settings, ['aiDailyCap']);
  });
});

test('a database still being set up answers SCHEMA_PENDING after the permission check', async () => {
  await inWorld((world) => { world.schemaReady = false; }, async (world) => {
    const answer = JSON.parse(await getSetupStatus({ context: ROVO_CONTEXT }));
    assert.equal(answer.code, 'SCHEMA_PENDING');
    assert.deepEqual(world.reads.filter((name) => name !== 'settings'), []);
  });
});

test('a store that fails answers UNAVAILABLE and sends the admin to the admin page, never a partial status', async () => {
  await inWorld((world) => { world.fakes.counts = async () => { throw new Error('database unavailable'); }; }, async (world) => {
    const answer = JSON.parse(await getSetupStatus({ context: ROVO_CONTEXT }));
    assert.deepEqual(Object.keys(answer), ['code', 'message']);
    assert.equal(answer.code, 'UNAVAILABLE');
    assert.match(answer.message, /Connected apps → Lessonlock for Jira/);
  });
});

test('the answer: checklist, coverage in the page\'s words, settings, projects, gateways, companion and counts as the stores give them', async () => {
  await inWorld((world) => {
    world.settings.set('allowSelfApproval', 'true');
    world.settings.set('defaultPrivacyLevel', '"OPEN"');
    world.settings.set('privacy.project.10002', '"SEALED"');
    world.settings.set('approverPermission', '"RESOLVE_ISSUES"');
    world.settings.set('lessonScope', '"project"');
    world.settings.set('gateSubtasks', 'false');
    world.settings.set('detectBypasses', 'true');
    world.settings.set('forgeLlmEnabled', 'true');
  }, async (world) => {
    const answer = JSON.parse(await getSetupStatus({ context: ROVO_CONTEXT }));
    assert.deepEqual(answer.installed.checklist.map(({ step, done }) => [step, done]), [
      ['component', true], ['gate', true], ['selfConfirmation', true], ['sampleData', true],
      ['lessonConfirmed', true], ['approved', true], ['expiryNotified', false],
    ]);
    assert.equal(answer.installed.lessonsConfirmed, 3);
    assert.equal(answer.installed.componentsSeen, 2);
    assert.equal(answer.installed.gateSeen, true);
    assert.equal(answer.notObserved, COVERAGE_EXPLAINED);
    const byKey = Object.fromEntries(answer.gateCoverage.map((row) => [row.key, row]));
    assert.equal(byKey.PAY.state, 'GATE_SEEN');
    assert.deepEqual(byKey.PAY.transitions, [{ from: 'In Progress', to: 'Done', runs: 4, lastSeen: '2026-11-20T10:00:00.000Z', lastCode: 'CLEARED' }]);
    assert.equal(byKey.OPS.state, 'GATE_NOT_SEEN');
    assert.equal(byKey.WEB.state, 'NOT_OBSERVED');
    assert.equal(byKey.WEB.note, NOT_OBSERVED_NOTE);
    assert.ok(!JSON.stringify(answer.gateCoverage).includes('PAY-7'), 'no work item key of a sighting');
    assert.deepEqual(answer.settings, {
      selfConfirmation: true,
      whoMayApprove: { permission: 'RESOLVE_ISSUES', rule: 'people with the Jira permission Resolve issues on the work item', invalid: false },
      lessonsApply: { scope: 'project', rule: 'Lessons apply only in the project of the incident they came from' },
      gateForSubtasks: false,
      overridesByProjectAdmins: false,
      defaultPrivacyLevel: 'OPEN',
      aiEnabled: true,
      rovoEnabled: true,
      mcpEnabled: true,
      aiDailyCap: 0,
      aiRequestsToday: 1,
      aiSettingsInvalid: [],
      bypassDetector: true,
      forgeLlmEnabled: true,
      forgeLlmDailyCap: 20,
      forgeLlmSettingsInvalid: [],
    });
    assert.deepEqual(answer.projects, [
      { key: 'PAY', name: 'Payments', privacyLevel: 'OPEN', followsDefault: true, aiAccessAdjusted: false },
      { key: 'OPS', name: 'Operations', privacyLevel: 'SEALED', followsDefault: false, aiAccessAdjusted: false },
      { key: 'WEB', name: 'Web', privacyLevel: 'OPEN', followsDefault: true, aiAccessAdjusted: false },
    ]);
    assert.deepEqual(answer.gateways, { active: 1, revoked: 1, kinds: { local: 1, internal: 0 } });
    assert.deepEqual(answer.companion, { paired: true, activeKeys: 1 });
    assert.deepEqual(answer.lessons, { confirmed: 3, proposed: 2, retired: 1 });
    assert.deepEqual({ ...answer.approvals, note: undefined }, { current: 1, expired: 1, ended: 1, read: 3, total: 3, truncated: false, note: undefined });
    assert.match(answer.approvals.note, /as they stand now/);
    assert.match(answer.readOnly, /read-only/);
    assertNothingPrivate(world, JSON.stringify(answer));
  });
});

// --- The pure parts ---------------------------------------------------------

const counter = (slots = Infinity) => {
  let taken = 0;
  return { reserve: async () => (taken < slots ? Boolean(++taken) : false), taken: () => taken };
};

test('decideSetupRequest: invalid settings, the Rovo row, the site switch, the external row, then the limit; a refusal takes no slot', async () => {
  const off = JSON.parse(levelsWithRowOff('rovo'));
  const offExternal = JSON.parse(levelsWithRowOff('external'));
  const cases = [
    [{ aiDailyCap: 'many' }, { allowed: false, reason: 'SETTING_INVALID', settings: ['aiDailyCap'] }],
    [{ aiEnabled: false }, { allowed: false, reason: 'DISABLED', scope: 'all' }],
    [{ aiAccessLevels: off }, { allowed: false, reason: 'DISABLED', scope: 'rovo' }],
    [{ aiAccessLevels: offExternal }, { allowed: false, reason: 'DISABLED', scope: 'external' }],
  ];
  for (const [stored, expected] of cases) {
    const store = counter();
    assert.deepEqual(await decideSetupRequest({ state: aiSettingsState(stored), reserve: store.reserve }), expected);
    assert.equal(store.taken(), 0);
  }
  const full = counter(0);
  assert.deepEqual(await decideSetupRequest({ state: aiSettingsState({ aiDailyCap: 3 }), reserve: full.reserve }), { allowed: false, reason: 'CAP', cap: 3 });
  const open = counter();
  assert.deepEqual(await decideSetupRequest({ state: aiSettingsState({}), reserve: open.reserve }), { allowed: true, row: 'external' });
  assert.equal(open.taken(), 1);
});

test('observedClient labels the audit entry by the agent ID and decides nothing', () => {
  assert.equal(observedClient({ context: { agentId: 'a' } }), 'rovo');
  assert.equal(observedClient({ context: {} }), 'mcp');
  assert.equal(observedClient(undefined), 'mcp');
});

test('setupStatus on a fresh site: nothing observed is said as such, never shown as done or covered', () => {
  const answer = setupStatus({
    settings: { defaultPrivacyLevel: 'FILTERED' },
    ai: aiSettingsState({}),
    provider: forgeLlmState({}),
    approver: { permission: null, invalid: false },
    projects: [{ id: '1', key: 'NEW', name: 'New' }],
    stats: { proposed: 0, confirmed: 0, approvals: 0, notices: 0 },
    coverage: [{ key: 'NEW', name: 'New', state: 'NONE', note: NOT_OBSERVED_NOTE, transitions: [], bypasses: [], activity: null }],
    map: { totals: { components: 0, confirmed: 0, proposed: 0, retired: 0 }, approvals: { read: 0, total: 0, current: 0, expired: 0, ended: 0, truncated: false } },
    now: new Date('2026-11-23T00:00:00.000Z'),
  });
  assert.deepEqual(answer.installed.checklist.map(({ step, done }) => [step, done]), [
    ['component', null], ['gate', null], ['selfConfirmation', false], ['sampleData', false],
    ['lessonConfirmed', false], ['approved', false], ['expiryNotified', false],
  ]);
  assert.match(answer.installed.checklist[1].note, /Not observed yet/);
  assert.equal(answer.installed.gateSeen, false);
  assert.deepEqual(answer.gateCoverage.map((row) => row.state), ['NOT_OBSERVED']);
  assert.match(answer.notObserved, /A project with nothing observed is not covered; it is not measured yet\./);
  assert.deepEqual(answer.gateways, { active: 0, revoked: 0, kinds: { local: 0, internal: 0 } });
  assert.deepEqual(answer.companion, { paired: false, activeKeys: 0 });
  assert.equal(answer.settings.whoMayApprove.rule, 'anyone who may edit the work item');
  assert.equal(answer.settings.gateForSubtasks, true);
  assert.equal(answer.settings.forgeLlmEnabled, false);
  assert.equal(answer.asOf, '2026-11-23T00:00:00.000Z');
  assert.deepEqual(Object.values(SETUP_CODES).sort(), ['CAP', 'DISABLED', 'NOT_ADMIN', 'OK', 'SCHEMA_PENDING', 'SETTING_INVALID', 'UNAVAILABLE']);
});
