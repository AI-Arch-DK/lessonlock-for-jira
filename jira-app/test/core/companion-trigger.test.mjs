import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keyIdOf, signedText } from '../../src/core/companion.js';

// The companion web trigger end to end (src/companion.js), with the real
// verification, the real jira.js and the real audit words behind it. Three
// things are replaced through module hooks: @forge/api answers from a small
// in-memory Jira, service.js's evaluateItem is the world's (the work item
// read and the evaluation are tested elsewhere), and the two stores are maps.
// Under test is option (d) of docs/design/companion-key-false-positives.md:
// a work item the app cannot read passes as UNKNOWN_PROJECT only when Jira
// itself answers 404 for the key's project, and is NOT_FOUND otherwise.

const SRC = new URL('../../src/', import.meta.url);
const SRC_PATH = fileURLToPath(SRC);
const MOCK = 'lessonlock-trigger-mock:';
const WORLD = '__lessonlockTriggerWorld';
const MOCKS = {
  '@forge/api': `
    const world = () => globalThis[${JSON.stringify(WORLD)}];
    const client = (as) => ({ requestJira: (path, options = {}) => world().jira(as, String(path), options) });
    export const asUser = () => client('user');
    export const asApp = () => client('app');
    const encoded = (value) => (value instanceof URLSearchParams ? String(value) : encodeURIComponent(String(value)));
    export const route = (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? encoded(values[index]) : ''), '');`,
  'src/service.js': `export const evaluateItem = (...args) => globalThis[${JSON.stringify(WORLD)}].evaluateItem(...args);`,
  'src/store/audit.js': `export const audit = async (entry) => { globalThis[${JSON.stringify(WORLD)}].audits.push(entry); };`,
  'src/store/companionKeys.js': `
    const world = () => globalThis[${JSON.stringify(WORLD)}];
    export const companionKeyById = async (keyId) => world().keys.get(keyId) ?? null;
    export const recordCompanionNonce = async (keyId, nonce) => {
      const id = keyId + '|' + nonce;
      if (world().nonces.has(id)) return false;
      world().nonces.add(id);
      return true;
    };
    export const noteCompanionUse = async () => {};`,
};

registerHooks({
  resolve(specifier, context, next) {
    if (MOCKS[specifier]) return { url: `${MOCK}${specifier}`, shortCircuit: true };
    if (specifier.startsWith('.') && context.parentURL?.startsWith(SRC.href)) {
      let path = fileURLToPath(new URL(specifier, context.parentURL));
      if (!/\.[cm]?jsx?$/.test(path) && existsSync(`${path}.js`)) path = `${path}.js`;
      const relative = `src/${path.slice(SRC_PATH.length)}`;
      if (MOCKS[relative]) return { url: `${MOCK}${relative}`, shortCircuit: true };
      return { url: pathToFileURL(path).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(MOCK)) return next(url, context);
    return { format: 'module', shortCircuit: true, source: MOCKS[url.slice(MOCK.length)] };
  },
});

// The function log, kept to check what it says.
const logs = [];
console.log = (line) => logs.push(String(line));
console.error = (line) => logs.push(String(line));

const { companion } = await import('../../src/companion.js');

// --- The world: one paired companion, a site with the project PAY ------------

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, publicKey: publicKey.export({ format: 'jwk' }).x };
};
const key = pair();
const keyId = keyIdOf(key.publicKey);

const world = (globalThis[WORLD] = { keys: new Map(), nonces: new Set(), audits: [], requests: [] });
const response = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const reset = ({ projects = ['PAY'], items = { 'PAY-48': 'CHECKS_OPEN' }, projectAnswer = null } = {}) => {
  world.keys = new Map([[keyId, { keyId, label: 'acme', publicKey: key.publicKey, revokedAt: null }]]);
  world.nonces.clear();
  world.audits.length = 0;
  world.requests.length = 0;
  logs.length = 0;
  // The read of a work item happens in service.js, which is the world's here:
  // a code for the work items that exist, null for the rest.
  world.evaluateItem = async (issueKey, options) => {
    assert.deepEqual(options, { as: 'app' }, 'the web trigger carries no user: the work item is read as the app');
    const code = items[issueKey];
    return code ? { item: { id: `1${issueKey.replace(/\D/g, '')}` }, evaluation: { gate: { code } } } : null;
  };
  world.jira = (as, path, options = {}) => {
    world.requests.push({ as, path, method: options.method ?? 'GET' });
    const match = new URL(path, 'https://example.invalid').pathname.match(/^\/rest\/api\/3\/project\/([^/]+)$/);
    if (!match) return response(404, {});
    if (projectAnswer) return projectAnswer(decodeURIComponent(match[1]));
    const projectKey = decodeURIComponent(match[1]);
    return projects.includes(projectKey) ? response(200, { id: '10000', key: projectKey, name: projectKey }) : response(404, { errorMessages: ['No project could be found with key.'] });
  };
};

const signed = (issueKey, origin = { workspace: 'acme', repository: 'payments', pullRequest: 12 }) => {
  const body = JSON.stringify({ issueKey, ...origin });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('base64url');
  const signature = sign(null, Buffer.from(signedText({ keyId, timestamp, nonce, body }), 'utf8'), key.privateKey).toString('base64url');
  return {
    method: 'POST',
    headers: { 'x-lessonlock-key': [keyId], 'x-lessonlock-timestamp': [timestamp], 'x-lessonlock-nonce': [nonce], 'x-lessonlock-signature': [signature] },
    body,
  };
};
const ask = (issueKey) => companion(signed(issueKey));
const lastAudit = () => world.audits.at(-1);

// --- Tests -------------------------------------------------------------------

test('a key of a project that does not exist answers unknown-project: the word is not a work item, and the audit log says so', async () => {
  for (const [issueKey, projectKey] of [['SHA-256', 'SHA'], ['RELEASE-1', 'RELEASE'], ['UTF-8', 'UTF'], ['ISO-8601', 'ISO'], ['CVE-2024', 'CVE']]) {
    reset();
    assert.deepEqual(await ask(issueKey), { outputKey: 'unknown-project' }, issueKey);
    // The project was asked about as the app, once, by its key, and nothing else was read.
    assert.deepEqual(world.requests, [{ as: 'app', path: `/rest/api/3/project/${projectKey}`, method: 'GET' }], issueKey);
    assert.equal(world.audits.length, 1, issueKey);
    assert.deepEqual(lastAudit(), {
      actor: null,
      action: 'COMPANION_REQUEST',
      issueId: null,
      detail: { key: issueKey, workspace: 'acme', repository: 'payments', pullRequest: 12, code: 'UNKNOWN_PROJECT', companion: 'acme' },
    }, issueKey);
    const line = logs.find((entry) => entry.includes('"event":"companion"'));
    assert.ok(line.includes('"outcome":"unknown-project"') && line.includes('"code":"UNKNOWN_PROJECT"'), line);
  }
});

test('a mistyped key of a project that exists is still not found: Jira knows the project, not the work item', async () => {
  reset();
  assert.deepEqual(await ask('PAY-99999'), { outputKey: 'not-found' });
  assert.deepEqual(world.requests, [{ as: 'app', path: '/rest/api/3/project/PAY', method: 'GET' }]);
  assert.equal(lastAudit().detail.code, 'NOT_FOUND');
  assert.equal(lastAudit().issueId, null);
});

test('a work item the app can read answers its own code, and its project is not asked about', async () => {
  reset();
  assert.deepEqual(await ask('PAY-48'), { outputKey: 'checks-open' });
  assert.deepEqual(world.requests, [], 'no second read');
  assert.equal(lastAudit().detail.code, 'CHECKS_OPEN');
  assert.equal(lastAudit().issueId, '148');
});

test('the project lookup fails closed: anything but a 404 from Jira is not found, never unknown-project', async () => {
  const answers = {
    '401': () => response(401, {}),
    '403': () => response(403, {}),
    '500': () => response(500, {}),
    '502 text': () => ({ status: 502, ok: false, json: async () => { throw new Error('not json'); } }),
    network: () => { throw new Error('socket hang up'); },
    rejected: () => Promise.reject(new Error('timeout')),
    // A 2xx that is not 200 still says the project exists: a block.
    '204': () => response(204, {}),
    '200 odd body': () => response(200, null),
  };
  for (const [name, projectAnswer] of Object.entries(answers)) {
    reset({ projectAnswer });
    assert.deepEqual(await ask('SHA-256'), { outputKey: 'not-found' }, name);
    assert.equal(lastAudit().detail.code, 'NOT_FOUND', name);
    assert.equal(world.audits.length, 1, name);
  }
  // Only Jira's own 404 for the project passes the key.
  reset({ projectAnswer: () => response(404, {}) });
  assert.deepEqual(await ask('SHA-256'), { outputKey: 'unknown-project' });
});

test('the project lookup never sees anything but the project key, and a 404 for a real project key with a hidden work item blocks like before', async () => {
  // A work item the app cannot see in a project it can: 404 on the work
  // item, 200 on the project → NOT_FOUND, as before this change.
  reset({ items: {} });
  assert.deepEqual(await ask('PAY-7'), { outputKey: 'not-found' });
  assert.deepEqual(world.requests, [{ as: 'app', path: '/rest/api/3/project/PAY', method: 'GET' }]);
  // Keys with an underscore or digits in the project part reach Jira as they are.
  reset({ projects: ['A_B2'], items: {} });
  assert.deepEqual(await ask('A_B2-7'), { outputKey: 'not-found' });
  assert.equal(world.requests[0].path, '/rest/api/3/project/A_B2');
});

test('nothing in the audit entries or the log names a person', async () => {
  reset();
  await ask('SHA-256');
  await ask('PAY-99999');
  await ask('PAY-48');
  const text = JSON.stringify(world.audits) + logs.join('\n');
  assert.doesNotMatch(text, /accountId|actor":"[^n]/);
  for (const entry of world.audits) assert.equal(entry.actor, null);
});

test('the manifest declares unknown-project as a 200 that passes, next to not-found as a 404 that does not', () => {
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8');
  const output = (name) => {
    const match = manifest.match(new RegExp(`- key: ${name}\\s+statusCode: (\\d+)\\s+contentType: \\S+\\s+body: '([^']*)'`));
    assert.ok(match, name);
    return { status: Number(match[1]), body: JSON.parse(match[2]) };
  };
  assert.deepEqual(output('unknown-project'), { status: 200, body: { code: 'UNKNOWN_PROJECT', pass: true } });
  assert.deepEqual(output('not-found'), { status: 404, body: { code: 'NOT_FOUND', pass: false } });
});
