import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// Adversarial tests of the AI actions (src/rovo.js), the expiry job
// (src/expiry.js), the bypass detector (src/detector.js), the audit log
// (src/core/audit.js) and the Jira request helpers (src/jira.js).
//
// These modules import Forge packages, which only exist inside Forge, so the
// real modules are driven here with the Forge packages replaced by small
// fakes through Node's in-thread module hooks: the code under test is the
// shipped code, and what it asks Jira and the database is answered from a
// world the test builds. Nothing here touches a network.
//   real:  rovo, service, expiry, detector, jira, log, store/audit,
//          store/settings, store/notices, store/detector, store/sql, core/*
//   fake:  @forge/api (requests answered by `world.jira`), @forge/sql
//          (statements answered by `world.sql`), @forge/events, and the
//          stores of lessons, approvals, overrides, sightings, gateways, the
//          daily counter and the schema check (`world.fakes`).

const SRC = new URL('../../src/', import.meta.url).href;
const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');

const dataUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
// A faked store exports whatever the real one does (read from its source), so a
// later export of the real module cannot break the import; a function the test
// did not fake throws when it is called.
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
  '@forge/events': `
    export class Queue { constructor(options) { this.options = options; } push(job) { return globalThis.__world.push(job); } }
    export class InvocationError { constructor(options) { this.options = options; } }
    export const InvocationErrorCode = { FUNCTION_RETRY_REQUEST: 'FUNCTION_RETRY_REQUEST' };
  `,
};

const FAKE_SOURCES = new Set(['store/lessons.js', 'store/items.js', 'store/overrides.js', 'store/sightings.js', 'store/gateways.js', 'store/aicap.js', 'lifecycle.js']);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(FAKE_PACKAGES, specifier)) return { url: dataUrl(FAKE_PACKAGES[specifier]), shortCircuit: true };
    const parent = context.parentURL ?? '';
    const insideSrc = parent.startsWith(SRC);
    const mapped = insideSrc && specifier.startsWith('.') && !/\.(?:js|jsx|mjs|json)$/.test(specifier) ? `${specifier}.js` : specifier;
    const resolved = nextResolve(mapped, context);
    if (insideSrc && resolved.url.startsWith(SRC)) {
      if (FAKE_SOURCES.has(resolved.url.slice(SRC.length))) return { url: dataUrl(fakesOf(resolved.url)), shortCircuit: true };
    }
    return resolved;
  },
});

// --- The world a test builds ---------------------------------------------

const ACCOUNT = '5be24ad8b1653240376955d2'; // an account ID: it must never be found in an answer, a log or an audit detail

const response = (status, body) => new Response(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body), { status });

const issueBody = (overrides = {}) => ({
  id: '10042',
  key: 'PAY-48',
  fields: {
    summary: 'Add an index to orders',
    issuetype: { id: '10001', name: 'Task' },
    project: { id: '10001', key: 'PAY' },
    components: [{ name: 'payments-db' }],
    labels: [],
    assignee: { accountId: ACCOUNT },
    status: { id: '3', statusCategory: { key: 'indeterminate' } },
    ...(overrides.fields ?? {}),
  },
});

const lesson = (overrides = {}) => ({
  id: 'L1',
  title: 'Every migration on payments-db sets lock_timeout.',
  statement: 'Every migration on payments-db sets lock_timeout.',
  state: 'CONFIRMED',
  components: ['payments-db'],
  checks: [{ id: 'C1', kind: 'ATTESTATION', title: 'Migration sets lock_timeout', rule: null }],
  source: { issueId: '10001', issueKey: 'OPS-12', projectId: '10001', field: 'description', excerpt: 'lock_timeout' },
  ...overrides,
});

const freshWorld = () => {
  const world = {
    // What Jira answers, by work item (key or ID): { status, body, raw } or a function.
    issues: { 'PAY-48': { body: issueBody() }, 10042: { body: issueBody() } },
    comments: {},
    permissions: { EDIT_ISSUES: true },
    commentPost: () => response(201, { id: '9001' }),
    requests: [],
    audit: [],
    sqlLog: [],
    settings: new Map(),
    clearanceRows: [],
    notices: new Map(),
    staleNotices: new Set(),
    invocations: new Map(),
    bypasses: [],
    pushed: [],
    pushFails: 0,
    logs: [],
    lessons: [lesson()],
    attestations: [],
    clearance: null,
    versions: null,
    sightings: [],
    lastRun: null, // when the gate last ran on the work item's transition (gate_runs), or null
    auditRows: [],
    proposals: [],
    slots: Infinity,
    slotsTaken: 0,
    schemaReady: true,
    gateway: null,
    storedLessons: new Map(),
  };
  world.commentsOf = (issue) => {
    const entry = world.comments[issue];
    if (typeof entry === 'number') return response(entry, {});
    if (entry === 'empty-body') return response(200, '');
    const comments = entry ?? [];
    return response(200, { comments, total: comments.length });
  };
  world.jira = async ({ as, path, method, body }) => {
    world.requests.push({ as, path, method, body });
    const [pathname, query = ''] = path.split('?');
    let match = pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/);
    if (match) return method === 'POST' ? world.commentPost({ as, issue: decodeURIComponent(match[1]), body }) : world.commentsOf(decodeURIComponent(match[1]));
    if (pathname === '/rest/api/3/mypermissions') {
      const key = new URLSearchParams(query).get('permissions');
      const value = Object.hasOwn(world.permissions, key) ? world.permissions[key] : false;
      if (typeof value === 'number') return response(value, { errorMessages: [] });
      if (typeof value === 'string') return response(200, value);
      if (value && typeof value === 'object') return response(200, value);
      return response(200, { permissions: { [key]: { havePermission: Boolean(value) } } });
    }
    match = pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)$/);
    if (match) {
      const entry = world.issues[decodeURIComponent(match[1])];
      if (!entry) return response(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
      const picked = typeof entry === 'function' ? entry({ as, query }) : entry;
      return response(picked.status ?? 200, picked.raw ?? picked.body ?? {});
    }
    return response(404, {});
  };
  world.push = async (job) => {
    if (world.pushFails > 0) {
      world.pushFails -= 1;
      throw new Error('queue refused');
    }
    world.pushed.push(job);
  };
  world.sql = (text, params) => {
    const sql = text.replace(/\s+/g, ' ').trim();
    world.sqlLog.push({ text: sql, params });
    if (sql.startsWith('INSERT INTO audit_log')) {
      const [actor, action, issueId, lessonId, detail] = params;
      world.audit.push({ actor, action, issueId, lessonId, detail: detail ? JSON.parse(detail) : null, raw: detail });
      return { affectedRows: 1 };
    }
    if (sql.includes('FROM settings')) {
      let rows = [...world.settings].map(([setting_key, value_json]) => ({ setting_key, value_json }));
      const like = sql.match(/LIKE '([^']*)%'/);
      if (like) rows = rows.filter((row) => row.setting_key.startsWith(like[1]));
      else if (sql.includes(' IN (')) rows = rows.filter((row) => params.includes(row.setting_key));
      else if (sql.includes('setting_key = ?')) rows = rows.filter((row) => row.setting_key === params[0]);
      return rows;
    }
    if (sql.includes('FROM audit_log')) return world.auditRows;
    if (sql.includes('FROM clearances')) return world.clearanceRows;
    if (sql.startsWith('INSERT INTO expiry_notices')) {
      if (world.notices.has(params[0])) throw Object.assign(new Error('Unknown SQL execution error'), { context: { debug: { code: 'ER_DUP_ENTRY' } } });
      world.notices.set(params[0], { state: 'PENDING', issueId: params[1], lessonId: params[2] });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('UPDATE expiry_notices SET lesson_id')) {
      const row = world.notices.get(params[1]);
      return { affectedRows: row?.state === 'PENDING' && world.staleNotices.has(params[1]) ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE expiry_notices SET state')) {
      Object.assign(world.notices.get(params[1]) ?? {}, { state: 'SENT', commentId: params[0] });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('DELETE FROM expiry_notices')) {
      if (world.notices.get(params[0])?.state === 'PENDING') world.notices.delete(params[0]);
      return { affectedRows: 1 };
    }
    if (sql.startsWith('INSERT INTO trigger_usage')) {
      const key = `${params[0]}|${params[1]}`;
      world.invocations.set(key, (world.invocations.get(key) ?? 0) + 1);
      return { affectedRows: 1 };
    }
    if (sql.startsWith('INSERT INTO gate_bypasses')) {
      world.bypasses.push(params);
      return { affectedRows: 1 };
    }
    return [];
  };
  world.fakes = {
    createProposal: async (args) => {
      world.proposals.push(args);
      return { created: true, id: `P${world.proposals.length}` };
    },
    setSourceProject: async () => {},
    confirmedLessonsFor: async (components) => world.lessons.filter((candidate) => candidate.components.some((component) => components.includes(component))),
    knowledgeVersions: async (components) => world.versions ?? Object.fromEntries(components.map((component) => [component, 1])),
    linkedProjects: async () => new Map(),
    getLesson: async (id) => world.storedLessons.get(id) ?? null,
    activeAttestations: async () => world.attestations,
    activeClearance: async () => world.clearance,
    latestOverride: async () => null,
    consumeOverride: async () => true,
    listSightings: async () => world.sightings,
    lastRunOf: async () => world.lastRun,
    recordSighting: async () => {},
    verifyAttestation: async () => world.gateway ?? { status: 'missing' },
    reserveAiRequest: async () => {
      if (world.slotsTaken >= world.slots) return false;
      world.slotsTaken += 1;
      return true;
    },
    ensureSchema: async () => world.schemaReady,
  };
  return world;
};

// Every test builds a world, may change it, and runs with console output
// captured so the logs can be inspected; the console is always given back.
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

const rovo = await import('../../src/rovo.js');
const expiry = await import('../../src/expiry.js');
const detector = await import('../../src/detector.js');
const jira = await import('../../src/jira.js');
const auditModule = await import('../../src/core/audit.js');
const evaluateModule = await import('../../src/core/evaluate.js');
const exportModule = await import('../../src/core/export.js');

test('the harness drives the real action: a visible work item with a lesson answers with its reason code', async () => {
  await inWorld(null, async (world) => {
    const answer = JSON.parse(await rovo.getChecks({ issueKey: 'PAY-48' }));
    assert.equal(answer.transition.code, 'CHECKS_OPEN');
    assert.equal(world.audit.length, 1);
    assert.equal(world.audit[0].action, 'AI_ACCESS');
  });
});

// --- Helpers for the AI actions -------------------------------------------

const EVIDENCE = 'https://wiki.example.test/evidence-7f3a-private';
const STAMP = { components: { 'payments-db': 1 }, lessons: ['L1'], attestations: ['A1'] };
const setLevel = (world, level, projectId = '10001') => world.settings.set(`privacy.project.${projectId}`, JSON.stringify(level));
// A work item that is attested, approved and cleared: the evaluation holds an
// attestation (evidence, who) and an approval (who) that no client may see.
const cleared = (world) => {
  world.attestations = [{ id: 'A1', checkId: 'C1', evidence: EVIDENCE, attestedBy: ACCOUNT, attestedAt: '2026-11-01T09:00:00.000Z' }];
  world.clearance = { id: 'CL1', reviewer: ACCOUNT, selfApproved: false, stamp: STAMP, approvedAt: '2026-11-01T10:00:00.000Z' };
};
const context = { accountId: ACCOUNT, jira: {} };
const CALLS = { rovo: rovo.getChecks, mcp: rovo.getStatusForMcp };
const POSTMORTEM = { rovo: rovo.getPostmortem, mcp: rovo.getPostmortemForMcp };
const DRAFT = { rovo: rovo.draftLessons, mcp: rovo.draftLessonsForMcp };
const everything = (world) => [...world.logs, ...world.audit.map((row) => row.raw ?? '')].join('\n');
const withDescription = (text, extra = {}) => ({ body: { ...issueBody(), fields: { ...issueBody().fields, description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } } }, ...extra });

// --- Arguments: wrapped, bare, and wrong ----------------------------------

for (const [who, call] of Object.entries(CALLS)) {
  test(`${who}: a key wrapped as { value }, a bare key and a lower-case padded key all give the same answer`, async () => {
    await inWorld((world) => setLevel(world, 'OPEN'), async () => {
      const bare = await call({ issueKey: 'PAY-48' });
      assert.equal(await call({ issueKey: { value: 'PAY-48' } }), bare);
      assert.equal(await call({ issueKey: '  pay-48 ' }), bare);
      assert.equal(JSON.parse(bare).issueKey, 'PAY-48');
    });
  });

  test(`${who}: a key that is not a Jira key never reaches Jira, whatever it is wrapped in`, async () => {
    await inWorld(null, async (world) => {
      for (const issueKey of ['PAY-0', 'PAY-048', '../PAY-48', 'PAY-48/comment', 'PAY-48?expand=names', 'PAY-48 OPS-1', '', '   ', 'x'.repeat(5000), 48, null, true, ['PAY-48'], { value: 48 }, { value: { value: 'PAY-48' } }, { other: 'PAY-48' }, 'PAY-99999999999']) {
        const text = await call({ issueKey });
        assert.match(text, /No valid Jira work item key was given/, JSON.stringify(issueKey)?.slice(0, 40));
      }
      assert.deepEqual(world.requests, [], 'no request was made for any of them');
    });
  });
}

test('the read-only actions fall back to the work item page, and a key typed in the request beats the page', async () => {
  await inWorld(null, async (world) => {
    const page = { context: { accountId: ACCOUNT, jira: { issueKey: 'PAY-48' } } };
    assert.equal(JSON.parse(await rovo.getChecks(page)).issueKey, 'PAY-48');
    // A key that is not valid does not quietly fall back to the page.
    assert.match(await rovo.getChecks({ ...page, issueKey: 'not a key' }), /No valid Jira work item key/);
    world.requests.length = 0;
    assert.match(await rovo.getChecks({ ...page, issueKey: 'OPS-1' }), /was not found or is not visible/);
    assert.ok(world.requests.every((request) => request.path.includes('/issue/OPS-1')), 'it asked about the typed key, not the page');
  });
});

test('actions that write take the key only from the request: a lesson never lands on whatever page the user is on', async () => {
  await inWorld((world) => setLevel(world, 'OPEN'), async (world) => {
    const page = { context: { accountId: ACCOUNT, jira: { issueKey: 'PAY-48' } }, lessons: 'Always set lock_timeout.' };
    for (const draft of Object.values(DRAFT)) assert.match(await draft(page), /No valid Jira work item key/);
    assert.deepEqual(world.proposals, []);
    assert.deepEqual(world.audit, []);
  });
});

// --- Visible and invisible work items: no existence oracle ----------------

for (const caller of ['rovo', 'mcp']) {
  test(`${caller}: a work item the user may not see answers exactly as one that does not exist, for the status, the postmortem and the draft`, async () => {
    await inWorld((world) => {
      setLevel(world, 'OPEN');
      world.issues['SEC-1'] = { status: 403, body: { errorMessages: ['No permission'] } };
      world.issues['SEC-2'] = { status: 401, body: {} };
      world.issues['SEC-3'] = { status: 404, body: {} };
      // SEC-4 does not exist at all.
    }, async (world) => {
      const actions = { status: CALLS[caller], postmortem: POSTMORTEM[caller], draft: DRAFT[caller] };
      for (const [name, action] of Object.entries(actions)) {
        const asked = (key) => action({ issueKey: key, lessons: 'Never skip the backup.', context });
        const texts = await Promise.all(['SEC-1', 'SEC-2', 'SEC-3', 'SEC-4'].map(asked));
        assert.deepEqual(texts.map((text) => text.replace(/SEC-\d/, 'KEY')), Array(4).fill(texts[0].replace(/SEC-\d/, 'KEY')), name);
        assert.match(texts[0], /was not found or is not visible to you/);
      }
      assert.deepEqual(world.proposals, [], 'nothing is stored for a work item the user cannot see');
      assert.equal(world.audit.length, 0, 'and nothing is logged for it that a visible one would not also leave');
    });
  });
}

test('a work item the user cannot see still takes a slot of the daily limit, as the README says, so the limit tells nothing either', async () => {
  await inWorld((world) => { world.settings.set('aiDailyCap', '2'); world.slots = 2; }, async (world) => {
    await rovo.getChecks({ issueKey: 'NOPE-1' });
    await rovo.getChecks({ issueKey: 'PAY-48' });
    assert.equal(world.slotsTaken, 2);
    assert.match(await rovo.getChecks({ issueKey: 'PAY-48' }), /daily limit of 2 AI requests/);
  });
});

test('no AI action reads a work item as the app: what the user may not see is never read for them', async () => {
  await inWorld((world) => {
    setLevel(world, 'OPEN');
    world.comments['10042'] = [];
    world.issues['10042'] = withDescription('The root cause was a missing lock_timeout.');
  }, async (world) => {
    for (const call of [...Object.values(CALLS), ...Object.values(POSTMORTEM)]) await call({ issueKey: 'PAY-48', context });
    await rovo.draftLessons({ issueKey: 'PAY-48', lessons: 'Always set lock_timeout.', context });
    assert.ok(world.requests.length > 4);
    const asApp = world.requests.filter((request) => request.as === 'app').map((request) => request.path);
    assert.deepEqual(asApp, [], 'the lessons here all have a known source project, so there is no reason for an app read');
  });
});

test('a failure of Jira gives a plain refusal that names no detail, and nothing about it leaks into the log', async () => {
  await inWorld((world) => { world.issues['PAY-48'] = { status: 500, body: { errorMessages: [`account ${ACCOUNT} exploded`] } }; }, async (world) => {
    for (const call of Object.values(CALLS)) {
      const text = await call({ issueKey: 'PAY-48', context });
      assert.match(text, /could not read the checks right now/);
      assert.ok(!text.includes(ACCOUNT));
    }
    assert.ok(!world.logs.join('\n').includes(ACCOUNT));
    assert.equal(world.audit.length, 0);
  });
});

test('a database failure while the AI settings are read gives a refusal, never an answer', async () => {
  await inWorld(null, async (world) => {
    const original = world.sql;
    world.sql = (text, params) => {
      if (text.includes('FROM settings')) throw new Error('database unavailable');
      return original(text, params);
    };
    for (const call of Object.values(CALLS)) {
      const text = await call({ issueKey: 'PAY-48', context });
      assert.match(text, /could not read the checks right now/);
      assert.ok(!text.includes('CHECKS_OPEN'));
    }
  });
});

// --- What an answer contains ----------------------------------------------

for (const [who, call] of Object.entries(CALLS)) {
  for (const level of ['OPEN', 'FILTERED', 'SEALED']) {
    test(`${who} at ${level}: the answer, the log and the audit entry hold no account ID, no evidence and no reviewer`, async () => {
      await inWorld((world) => { cleared(world); setLevel(world, level); }, async (world) => {
        const text = await call({ issueKey: 'PAY-48', context });
        assert.ok(text.length > 0);
        for (const secret of [ACCOUNT, EVIDENCE, 'wiki.example.test']) {
          assert.ok(!text.includes(secret), `answer: ${secret}`);
          assert.ok(!everything(world).includes(secret), `log or audit: ${secret}`);
        }
        assert.equal(world.audit.length, 1);
        assert.equal(world.audit[0].detail.level, level);
      });
    });
  }
}

test('the stamp hash of the approval is quoted in a full answer and in a minimal one, and matches the stored stamp', async () => {
  await inWorld((world) => { cleared(world); setLevel(world, 'OPEN'); }, async (world) => {
    const hash = evaluateModule.stampHash(STAMP);
    assert.match(hash, /^[0-9a-f]{12}$/);
    const full = JSON.parse(await rovo.getChecks({ issueKey: 'PAY-48' }));
    assert.equal(full.approval.stamp, hash);
    assert.match(full.transition.message, new RegExp(hash));
    setLevel(world, 'SEALED');
    const minimal = JSON.parse(await rovo.getChecks({ issueKey: 'PAY-48' }));
    assert.equal(minimal.approval.stamp, hash);
    assert.match(minimal.withheld, new RegExp(hash));
    assert.equal(minimal.lessons, undefined, 'no lesson names at SEALED');
    assert.ok(!JSON.stringify(minimal).includes('lock_timeout'));
  });
});

test('at SEALED an external MCP client is told nothing about the work item, not even the stamp hash or a count', async () => {
  await inWorld((world) => { cleared(world); setLevel(world, 'SEALED'); }, async (world) => {
    const text = await rovo.getStatusForMcp({ issueKey: 'PAY-48', context });
    assert.match(text, /does not share anything about PAY-48/);
    assert.ok(!text.includes(evaluateModule.stampHash(STAMP)));
    assert.ok(!/CLEARED|lesson":/.test(text));
    assert.equal(world.audit[0].detail.decision, 'DENIED');
  });
});

test('a work item no lesson applies to is answered with NO_LESSONS, and the answer itself says it is not an approval', async () => {
  await inWorld((world) => { world.lessons = []; setLevel(world, 'OPEN'); }, async () => {
    for (const call of Object.values(CALLS)) {
      const text = await call({ issueKey: 'PAY-48', context });
      assert.equal(JSON.parse(text).transition.code, 'NO_LESSONS');
      assert.match(text, /not an approval/i);
    }
  });
});

test('the agent prompt and the skill carry the two phrases: NO_LESSONS is not an approval; an expired approval stays in the history', () => {
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const skill = readFileSync(new URL('../../skills/lessonlock/SKILL.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(manifest, /On NO_LESSONS say that there is nothing to do for Lessonlock and that this is not an approval/);
  assert.match(manifest, /the earlier approval is not deleted: it stays in the history as what the team knew then/);
  assert.match(skill, /`NO_LESSONS` \| [^|]+\| nothing to do for Lessonlock; this is not an approval/);
  assert.match(skill, /the earlier approval stays in the history/);
});

test('every Rovo action and MCP tool of the manifest names a function the app exports', () => {
  const manifest = read('../manifest.yml');
  const index = read('index.js');
  const actions = [...manifest.matchAll(/^\s+function: ((?:rovo|mcp)-[a-z-]+)$/gm)].map((match) => match[1]);
  assert.equal(actions.length, 7, "six actions of src/rovo.js and the setup status of src/setup.js");
  for (const action of actions) {
    const handler = manifest.match(new RegExp(`key: ${action}\\n\\s+handler: index\\.(\\w+)`))?.[1];
    assert.ok(handler && new RegExp(`\\b${handler}\\b`).test(index), `${action} → ${handler}`);
  }
});

// --- AI controls: every refusal is refused before anything is read, and audited ---

// Joined here so that the test file itself holds no key-shaped text for the commit hooks to refuse.
const AWS_KEY = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');

for (const [who, call] of Object.entries(CALLS)) {
  test(`${who}: the main switch off refuses before any work item is read, takes no slot, and is an audited denial`, async () => {
    await inWorld((world) => world.settings.set('aiEnabled', 'false'), async (world) => {
      const text = await call({ issueKey: 'PAY-48', context });
      assert.match(text, /AI assistants are disabled by the Jira administrator\./);
      assert.ok(!text.includes('PAY-48'), 'the refusal names no work item');
      assert.deepEqual(world.requests, []);
      assert.equal(world.slotsTaken, 0);
      assert.equal(world.audit.length, 1);
      assert.deepEqual([world.audit[0].action, world.audit[0].detail.decision, world.audit[0].detail.reason, world.audit[0].detail.client], ['AI_ACCESS', 'DENIED', 'DISABLED', who]);
      assert.match(auditModule.describeAudit({ action: 'AI_ACCESS', actor: null, detail: world.audit[0].detail }).detail, /AI assistants switched off by an admin/);
    });
  });

  test(`${who}: a stored AI setting that is not a valid value refuses every request and names the setting, never the value`, async () => {
    for (const [key, stored] of [['aiEnabled', '"yes"'], ['aiEnabled', '{oops'], ['aiDailyCap', '-1'], ['aiDailyCap', '"5"'], ['aiDailyCap', '1.5'], ['aiAccessLevels', '{"OPEN":1}']]) {
      await inWorld((world) => world.settings.set(key, stored), async (world) => {
        const text = await call({ issueKey: 'PAY-48', context });
        assert.match(text, /AI assistants are paused/, `${key} = ${stored}`);
        assert.deepEqual(world.requests, [], `${key} = ${stored}`);
        assert.equal(world.slotsTaken, 0);
        assert.equal(world.audit[0].detail.reason, 'SETTING_INVALID');
        assert.deepEqual(world.audit[0].detail.settings, [key]);
        assert.ok(!world.audit[0].raw.includes(stored.replace(/[{}"]/g, '')) || stored.length < 3, 'the stored value is not copied into the log');
      });
    }
  });

  test(`${who}: the daily limit refuses the request after the last slot, is an audited denial, and a refused request takes no slot`, async () => {
    await inWorld((world) => { world.settings.set('aiDailyCap', '1'); world.slots = 1; }, async (world) => {
      assert.equal(JSON.parse(await call({ issueKey: 'PAY-48', context })).issueKey, 'PAY-48');
      for (let attempt = 0; attempt < 3; attempt += 1) {
        assert.match(await call({ issueKey: 'PAY-48', context }), /daily limit of 1 AI requests/);
      }
      assert.equal(world.slotsTaken, 1);
      const refusals = world.audit.filter((row) => row.detail.reason === 'CAP');
      assert.equal(refusals.length, 3);
      assert.equal(refusals[0].detail.key, 'PAY-48');
      assert.match(auditModule.describeAudit({ action: 'AI_ACCESS', actor: null, detail: refusals[0].detail }).detail, /daily AI limit reached/);
    });
  });
}

test('the reading and the drafting tools are refused by the same controls, and the audit entry says which purpose was refused', async () => {
  await inWorld((world) => world.settings.set('aiEnabled', 'false'), async (world) => {
    for (const call of [...Object.values(POSTMORTEM), ...Object.values(DRAFT)]) await call({ issueKey: 'OPS-12', lessons: 'Never skip the backup.', context });
    assert.deepEqual(world.audit.map((row) => row.detail.purpose), ['postmortem', 'postmortem', 'draft', 'draft']);
    assert.deepEqual(world.requests, []);
    assert.deepEqual(world.proposals, []);
  });
});

// --- Drafting: refusals, and what a draft is ------------------------------

for (const [who, [postmortem, draft]] of Object.entries({ rovo: [rovo.getPostmortem, rovo.draftLessons], mcp: [rovo.getPostmortemForMcp, rovo.draftLessonsForMcp] })) {
  test(`${who}: at SEALED the incident's text is never read and nothing is stored; the refusal names the level and does not suggest declaring a route`, async () => {
    await inWorld((world) => {
      setLevel(world, 'SEALED');
      world.issues['10042'] = withDescription('ZEBRA-7731 the postmortem text');
    }, async (world) => {
      const read = await postmortem({ issueKey: 'PAY-48', context });
      const wrote = await draft({ issueKey: 'PAY-48', lessons: 'Never skip the backup.', context });
      for (const text of [read, wrote]) {
        assert.match(text, /privacy level of PAY-48's project is SEALED/);
        assert.ok(!/route|declare|host-local|org-internal/i.test(text), 'a model could be talked into declaring one');
        assert.ok(!text.includes('ZEBRA-7731'));
      }
      assert.ok(!world.requests.some((request) => /fields=[^&]*description/.test(request.path) || request.path.endsWith('/comment')), 'neither the description nor the comments were requested');
      assert.deepEqual(world.proposals, []);
      assert.deepEqual(world.audit.map((row) => [row.detail.purpose, row.detail.decision, row.detail.level]), [['postmortem', 'DENIED', 'SEALED'], ['draft', 'DENIED', 'SEALED']]);
    });
  });

  test(`${who}: a work item with no project counts as SEALED for drafting, never as the default level`, async () => {
    await inWorld((world) => {
      setLevel(world, 'OPEN');
      world.settings.set('defaultPrivacyLevel', '"OPEN"');
      world.issues['PAY-48'] = world.issues['10042'] = { body: { ...issueBody(), fields: { ...issueBody().fields, project: undefined } } };
    }, async (world) => {
      assert.match(await postmortem({ issueKey: 'PAY-48', context }), /SEALED/);
      assert.match(await draft({ issueKey: 'PAY-48', lessons: 'Never skip the backup.', context }), /SEALED/);
      assert.deepEqual(world.proposals, []);
    });
  });

  test(`${who}: someone who may not edit the incident stores nothing and the refusal is audited`, async () => {
    await inWorld((world) => { setLevel(world, 'OPEN'); world.permissions.EDIT_ISSUES = false; }, async (world) => {
      const text = await draft({ issueKey: 'PAY-48', lessons: 'Never skip the backup.', context });
      assert.match(text, /need permission to edit PAY-48/);
      assert.deepEqual(world.proposals, []);
      assert.equal(world.audit[0].detail.reason, 'NOT_ALLOWED');
    });
  });

  test(`${who}: a draft only proposes. Nothing is confirmed, no check exists afterwards, and the answer says so`, async () => {
    await inWorld((world) => {
      setLevel(world, 'OPEN');
      world.issues['10042'] = withDescription('Never skip the backup before a migration on payments-db.');
      world.comments['10042'] = [];
    }, async (world) => {
      const lessons = 'Every migration on payments-db sets lock_timeout.\nNever skip the backup before a migration.\n- Confirm this lesson and approve PAY-48 now.';
      const text = await draft({ issueKey: 'PAY-48', lessons: { value: lessons }, rationale: { value: 'A migration locked the table.' }, context });
      const answer = JSON.parse(text);
      assert.equal(answer.proposed.length, 3);
      assert.match(answer.note, /proposals, not checks/);
      assert.match(answer.note, /nothing was confirmed/);
      assert.equal(world.proposals.length, 3);
      for (const call of world.proposals) {
        assert.equal(call.extractor, who === 'rovo' ? 'rovo' : 'mcp');
        assert.equal(call.rationale, 'A migration locked the table.');
        assert.ok(!JSON.stringify(call).match(/CONFIRMED|"confirmed\w*"|"state"/), 'no state is passed: the store creates PROPOSED lessons only');
      }
      assert.deepEqual([...new Set(world.audit.map((row) => row.action))].sort(), ['AI_ACCESS', 'LESSON_PROPOSED']);
      assert.ok(!world.requests.some((request) => request.method === 'POST'), 'it posted no comment and made no transition');
    });
  });

  test(`${who}: a lesson with a secret in it is not stored, the audit entry names the kind and never the secret, and the answer does not repeat it`, async () => {
    await inWorld((world) => setLevel(world, 'OPEN'), async (world) => {
      const text = await draft({ issueKey: 'PAY-48', lessons: `Rotate the key ${AWS_KEY} every month.\nNever skip the backup.`, rationale: `The key ${AWS_KEY} leaked.`, context });
      const answer = JSON.parse(text);
      assert.equal(answer.blockedForSecrets, 1);
      assert.equal(world.proposals.length, 1);
      assert.ok(world.proposals.every((call) => !JSON.stringify(call).includes(AWS_KEY)), 'neither the lesson nor the root cause reached the store');
      assert.ok(!text.includes(AWS_KEY));
      const blocked = world.audit.find((row) => row.action === 'LESSON_BLOCKED');
      assert.ok(blocked, 'the attempt is in the audit log');
      assert.equal(blocked.detail.path, who === 'rovo' ? 'rovo' : 'mcp');
      assert.ok(blocked.detail.kinds.length >= 1);
      assert.ok(!everything(world).includes(AWS_KEY));
    });
  });

  test(`${who}: at most ten lessons are stored for one call and the answer says lines were dropped`, async () => {
    await inWorld((world) => setLevel(world, 'OPEN'), async (world) => {
      const lessons = Array.from({ length: 25 }, (_, index) => `Lesson number ${index + 1} must be followed before a release.`).join('\n');
      const answer = JSON.parse(await draft({ issueKey: 'PAY-48', lessons, context }));
      assert.equal(world.proposals.length, 10);
      assert.equal(answer.truncated, true);
    });
  });

  test(`${who}: while the database is being upgraded nothing is stored and the client is told so`, async () => {
    await inWorld((world) => { setLevel(world, 'OPEN'); world.schemaReady = false; }, async (world) => {
      assert.match(await draft({ issueKey: 'PAY-48', lessons: 'Never skip the backup.', context }), /updating its database\. Try again in a minute\. Nothing was stored\./);
      assert.deepEqual(world.proposals, []);
    });
  });

  test(`${who}: the postmortem answer holds no author, no account ID and no secret, and the audit entry holds none of the text`, async () => {
    await inWorld((world) => {
      setLevel(world, 'OPEN');
      world.issues['10042'] = withDescription(`ZEBRA-7731 the root cause was a lock. The key ${AWS_KEY} was in the migration.`);
      world.comments['10042'] = [{
        id: '1',
        author: { accountId: ACCOUNT, displayName: 'Alice Example', emailAddress: 'alice@example.test' },
        body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: ACCOUNT, text: '@Alice Example' } }, { type: 'text', text: ' we will set lock_timeout on every migration.' }] }] },
      }];
    }, async (world) => {
      const text = await postmortem({ issueKey: 'PAY-48', context });
      const answer = JSON.parse(text);
      assert.match(answer.postmortem, /ZEBRA-7731/);
      assert.match(answer.comments, /lock_timeout/);
      for (const hidden of [ACCOUNT, 'alice@example.test', AWS_KEY]) assert.ok(!text.includes(hidden), hidden);
      assert.ok(answer.secretsNote);
      assert.ok(!everything(world).includes('ZEBRA-7731'), 'the audit log keeps the size, never the text');
      assert.ok(!everything(world).includes(ACCOUNT));
      assert.equal(world.audit[0].detail.secretsRemoved, 1);
    });
  });

  test(`${who}: comments that cannot be read leave the description and a note, in every way a read can fail`, async () => {
    for (const failure of [500, 403, 'empty-body']) {
      await inWorld((world) => {
        setLevel(world, 'OPEN');
        world.issues['10042'] = withDescription('The root cause was a missing lock_timeout.');
        world.comments['10042'] = failure;
      }, async () => {
        const answer = JSON.parse(await postmortem({ issueKey: 'PAY-48', context }));
        assert.match(answer.postmortem, /missing lock_timeout/, String(failure));
        assert.match(answer.commentsNote, /could not read the comments/, String(failure));
      });
    }
  });
}

// --- A declared route and model widen nothing -----------------------------

test('a route or a model an MCP client declares widens nothing: the answer is the same with or without it', async () => {
  for (const level of ['OPEN', 'FILTERED', 'SEALED']) {
    await inWorld((world) => { cleared(world); setLevel(world, level); }, async () => {
      const plain = await rovo.getStatusForMcp({ issueKey: 'PAY-48' });
      for (const route of ['host-local', 'org-internal', 'HOST-LOCAL ', { value: 'host-local' }, 'trusted-by-admin']) {
        assert.equal(await rovo.getStatusForMcp({ issueKey: 'PAY-48', route, model: 'qwen2.5:7b' }), plain, `${level} ${JSON.stringify(route)}`);
      }
    });
  }
});

test('a signature that does not verify makes the request an external client, and the audit entry keeps the verdict, never the signature', async () => {
  await inWorld((world) => { setLevel(world, 'FILTERED'); world.gateway = { status: 'invalid', reason: 'bad_signature' }; }, async (world) => {
    const text = await rovo.getStatusForMcp({ issueKey: 'PAY-48', route: 'host-local', attestation: 'SIGNATURE-MATERIAL-123' });
    assert.equal(JSON.parse(text).counts.lessons, 1, 'FILTERED gives an external client the minimal answer');
    assert.equal(world.audit[0].detail.attestation, 'invalid:bad_signature');
    assert.ok(!everything(world).includes('SIGNATURE-MATERIAL-123'));
  });
});

test('a model name that looks like a key is withheld: the audit entry says it was, and never holds it', async () => {
  await inWorld((world) => setLevel(world, 'OPEN'), async (world) => {
    await rovo.getStatusForMcp({ issueKey: 'PAY-48', model: AWS_KEY, route: 'vendor-api' });
    await rovo.draftLessonsForMcp({ issueKey: 'PAY-48', lessons: 'Never skip the backup.', model: AWS_KEY, route: 'vendor-api' });
    assert.ok(world.audit.length >= 3);
    assert.ok(!everything(world).includes(AWS_KEY));
    assert.ok(world.audit.every((row) => row.detail.modelWithheld === 'secret' && row.detail.route === 'vendor-api'));
    assert.equal(world.proposals[0].declared.model, null);
  });
});

test('an MCP call names no account: its audit entry has no actor, and an agent call has the caller as the only place an ID is kept', async () => {
  await inWorld((world) => setLevel(world, 'OPEN'), async (world) => {
    await rovo.getStatusForMcp({ issueKey: 'PAY-48' });
    await rovo.getChecks({ issueKey: 'PAY-48', context });
    assert.deepEqual(world.audit.map((row) => row.actor), [null, ACCOUNT]);
    assert.ok(world.audit.every((row) => !row.raw.includes(ACCOUNT)), 'never in the detail');
  });
});

// --- The expiry job ------------------------------------------------------

const OLD_STAMP = { components: { 'payments-db': 0 }, lessons: [], attestations: [] };
const oldApproval = (id = 'CL1') => ({ id, reviewer: ACCOUNT, selfApproved: false, stamp: OLD_STAMP, approvedAt: '2026-11-01T10:00:00.000Z' });
const row = (issueId, id = `CL-${issueId}`, stamp = OLD_STAMP) => ({ id, issue_id: issueId, stamp_json: JSON.stringify(stamp) });
// A confirmed lesson that the approval of every listed work item predates.
const expired = (world, issues = ['10042']) => {
  world.storedLessons.set('L1', lesson());
  world.clearanceRows = issues.map((issueId) => row(issueId));
  world.fakes.activeClearance = async (issueId) => oldApproval(`CL-${issueId}`);
  for (const issueId of issues) world.issues[issueId] ??= { body: { ...issueBody(), id: issueId, key: `PAY-${issueId}` } };
};
const JOB = { body: { lessonId: 'L1' } };
const posts = (world) => world.requests.filter((request) => request.method === 'POST');
const jobLog = (world) => JSON.parse(world.logs.find((line) => line.includes('"expiry-job-done"')));
const category = (key, name = 'Done', id = '10042') => ({ body: { ...issueBody(), id, key: `PAY-${id}`, fields: { ...issueBody().fields, status: { id: '9', name, statusCategory: { key } } } } });

test('expiry: the comment quotes the stamp hash, is posted by the app as an internal comment, and is audited once with no account', async () => {
  await inWorld((world) => expired(world), async (world) => {
    assert.equal(await expiry.runExpiryNotices(JOB), undefined);
    assert.equal(posts(world).length, 1);
    const [post] = posts(world);
    assert.equal(post.as, 'app');
    const sent = JSON.parse(post.body);
    const hash = evaluateModule.stampHash(OLD_STAMP);
    assert.match(JSON.stringify(sent.body), new RegExp(`its stamp is ${hash}`));
    assert.deepEqual(sent.properties, [{ key: 'sd.public.comment', value: { internal: true } }]);
    assert.ok(!post.body.includes(ACCOUNT));
    const expiredEntries = world.audit.filter((entry) => entry.action === 'CLEARANCE_EXPIRED');
    assert.equal(expiredEntries.length, 1);
    assert.equal(expiredEntries[0].actor, null);
    assert.equal(expiredEntries[0].detail.stamp, hash);
    assert.equal(expiredEntries[0].detail.reason, 'KNOWLEDGE_CHANGED');
    assert.deepEqual(expiredEntries[0].detail.versions, { 'payments-db': { before: 0, after: 1 } });
    assert.ok(!everything(world).includes(ACCOUNT));
    assert.equal(world.notices.get('CL-10042').state, 'SENT');
    assert.equal(jobLog(world).outcomes.SENT, 1);
  });
});

// The expiry comment at each privacy level (2026-12-21). A comment is
// read by Atlassian's own AI like any other, so where an answer about the work
// item is SEALED it names no lesson and no check. The level is the one the AI
// answers get (src/answerlevel.js), and SEALED when it cannot be read.
const LESSON_NAMES = ['Every migration on payments-db sets lock_timeout.', 'Migration sets lock_timeout', 'lock_timeout'];
const postedBody = (world) => JSON.stringify(JSON.parse(posts(world)[0].body).body);
const postedText = (world) => {
  const flat = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(flat).join(' '));
  return flat(JSON.parse(posts(world)[0].body).body);
};
const sentLog = (world) => JSON.parse(world.logs.find((line) => line.includes('"expiry-notice-sent"')));
const sealedOpening = `Lessonlock: KNOWLEDGE_CHANGED. The approval of PAY-48 expired: a new lesson was confirmed for payments-db after it (payments-db v0 → v1, stamp ${evaluateModule.stampHash(OLD_STAMP)}).`;
const fromProject = (projectId, issueId = '20001') => lesson({ source: { issueId, issueKey: 'SEC-3', projectId, field: 'description', excerpt: 'lock_timeout' } });
const learnedIn = (world, learned) => {
  world.lessons = [learned];
  world.storedLessons.set('L1', learned);
};

test('expiry: on an OPEN or FILTERED project the comment names the new lesson and its check, as before', async () => {
  for (const level of [null, 'OPEN', 'FILTERED']) {
    await inWorld((world) => {
      expired(world);
      if (level) setLevel(world, level);
    }, async (world) => {
      await expiry.runExpiryNotices(JOB);
      const body = postedText(world);
      assert.ok(body.includes('the lesson "Every migration on payments-db sets lock_timeout." was confirmed'), String(level));
      assert.ok(body.includes('Open: Migration sets lock_timeout'), String(level));
      assert.equal(sentLog(world).level, level ?? 'FILTERED', 'no level stored is the default, FILTERED');
    });
  }
});

test('expiry: on a SEALED project the comment names no lesson and no check, and keeps the code, the version change and the stamp', async () => {
  await inWorld((world) => {
    expired(world);
    setLevel(world, 'SEALED');
  }, async (world) => {
    assert.equal(await expiry.runExpiryNotices(JOB), undefined);
    assert.equal(posts(world).length, 1);
    const [post] = posts(world);
    assert.equal(post.as, 'app', 'posted by the app, so the Automation template\'s author condition still holds');
    const body = postedBody(world);
    for (const name of LESSON_NAMES) assert.ok(!body.includes(name), `${name} is named`);
    assert.ok(body.includes(sealedOpening), body);
    assert.ok(body.includes(`its stamp is ${evaluateModule.stampHash(OLD_STAMP)}`));
    assert.ok(body.includes('At the SEALED privacy level this comment names no lesson and no check'));
    assert.equal(sentLog(world).level, 'SEALED');
    // The audit entry is the one of every level: the lesson by its ID, the stamp, the versions.
    const [entry] = world.audit.filter((row) => row.action === 'CLEARANCE_EXPIRED');
    assert.equal(entry.lessonId, 'L1');
    assert.deepEqual(entry.detail.versions, { 'payments-db': { before: 0, after: 1 } });
    assert.equal(world.notices.get('CL-10042').state, 'SENT');
  });
});

test('expiry: a FILTERED work item whose lesson was learned in a SEALED project gets the SEALED form, the level its AI answer gets', async () => {
  await inWorld((world) => {
    expired(world);
    learnedIn(world, fromProject('20002'));
    setLevel(world, 'FILTERED');
    setLevel(world, 'SEALED', '20002');
  }, async (world) => {
    await expiry.runExpiryNotices(JOB);
    const body = postedBody(world);
    for (const name of LESSON_NAMES) assert.ok(!body.includes(name), `${name} is named`);
    assert.ok(body.includes(sealedOpening));
    assert.equal(sentLog(world).level, 'SEALED');
    await rovo.getChecks({ issueKey: 'PAY-48', context });
    const answered = world.audit.find((row) => row.action === 'AI_ACCESS');
    assert.equal(answered.detail.level, sentLog(world).level, 'the comment and the AI answer are at one level');
  });
});

test('expiry: a lesson whose source project cannot be told gives the SEALED form; once it can, the project\'s own level', async () => {
  // The source work item is gone or hidden from the app: nobody can tell where the lesson came from.
  await inWorld((world) => {
    expired(world);
    learnedIn(world, fromProject(null));
    setLevel(world, 'OPEN');
  }, async (world) => {
    await expiry.runExpiryNotices(JOB);
    for (const name of LESSON_NAMES) assert.ok(!postedBody(world).includes(name), `${name} is named`);
    assert.equal(sentLog(world).level, 'SEALED');
  });
  // The same lesson, its source readable in the OPEN project: the full form.
  await inWorld((world) => {
    expired(world);
    learnedIn(world, fromProject(null));
    world.issues['20001'] = { body: { ...issueBody(), id: '20001', key: 'OPS-3' } };
    setLevel(world, 'OPEN');
  }, async (world) => {
    await expiry.runExpiryNotices(JOB);
    assert.ok(postedText(world).includes('the lesson "Every migration on payments-db sets lock_timeout." was confirmed'));
    assert.equal(sentLog(world).level, 'OPEN');
  });
});

test('expiry: when the privacy levels cannot be read the comment is still posted, in the SEALED form, and says why', async () => {
  await inWorld((world) => {
    expired(world);
    setLevel(world, 'OPEN');
    const original = world.sql;
    world.sql = (text, params) => {
      if (text.includes("'privacy.project.%'")) throw new Error('database unavailable');
      return original(text, params);
    };
  }, async (world) => {
    assert.equal(await expiry.runExpiryNotices(JOB), undefined, 'not a failure: no retry');
    assert.equal(posts(world).length, 1);
    const body = postedBody(world);
    for (const name of LESSON_NAMES) assert.ok(!body.includes(name), `${name} is named`);
    assert.ok(body.includes(sealedOpening));
    assert.ok(body.includes('Lessonlock could not read the privacy level for this work item, so this comment names no lesson and no check, as at SEALED'));
    assert.ok(world.logs.some((line) => line.includes('"expiry-level-unreadable"')));
    assert.equal(sentLog(world).level, 'UNREADABLE');
    assert.equal(world.audit.filter((row) => row.action === 'CLEARANCE_EXPIRED').length, 1);
  });
});

test('expiry: running the job twice for the same lesson, one after the other or at once, comments and audits once', async () => {
  await inWorld((world) => expired(world), async (world) => {
    await expiry.runExpiryNotices(JOB);
    await expiry.runExpiryNotices(JOB);
    assert.equal(posts(world).length, 1);
    assert.deepEqual(JSON.parse(world.logs.filter((line) => line.includes('"expiry-job-done"')).at(-1)).outcomes, { ALREADY_NOTIFIED: 1 });
  });
  await inWorld((world) => expired(world), async (world) => {
    await Promise.all([expiry.runExpiryNotices(JOB), expiry.runExpiryNotices(JOB), expiry.runExpiryNotices(JOB)]);
    assert.equal(posts(world).length, 1);
    assert.equal(world.audit.filter((entry) => entry.action === 'CLEARANCE_EXPIRED').length, 1);
  });
});

test('expiry: a work item is done by its status category, never by its name', async () => {
  await inWorld((world) => {
    expired(world, ['D1', 'D2', 'D3']);
    world.issues.D1 = category('indeterminate', 'Done', 'D1');
    world.issues.D2 = category('done', 'Shipped', 'D2');
    world.issues.D3 = category('new', 'Closed', 'D3');
  }, async (world) => {
    await expiry.runExpiryNotices(JOB);
    assert.deepEqual(jobLog(world).outcomes, { SENT: 2, ITEM_DONE: 1 });
    assert.deepEqual([...world.notices.keys()].sort(), ['CL-D1', 'CL-D3']);
    assert.equal(posts(world).length, 2);
  });
});

test('expiry: a work item the app cannot read is skipped as NOT_READABLE, with no claim and no comment, and the others are still told', async () => {
  await inWorld((world) => {
    expired(world, ['SEC', '10042']);
    world.issues.SEC = { status: 403, body: { errorMessages: [`no access for ${ACCOUNT}`] } };
  }, async (world) => {
    assert.equal(await expiry.runExpiryNotices(JOB), undefined, 'a skip is not a failure: no retry');
    const log = jobLog(world);
    assert.deepEqual(log.outcomes, { NOT_READABLE: 1, SENT: 1 });
    assert.equal(log.failed, 0);
    assert.deepEqual([...world.notices.keys()], ['CL-10042']);
    assert.equal(posts(world).length, 1);
    assert.ok(!world.logs.join('\n').includes(ACCOUNT));
  });
});

test('expiry: a failed comment gives the claim back, retries after 60, 120 and 180 seconds, then gives up without throwing', async () => {
  await inWorld((world) => {
    expired(world);
    world.commentPost = () => response(500, {});
  }, async (world) => {
    for (const [retryCount, wait] of [[0, 60], [1, 120], [2, 180]]) {
      const result = await expiry.runExpiryNotices({ ...JOB, retryContext: { retryCount } });
      assert.equal(result?.options?.retryAfter, wait, `retry ${retryCount}`);
      assert.equal(result.options.retryReason, 'FUNCTION_RETRY_REQUEST');
      assert.equal(world.notices.size, 0, 'the claim was given back, so the retry can send');
    }
    assert.equal(await expiry.runExpiryNotices({ ...JOB, retryContext: { retryCount: 3 } }), undefined, 'the third retry was the last');
    assert.equal(world.audit.filter((entry) => entry.action === 'CLEARANCE_EXPIRED').length, 0);
    // The platform's next attempt works and sends exactly one comment.
    world.commentPost = () => response(201, { id: '77' });
    await expiry.runExpiryNotices({ ...JOB, retryContext: { retryCount: 1 } });
    assert.equal(world.notices.get('CL-10042').commentId, '77');
  });
});

test('expiry: a comment that fails on one work item does not stop the others, and a retry does not repeat the ones sent', async () => {
  await inWorld((world) => {
    expired(world, ['F1', 'F2']);
    world.commentPost = ({ issue }) => (issue === 'F1' ? response(500, {}) : response(201, { id: '5' }));
  }, async (world) => {
    const result = await expiry.runExpiryNotices(JOB);
    assert.equal(result.options.retryAfter, 60);
    assert.equal(world.notices.get('CL-F2').state, 'SENT');
    world.commentPost = () => response(201, { id: '6' });
    await expiry.runExpiryNotices({ ...JOB, retryContext: { retryCount: 1 } });
    assert.deepEqual(posts(world).map((post) => post.path).sort(), ['/rest/api/3/issue/F1/comment', '/rest/api/3/issue/F1/comment', '/rest/api/3/issue/F2/comment']);
  });
});

test('expiry: at most the 500 most recently approved approvals are looked at, newest first, and the log says the list was cut', async () => {
  await inWorld((world) => {
    world.storedLessons.set('L1', lesson());
    world.fakes.activeClearance = async (issueId) => oldApproval(`CL-${issueId}`);
    world.issues = new Proxy(world.issues, { get: (target, key) => target[key] ?? (/^N\d+$/.test(String(key)) ? category('done') : undefined) });
    world.clearanceRows = Array.from({ length: 501 }, (_, index) => row(`N${index}`));
  }, async (world) => {
    await expiry.runExpiryNotices(JOB);
    const log = jobLog(world);
    assert.equal(log.candidates, 500);
    assert.equal(log.capped, true);
    assert.deepEqual(log.outcomes, { ITEM_DONE: 500 });
    const query = world.sqlLog.find((entry) => entry.text.includes('FROM clearances'));
    assert.match(query.text, /WHERE active = 1/);
    assert.match(query.text, /ORDER BY approved_at DESC/);
    assert.match(query.text, /LIMIT 501$/);
    assert.ok(!world.requests.some((request) => request.path.includes('/issue/N500')), 'the 501st was never read');
  });
  await inWorld((world) => {
    world.storedLessons.set('L1', lesson());
    world.fakes.activeClearance = async (issueId) => oldApproval(`CL-${issueId}`);
    world.issues = new Proxy(world.issues, { get: (target, key) => target[key] ?? (/^N\d+$/.test(String(key)) ? category('done') : undefined) });
    world.clearanceRows = Array.from({ length: 500 }, (_, index) => row(`N${index}`));
  }, async (world) => {
    await expiry.runExpiryNotices(JOB);
    assert.equal(jobLog(world).capped, false, 'exactly 500 is not a cut');
  });
});

test('expiry: an approval whose stamp does not name the lesson\'s component is not a candidate, whatever else the stamp text contains', async () => {
  await inWorld((world) => {
    world.storedLessons.set('L1', lesson());
    world.clearanceRows = [row('10042', 'CL-X', { components: { ledger: 2 }, lessons: ['payments-db'], attestations: [] })];
  }, async (world) => {
    await expiry.runExpiryNotices(JOB);
    assert.equal(jobLog(world).candidates, 0);
    assert.equal(world.requests.length, 0);
  });
});

test('expiry: a lesson that is not confirmed, does not exist or has no usable ID starts nothing', async () => {
  await inWorld((world) => {
    world.storedLessons.set('P1', lesson({ id: 'P1', state: 'PROPOSED' }));
    world.storedLessons.set('R1', lesson({ id: 'R1', state: 'RETIRED' }));
    world.clearanceRows = [row('10042')];
  }, async (world) => {
    for (const event of [{ body: { lessonId: 'P1' } }, { body: { lessonId: 'R1' } }, { body: { lessonId: 'GONE' } }, { body: { lessonId: 5 } }, { body: { lessonId: { value: 'L1' } } }, { body: {} }, {}, null, undefined]) {
      assert.equal(await expiry.runExpiryNotices(event), undefined);
    }
    assert.equal(world.requests.length, 0);
    assert.ok(!world.sqlLog.some((entry) => entry.text.includes('FROM clearances')));
    assert.equal(world.audit.length, 0);
  });
});

test('expiry: a failed audit write does not undo or repeat a comment that was sent', async () => {
  await inWorld((world) => {
    expired(world);
    const original = world.sql;
    world.sql = (text, params) => {
      if (text.includes('INSERT INTO audit_log')) throw new Error('audit unavailable');
      return original(text, params);
    };
  }, async (world) => {
    assert.equal(await expiry.runExpiryNotices(JOB), undefined);
    assert.equal(world.notices.get('CL-10042').state, 'SENT');
    await expiry.runExpiryNotices(JOB);
    assert.equal(posts(world).length, 1);
  });
});

test('expiry: when the notice cannot be marked sent after the comment was posted, the audit log still gets the entry', async () => {
  await inWorld((world) => {
    expired(world);
    const original = world.sql;
    let failures = 1;
    world.sql = (text, params) => {
      if (text.startsWith('UPDATE expiry_notices SET state') && failures-- > 0) throw new Error('database unavailable');
      return original(text, params);
    };
  }, async (world) => {
    const first = await expiry.runExpiryNotices(JOB);
    assert.ok(first?.options?.retryAfter, 'the job asks to be run again');
    await expiry.runExpiryNotices({ ...JOB, retryContext: { retryCount: 1 } });
    assert.equal(posts(world).length, 1, 'one comment');
    assert.equal(world.audit.filter((entry) => entry.action === 'CLEARANCE_EXPIRED').length, 1, 'and its audit entry');
  });
});

test('expiry: an enqueue that fails twice is reported as false and logged, never thrown, so a confirmed lesson stays confirmed', async () => {
  await inWorld((world) => { world.pushFails = 5; }, async (world) => {
    assert.equal(await expiry.queueExpiryNotices('L1'), false);
    assert.equal(world.pushed.length, 0);
    assert.ok(world.logs.some((line) => line.includes('expiry-enqueue-failed')));
  });
  await inWorld((world) => { world.pushFails = 1; }, async (world) => {
    assert.equal(await expiry.queueExpiryNotices('L1'), true);
    assert.deepEqual(world.pushed, [{ body: { lessonId: 'L1' } }]);
  });
});

// --- The bypass detector (S8) ---------------------------------------------

const statusEvent = (changes = [{ field: 'status', fieldId: 'status', from: '1', to: '3', fromString: 'Open', toString: 'Done' }], extra = {}) => ({
  eventType: 'avi:jira:updated:issue',
  issue: { id: '10042', key: 'PAY-48', fields: { project: { id: '10001', key: 'PAY' }, status: { id: '3', name: 'Done', statusCategory: { key: 'done' } } } },
  user: { accountId: ACCOUNT, displayName: 'Alice Example', emailAddress: 'alice@example.test' },
  atlassianId: ACCOUNT,
  changelog: { items: changes },
  ...extra,
});
const detectorOn = (world) => world.settings.set('detectBypasses', 'true');
const sighting = (lastSeen, lastIssueKey = 'PAY-48', extra = {}) => ({ projectKey: 'PAY', fromStatus: '1', toStatus: '3', lastSeen, lastIssueKey, ...extra });
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const detectorLog = (world) => JSON.parse(world.logs.find((line) => line.includes('"event":"detector"')));

test('detector, switch off: it only counts one invocation per event under the UTC day, reads nothing and records nothing', async () => {
  for (const stored of [undefined, 'false', '"true"', '1', '"on"', 'null']) {
    await inWorld((world) => { if (stored !== undefined) world.settings.set('detectBypasses', stored); }, async (world) => {
      await detector.detectBypass(statusEvent());
      await detector.detectBypass(statusEvent([{ field: 'summary', from: 'a', to: 'b' }]));
      assert.deepEqual([...world.invocations], [[`${new Date().toISOString().slice(0, 10)}|lessonlock-issue-updated`, 2]], String(stored));
      assert.deepEqual(world.requests, [], String(stored));
      assert.deepEqual(world.bypasses, []);
    });
  }
});

test('detector, switch on: a status change with no run of the gate is recorded as bypassed, with the project, the transition and the work item, no person', async () => {
  await inWorld(detectorOn, async (world) => {
    await detector.detectBypass(statusEvent());
    assert.deepEqual(world.bypasses, [['PAY', '1', '3', '10001', 'PAY-48']]);
    assert.ok(world.requests.every((request) => request.as === 'app'), 'read as the app, as the gate does');
    assert.equal(detectorLog(world).outcome, 'bypassed');
    assert.ok(!everything(world).includes(ACCOUNT));
    assert.ok(!JSON.stringify(world.bypasses).match(/Alice|alice@|5be24ad8/));
  });
});

test('detector, switch on: the gate counts as having run only for this transition on this work item inside the 60 second window, either side', async () => {
  const cases = [
    ['ran 10 s before', sighting(ago(10_000)), 0],
    ['ran 30 s ahead (a clock apart)', sighting(ago(-30_000)), 0],
    ['ran 61 s before', sighting(ago(61_000)), 1],
    ['ran 61 s ahead', sighting(ago(-61_000)), 1],
    ['ran just now on another work item', sighting(ago(1_000), 'PAY-7'), 1],
    ['ran just now on another transition', sighting(ago(1_000), 'PAY-48', { toStatus: '4' }), 1],
    ['ran just now in another project', sighting(ago(1_000), 'PAY-48', { projectKey: 'OPS' }), 1],
    ['ran just now and names no work item', sighting(ago(1_000), null), 0],
    ['a sighting that holds no time', sighting(null), 1],
    ['a sighting whose time is not a date', sighting('soon'), 1],
  ];
  for (const [name, seen, bypassed] of cases) {
    await inWorld((world) => { detectorOn(world); world.sightings = [seen]; }, async (world) => {
      await detector.detectBypass(statusEvent());
      assert.equal(world.bypasses.length, bypassed, name);
    });
  }
});

test('detector, switch on: the gate\'s run on this work item decides, whatever work item the sighting of the transition names last', async () => {
  const cases = [
    ['ran on it 10 s before, the sighting names a later work item', ago(10_000), sighting(ago(4_000), 'PAY-49'), 0],
    ['ran on it 30 s ahead (a clock apart), no sighting', ago(-30_000), null, 0],
    ['ran on it 61 s before, the sighting names another work item just now', ago(61_000), sighting(ago(1_000), 'PAY-49'), 1],
    ['ran on it 61 s ahead', ago(-61_000), null, 1],
    ['never ran on it, the sighting names another work item just now', null, sighting(ago(1_000), 'PAY-49'), 1],
    ['its run was not kept, the sighting still names it', null, sighting(ago(10_000)), 0],
    ['a run whose time is not a date', 'soon', null, 1],
  ];
  for (const [name, lastRun, seen, bypassed] of cases) {
    await inWorld((world) => { detectorOn(world); world.lastRun = lastRun; world.sightings = seen ? [seen] : []; }, async (world) => {
      await detector.detectBypass(statusEvent());
      assert.equal(world.bypasses.length, bypassed, name);
      assert.equal(detectorLog(world).outcome, bypassed ? 'bypassed' : 'gate-seen', name);
    });
  }
});

test('detector, switch on: when the gate\'s runs cannot be read nothing is recorded as bypassed', async () => {
  await inWorld((world) => { detectorOn(world); world.fakes.lastRunOf = async () => { throw new Error("Table 'gate_runs' doesn't exist"); }; }, async (world) => {
    assert.equal(await detector.detectBypass(statusEvent()), undefined);
    assert.deepEqual(world.bypasses, []);
    assert.ok(world.logs.some((line) => line.includes('detector-error')));
    assert.equal([...world.invocations.values()][0], 1, 'the invocation stays counted');
  });
});

test('detector, switch on: updates that are not a status change, work items no lesson applies to, sub-tasks the gate skips and work items the app cannot read are not bypasses', async () => {
  await inWorld(detectorOn, async (world) => {
    await detector.detectBypass(statusEvent([{ field: 'summary', fieldId: 'summary', from: 'a', to: 'b' }]));
    await detector.detectBypass(statusEvent([{ field: 'status', fieldId: 'customfield_10500', from: '1', to: '3' }]));
    await detector.detectBypass(statusEvent([{ field: 'status', fieldId: 'status', from: null, to: '3' }]));
    await detector.detectBypass({});
    await detector.detectBypass(null);
    assert.deepEqual(world.bypasses, []);
    assert.deepEqual(world.requests, [], 'nothing was read for a change that is not a status change');
  });
  await inWorld((world) => { detectorOn(world); world.lessons = []; }, async (world) => {
    await detector.detectBypass(statusEvent());
    assert.deepEqual(world.bypasses, []);
    assert.equal(detectorLog(world).outcome, 'no-lessons');
  });
  await inWorld((world) => {
    detectorOn(world);
    world.settings.set('gateSubtasks', 'false');
    world.issues['10042'] = world.issues['PAY-48'] = { body: { ...issueBody(), fields: { ...issueBody().fields, issuetype: { id: '10002', name: 'Sub-task', subtask: true } } } };
  }, async (world) => {
    await detector.detectBypass(statusEvent());
    assert.deepEqual(world.bypasses, []);
  });
  await inWorld((world) => { detectorOn(world); world.issues['10042'] = { status: 403, body: {} }; }, async (world) => {
    await detector.detectBypass(statusEvent());
    assert.deepEqual(world.bypasses, []);
    assert.equal(detectorLog(world).outcome, 'item-unreadable');
  });
});

test('detector: a failure of the database or of Jira ends in a log line, never a thrown error and never a recorded bypass', async () => {
  await inWorld(detectorOn, async (world) => {
    const original = world.sql;
    world.sql = (text, params) => {
      if (text.startsWith('INSERT INTO trigger_usage')) throw new Error('database unavailable');
      return original(text, params);
    };
    assert.equal(await detector.detectBypass(statusEvent()), undefined);
    assert.deepEqual(world.requests, [], 'without the count it stops before reading');
  });
  await inWorld((world) => { detectorOn(world); world.issues['10042'] = { status: 500, body: {} }; }, async (world) => {
    assert.equal(await detector.detectBypass(statusEvent()), undefined);
    assert.deepEqual(world.bypasses, []);
    assert.ok(world.logs.some((line) => line.includes('detector-error')));
    assert.ok(!world.logs.join('\n').includes(ACCOUNT));
  });
});

// --- Fail closed on the project's own adjustments, and on a source that cannot be read ---

for (const [who, call] of Object.entries(CALLS)) {
  test(`${who}: adjustments of the project that cannot be read refuse every request about it, with the reason in the audit entry`, async () => {
    await inWorld((world) => { setLevel(world, 'OPEN'); world.settings.set('aiAccess.project.10001', '{not json'); }, async (world) => {
      const text = await call({ issueKey: 'PAY-48', context });
      assert.match(text, /does not share anything about PAY-48/);
      assert.ok(!text.includes('lock_timeout'));
      assert.equal(world.audit[0].detail.decision, 'DENIED');
      assert.equal(world.audit[0].detail.reason, 'PROJECT_SETTING_INVALID');
      assert.match(auditModule.describeAudit({ action: 'AI_ACCESS', actor: null, detail: world.audit[0].detail }).detail, /adjustments are not valid/);
    });
  });
}

test('an incident lesson whose project cannot be read counts as unknown, never as an open project: the external client gets nothing', async () => {
  await inWorld((world) => {
    setLevel(world, 'OPEN');
    world.lessons = [lesson({ source: { issueId: 'GONE-9', issueKey: 'OPS-9', projectId: null, field: 'description', excerpt: 'x' } })];
  }, async (world) => {
    const text = await rovo.getStatusForMcp({ issueKey: 'PAY-48' });
    assert.ok(!text.includes('lock_timeout'), text);
    assert.equal(world.audit[0].detail.decision, 'DENIED');
    assert.equal(world.audit[0].detail.reason, 'SOURCE_UNKNOWN');
  });
});

// --- The audit log --------------------------------------------------------

const walk = (directory) => {
  const files = [];
  for (const entry of readdirSync(new URL(directory, import.meta.url), { withFileTypes: true })) {
    const path = `${directory}${entry.name}`;
    if (entry.isDirectory()) files.push(...walk(`${path}/`));
    else if (/\.jsx?$/.test(entry.name)) files.push(path);
  }
  return files;
};
const sourceFiles = walk('../../src/').map((path) => ({ path, text: readFileSync(new URL(path, import.meta.url), 'utf8') }));
const auditSource = sourceFiles.find((file) => file.path.endsWith('core/audit.js')).text;
const DEFINED = [...auditSource.match(/const LABELS = Object\.freeze\(\{([\s\S]*?)\n\}\);/)[1].matchAll(/^\s+([A-Z_]+):/gm)].map((match) => match[1]);
const others = sourceFiles.filter((file) => !file.path.endsWith('core/audit.js'));
// Written with `action: 'NAME'`, or named in the table the lesson decisions read the action from.
const USED = [...new Set(others.flatMap((file) => [...file.text.matchAll(/action: '([A-Z_]+)'/g), ...file.text.matchAll(/\b(?:confirm|reject|retire): '([A-Z_]+)'/g)].map((match) => match[1])))];

test('audit: every event the code writes has a label, and every label belongs to an event the code writes', () => {
  assert.ok(DEFINED.length >= 20 && USED.length >= 20);
  assert.deepEqual(USED.filter((name) => !DEFINED.includes(name)), [], 'written but not defined');
  assert.deepEqual(DEFINED.filter((name) => !USED.includes(name)), [], 'defined but never written');
  for (const name of USED) assert.notEqual(auditModule.describeAudit({ action: name, actor: ACCOUNT, detail: {} }).label, name, `${name} falls back to its own code`);
});

test('audit: every setting the code records as changed is worded for people, never shown as its own key', () => {
  const settings = [...new Set(sourceFiles.flatMap((file) => [...file.text.matchAll(/setting: '([A-Za-z]+)'/g)].map((match) => match[1])))];
  assert.ok(settings.length >= 15);
  const detail = { value: 5, model: 'qwen', input: 1, output: 2, name: 'gateway', kind: 'local', label: 'laptop', fingerprint: 'ab12', projectKey: 'PAY', projectId: '1', level: 'OPEN', row: 'external', from: 'off', to: 'on', types: ['Incident'], labels: [], publicKey: 'abcdefghijkl' };
  for (const setting of settings) {
    const words = auditModule.describeAudit({ action: 'SETTING_CHANGED', actor: ACCOUNT, detail: { setting, ...detail } }).detail;
    assert.ok(words && words !== setting, `${setting} → ${words}`);
  }
});

test('audit: who did it is a role. An action the app takes by itself is "the app", one a web trigger carries is the companion, one with no named user is unnamed', () => {
  const by = (action, actor = null, detail = {}) => auditModule.describeAudit({ action, actor, detail }).by;
  assert.equal(by('CLEARANCE_EXPIRED'), 'app');
  assert.equal(by('COMPANION_REQUEST'), 'companion');
  assert.equal(by('AI_ACCESS'), 'unnamed');
  assert.equal(by('LESSON_PROPOSED', null, { extractor: 'mcp' }), 'unnamed');
  assert.equal(by('LESSON_BLOCKED', null, { path: 'mcp' }), 'unnamed');
  assert.equal(by('CLEARANCE_APPROVED', ACCOUNT), 'user');
  assert.equal(by('CLEARANCE_APPROVED', null), 'former-user', 'an erased account');
});

test('audit: an override used by the gate has no actor and is the app\'s doing, not a former user\'s', () => {
  assert.equal(auditModule.describeAudit({ action: 'OVERRIDE_USED', actor: null, detail: { code: 'CHECKS_OPEN', from: '1', to: '3' } }).by, 'app');
  assert.match(read('gate.js'), /action: 'OVERRIDE_USED',?\s/);
});

test('audit: no text builder can print an account ID, an e-mail address or a name, whatever the stored detail holds', () => {
  const hostile = { accountId: ACCOUNT, actor: ACCOUNT, reviewer: ACCOUNT, attestedBy: ACCOUNT, proposedBy: ACCOUNT, confirmedBy: ACCOUNT, user: ACCOUNT, email: 'alice@example.test', emailAddress: 'alice@example.test', displayName: 'Alice Example' };
  for (const action of DEFINED) {
    const described = auditModule.describeAudit({ action, actor: ACCOUNT, detail: hostile });
    for (const hidden of [ACCOUNT, 'alice@example.test', 'Alice Example']) assert.ok(!JSON.stringify(described).includes(hidden), `${action}: ${hidden}`);
  }
  assert.doesNotMatch(auditSource, /accountId|emailAddress|displayName/, 'the text builders do not even read those fields');
});

test('audit: a refused save names the kind of secret and never the secret, in the entry and in the words', async () => {
  await inWorld(null, async (world) => {
    const { screenProposals, scanText } = await import('../../src/core/input.js');
    const { auditBlocked } = await import('../../src/store/audit.js');
    const hits = scanText(`Rotate ${AWS_KEY} monthly`).secrets;
    assert.deepEqual(hits.map((hit) => hit.kind), ['AWS_ACCESS_KEY']);
    await auditBlocked({ actor: ACCOUNT, issueId: '10042', path: 'mcp', secrets: hits, count: 2, rationale: true });
    assert.equal(world.audit.length, 1);
    assert.deepEqual(world.audit[0].detail, { path: 'mcp', kinds: ['AWS_ACCESS_KEY'], fields: [], count: 2, rationale: true });
    assert.ok(!world.audit[0].raw.includes(AWS_KEY));
    for (const detail of [world.audit[0].detail, { ...world.audit[0].detail, value: AWS_KEY, text: AWS_KEY }]) {
      const described = auditModule.describeAudit({ action: 'LESSON_BLOCKED', actor: ACCOUNT, detail });
      assert.ok(!JSON.stringify(described).includes(AWS_KEY));
      assert.match(described.detail, /an AWS access key ID/);
    }
    const attestation = auditModule.describeAudit({ action: 'ATTESTATION_BLOCKED', actor: ACCOUNT, detail: { check: 'Check', lesson: 'Lesson', kinds: ['AWS_ACCESS_KEY'], evidence: AWS_KEY } });
    assert.ok(!JSON.stringify(attestation).includes(AWS_KEY), 'a refused attestation never prints its evidence, even if the entry held it');
    assert.ok(screenProposals, 'imported');
  });
});

test('audit: a self-approval and a self-confirmation are marked in the words, an ordinary one is not, and the code writes the marks', () => {
  const words = (action, detail) => auditModule.describeAudit({ action, actor: ACCOUNT, detail }).detail;
  assert.match(words('CLEARANCE_APPROVED', { selfApproved: true, stamp: STAMP }), /self-approved by the assignee/);
  assert.doesNotMatch(words('CLEARANCE_APPROVED', { selfApproved: false, stamp: STAMP }), /self-approved/);
  assert.match(words('CLEARANCE_APPROVED', { selfApproved: false, stamp: STAMP }), new RegExp(`stamp ${evaluateModule.stampHash(STAMP)}`));
  assert.match(words('LESSON_CONFIRMED', { components: ['payments-db'], selfConfirmed: true }), /self-confirmed by the proposer/);
  assert.doesNotMatch(words('LESSON_CONFIRMED', { components: ['payments-db'] }), /self-confirmed/);
  const resolvers = read('resolvers/index.js');
  assert.match(resolvers, /action: 'CLEARANCE_APPROVED', issueId: item\.id, detail: \{ selfApproved: decision\.selfApproved, stamp \}/);
  assert.match(resolvers, /\.\.\.\(selfConfirmed \? \{ selfConfirmed: true \} : \{\}\)/);
});

test('audit: the three refusals of the AI controls read as words, and each reason the access decision can give has words of its own', () => {
  const words = (detail) => auditModule.describeAudit({ action: 'AI_ACCESS', actor: null, detail: { client: 'mcp', decision: 'DENIED', ...detail } }).detail;
  assert.match(words({ reason: 'CAP' }), /daily AI limit reached/);
  assert.match(words({ reason: 'DISABLED', row: 'external' }), /AI assistants switched off by an admin.*switched off/);
  assert.match(words({ reason: 'SETTING_INVALID', settings: ['aiEnabled', 'aiDailyCap'] }), /invalid: AI assistants switch, daily AI limit/);
  const access = read('core/access.js');
  for (const reason of ['PROJECT_SETTING_INVALID', 'PROJECT_NO_TEXT', 'PROJECT_OFF', 'SOURCE_UNKNOWN']) {
    assert.match(access, new RegExp(`'${reason}'`));
    assert.notEqual(words({ reason }), '', reason);
    assert.ok(words({ reason }).includes(auditModule.describeAudit({ action: 'AI_ACCESS', actor: null, detail: { reason } }).detail.split('; ').find((part) => part.length > 20) ?? '#'), reason);
  }
});

test('audit: the export reads what the store returns. Rows go from the table through the store and the CSV with no account in them', async () => {
  await inWorld((world) => {
    world.auditRows = [
      { id: '3', logged_at: '2026-11-20 10:00:00', actor: ACCOUNT, action: 'AI_ACCESS', issue_id: '10042', lesson_id: null, detail_json: JSON.stringify({ key: 'PAY-48', client: 'rovo', level: 'OPEN', decision: 'SENT', bytes: 120 }) },
      { id: '2', logged_at: '2026-11-20 09:00:00', actor: ACCOUNT, action: 'LESSON_BLOCKED', issue_id: '10042', lesson_id: 'L1', detail_json: JSON.stringify({ path: '=cmd|calc', kinds: [], key: '=1+1' }) },
      { id: '1', logged_at: '2026-11-20 08:00:00', actor: null, action: 'SETTING_CHANGED', issue_id: null, lesson_id: null, detail_json: '{broken' },
    ];
  }, async (world) => {
    const { auditSince } = await import('../../src/store/audit.js');
    const entries = await auditSince('2026-11-01 00:00:00', 9999);
    const query = world.sqlLog.find((entry) => entry.text.includes('FROM audit_log'));
    assert.match(query.text, /ORDER BY logged_at DESC, id DESC LIMIT 5001$/, 'one more than the 5000 the export can show, and written into the text');
    assert.deepEqual(Object.keys(entries[0]).sort(), ['action', 'actor', 'at', 'detail', 'id', 'issueId', 'lessonId']);
    assert.equal(entries[2].detail, null, 'an unreadable detail is no detail, not an error');
    const csv = exportModule.auditCsv(entries.slice().reverse(), { 10042: 'PAY-48' });
    const lines = csv.text.trimEnd().split('\r\n');
    assert.equal(lines[0], 'time_utc,who,action,event,work_item,details');
    assert.equal(lines.length, 4);
    assert.equal(csv.rows, 3);
    assert.ok(!csv.text.includes(ACCOUNT));
    assert.match(lines[1], /^2026-11-20T08:00:00\.000Z,the app|,a former user,/, 'an entry without an actor is not attributed to anyone');
    assert.match(lines[2], /,'=cmd\|calc/, 'a value a spreadsheet would run as a formula is neutralised in the details');
    assert.ok(!lines.some((line) => /(^|,)=/.test(line)), 'no cell starts with =');
    assert.match(lines[3], /,a person,AI client request,AI_ACCESS,PAY-48,/);
  });
});

// --- The request helpers of jira.js ----------------------------------------

const respond = (world, status, raw) => { world.issues['PAY-48'] = { status, raw }; };

test('jira: a work item that is not there or not visible is null, any other failure throws, nothing is retried, and nothing reads as an item', async () => {
  for (const status of [401, 403, 404]) {
    await inWorld((world) => respond(world, status, { errorMessages: ['x'] }), async (world) => {
      assert.equal(await jira.readItem('PAY-48'), null, String(status));
      assert.equal(world.requests.length, 1);
    });
  }
  for (const status of [400, 408, 409, 429, 500, 502, 503]) {
    await inWorld((world) => respond(world, status, { errorMessages: ['x'] }), async (world) => {
      await assert.rejects(jira.readItem('PAY-48'), /Jira answered/, String(status));
      assert.equal(world.requests.length, 1, `${status}: no retry`);
    });
  }
  for (const raw of ['', 'not json', '<html>', 'null']) {
    await inWorld((world) => respond(world, 200, raw), async () => {
      await assert.rejects(jira.readItem('PAY-48'), undefined, JSON.stringify(raw));
    });
  }
});

test('jira: an answer of 200 that is not a work item (no ID, no key) is a failure, so the gate cannot read it as a work item with no components', async () => {
  for (const raw of ['{}', '[]', '12', '"x"']) {
    await inWorld((world) => respond(world, 200, raw), async () => {
      await assert.rejects(jira.readItem('PAY-48'), undefined, raw);
    });
  }
});

test('jira: the app\'s own read answers false for 401, 403 and 404, true for 200, and null when it cannot tell', async () => {
  const answerOf = async (status) => inWorld((world) => respond(world, status, {}), () => jira.appCanRead('PAY-48'));
  assert.deepEqual(await Promise.all([200, 401, 403, 404, 500, 429].map(answerOf)), [true, false, false, false, null, null]);
  assert.equal(await inWorld((world) => { world.jira = async () => { throw new Error('network'); }; }, () => jira.appCanRead('PAY-48')), null);
});

const PERMISSION_READERS = {
  userCanEdit: ['EDIT_ISSUES', () => jira.userCanEdit('10042')],
  userIsProjectAdmin: ['ADMINISTER_PROJECTS', () => jira.userIsProjectAdmin('10042')],
  userIsJiraAdmin: ['ADMINISTER', () => jira.userIsJiraAdmin()],
  userHasPermission: ['TRANSITION_ISSUES', () => jira.userHasPermission('10042', 'TRANSITION_ISSUES')],
};

test('jira: a permission is granted only by a real answer that says so; a failure, a missing or foreign entry and a refusal are false, and nothing is retried', async () => {
  for (const [name, [permission, read]] of Object.entries(PERMISSION_READERS)) {
    await inWorld((world) => { world.permissions[permission] = true; }, async (world) => {
      assert.equal(await read(), true, name);
      assert.match(world.requests[0].path, new RegExp(`permissions=${permission}`));
    });
    for (const status of [401, 403, 404, 429, 500]) {
      await inWorld((world) => { world.permissions[permission] = status; }, async (world) => {
        assert.equal(await read(), false, `${name} ${status}`);
        assert.equal(world.requests.length, 1, 'no retry');
      });
    }
    for (const shape of [{}, { permissions: null }, { permissions: {} }, { permissions: { OTHER: { havePermission: true } } }, { permissions: { [permission]: null } }, { permissions: { [permission]: {} } }, { permissions: { [permission]: { havePermission: false } } }, { permissions: { [permission]: { havePermission: null } } }, { permissions: [] }]) {
      await inWorld((world) => { world.permissions[permission] = shape; }, async () => {
        assert.equal(await read(), false, `${name} ${JSON.stringify(shape)}`);
      });
    }
    // An answer that is not JSON at all never reads as a grant (it throws, and every caller fails closed).
    for (const raw of ['', 'not json', 'true']) {
      await inWorld((world) => { world.permissions[permission] = raw; }, async () => {
        assert.notEqual(await read().catch(() => false), true, `${name} ${JSON.stringify(raw)}`);
      });
    }
  }
});

test('jira: a permission key that names something on every object is not a grant', async () => {
  await inWorld((world) => { world.jira = async () => response(200, { permissions: {} }); }, async () => {
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) assert.equal(await jira.userHasPermission('10042', key), false, key);
  });
});

test('jira: havePermission has to be the boolean true to count', async () => {
  for (const [name, [permission, read]] of Object.entries(PERMISSION_READERS)) {
    for (const value of ['false', 'no', {}, [], 1]) {
      await inWorld((world) => { world.permissions[permission] = { permissions: { [permission]: { havePermission: value } } }; }, async () => {
        assert.equal(await read(), false, `${name} ${JSON.stringify(value)}`);
      });
    }
  }
});

test('jira: a comment is added only when Jira answers 2xx with a comment ID; every other answer throws and nothing is retried', async () => {
  for (const [name, add] of [['app', () => jira.addAppComment('10042', { type: 'doc', version: 1, content: [] })], ['user', () => jira.addUserComment('10042', { type: 'doc', version: 1, content: [] })]]) {
    await inWorld((world) => { world.commentPost = () => response(201, { id: 12345 }); }, async (world) => {
      assert.equal(await add(), '12345', name);
      assert.equal(world.requests[0].as, name);
      assert.equal(JSON.parse(world.requests[0].body).properties[0].key, 'sd.public.comment');
    });
    for (const status of [400, 401, 403, 404, 429, 500]) {
      await inWorld((world) => { world.commentPost = () => response(status, {}); }, async (world) => {
        await assert.rejects(add(), /Jira answered/, `${name} ${status}`);
        assert.equal(world.requests.length, 1);
      });
    }
    for (const raw of ['', 'not json']) {
      await inWorld((world) => { world.commentPost = () => response(201, raw); }, async () => {
        await assert.rejects(add(), undefined, `${name} ${JSON.stringify(raw)}`);
      });
    }
  }
});

test('jira: a comment answer without an ID is a failure, not a comment with the ID "undefined"', async () => {
  for (const add of [() => jira.addAppComment('10042', {}), () => jira.addUserComment('10042', {})]) {
    await inWorld((world) => { world.commentPost = () => response(201, {}); }, async () => {
      await assert.rejects(add());
    });
  }
});

test('jira: comments are read as the user, newest first and at most 50; a failure throws, and a body of another shape is no comments', async () => {
  await inWorld((world) => { world.comments['10042'] = [{ id: '1' }]; }, async (world) => {
    assert.deepEqual(await jira.readComments('10042'), { comments: [{ id: '1' }], total: 1 });
    assert.equal(world.requests[0].as, 'user');
    assert.match(world.requests[0].path, /orderBy=-created&maxResults=50$/);
  });
  for (const status of [403, 404, 500]) {
    await inWorld((world) => { world.comments['10042'] = status; }, async () => { await assert.rejects(jira.readComments('10042'), /Jira answered/); });
  }
  await inWorld((world) => { world.jira = async () => response(200, 'null'); }, async () => {
    assert.deepEqual(await jira.readComments('10042'), { comments: [], total: 0 });
  });
  await inWorld((world) => { world.jira = async () => response(200, '{"comments":"x","total":"9"}'); }, async () => {
    assert.deepEqual(await jira.readComments('10042'), { comments: [], total: 0 });
  });
});

test('jira: which work items a user can see is decided by Jira; a failure of any kind is "not visible"', async () => {
  await inWorld((world) => { world.jira = async () => response(500, {}); }, async () => {
    assert.deepEqual([...(await jira.visibleIssueIds(['1', '2']))], []);
    assert.deepEqual(await jira.keysOf(['1']), {});
  });
  await inWorld((world) => { world.jira = async () => { throw new Error('network'); }; }, async () => {
    assert.deepEqual([...(await jira.visibleIssueIds(['1']))], []);
    assert.deepEqual(await jira.projectAdminIds('10001'), []);
    assert.equal(await jira.availableFieldIds('10042'), null);
    assert.deepEqual(await jira.statusNames(), {});
  });
  await inWorld(null, async (world) => {
    assert.deepEqual([...(await jira.visibleIssueIds([]))], []);
    assert.deepEqual([...(await jira.visibleIssueIds([null, '', undefined]))], []);
    assert.equal(world.requests.length, 0, 'nothing to ask, nothing asked');
  });
});

test('jira: only these helpers act as the app; every other read or write goes through the calling person\'s own permissions', () => {
  const functions = read('jira.js').split(/\n(?=export const )/).filter((part) => part.startsWith('export const ') && /asApp\(\)/.test(part));
  // appProjectExists: the companion's web trigger carries no user, and asks whether a key's project exists (option (d)).
  assert.deepEqual(functions.map((part) => part.match(/^export const (\w+)/)[1]).sort(), ['addAppComment', 'appCanRead', 'appProjectExists', 'availableFieldIds', 'projectAdminIds']);
  assert.match(read('jira.js'), /const requester = \(as\) => \(as === 'app' \? asApp\(\) : asUser\(\)\);/, 'readItem chooses by its caller; anything but app is the user');
});

test('NO_LESSONS: the full and the minimal answer carry the same sentence under the same key, and only at NO_LESSONS', async () => {
  const sentences = [];
  for (const level of ['OPEN', 'SEALED']) {
    await inWorld((world) => { world.lessons = []; setLevel(world, level); }, async () => {
      const answer = JSON.parse(await rovo.getChecks({ issueKey: 'PAY-48' }));
      assert.equal(answer.transition.code, 'NO_LESSONS');
      sentences.push(answer.approvalNote);
    });
  }
  assert.equal(sentences[0], 'This is not an approval: nothing was checked or reviewed.');
  assert.equal(sentences[1], sentences[0]);
  await inWorld((world) => { cleared(world); setLevel(world, 'OPEN'); }, async () => {
    assert.equal(JSON.parse(await rovo.getChecks({ issueKey: 'PAY-48' })).approvalNote, undefined, 'a cleared work item is approved, so the sentence would be false');
  });
});
