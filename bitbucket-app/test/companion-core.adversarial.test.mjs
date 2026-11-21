// Adversarial tests of the companion's logic: work item keys, the verdict,
// the signed channel to the Jira app (whose real verification code is used),
// the pairing, the settings, the merge check, the card's merge action and the
// dry run. Deterministic: key pairs are generated at test time, Bitbucket,
// the key-value store and the web trigger are in-memory fakes, nothing goes
// over the network. Tests named (K2), (V1), (V2), (V3), (P1) and (A1) pinned
// defects these tests found and the fixes that followed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

import { collectKeys, keysIn, MAX_KEYS } from '../src/core/keys.js';
import { CHANNEL_CODES, verdictFor, WORDS } from '../src/core/verdict.js';
import { fingerprintOf, interpret, keyIdOf, newKeyPair, signedRequest, signedText } from '../src/core/protocol.js';
import { currentLastTest, pairingState } from '../src/core/pairing.js';
import { summarizeDryRun } from '../src/core/dryrun.js';
import { CODES } from '../../jira-app/src/core/codes.js';
import {
  fingerprintOf as jiraFingerprint,
  MAX_SKEW_MS,
  OUTPUTS,
  outputFor,
  parseCompanionKey,
  projectKeyOf,
  PROTOCOL_OUTPUTS,
  unreadableAnswer,
  verifyCompanionRequest,
} from '../../jira-app/src/core/companion.js';

// --- In-memory Forge: @forge/api, @forge/kvs and @forge/resolver ------------
// The companion's server modules import each other without an extension
// ('./settings'), which webpack resolves and Node does not; the hooks below
// add '.js' and swap the Forge packages for fakes driven by `forge` below.

const forge = (globalThis.__lessonlockForge = {
  store: new Map(),
  secrets: new Map(),
  kvsKeys: [],
  calls: [],
  bitbucket: () => ({ status: 500 }),
  fetch: async () => {
    throw new Error('no web trigger in this test');
  },
});
const STUBS = {
  '@forge/api': `
    const forge = globalThis.__lessonlockForge;
    const client = (as) => ({
      requestBitbucket: async (path, options = {}) => {
        forge.calls.push({ as, path, method: options.method ?? 'GET', body: options.body ?? null });
        const answer = await forge.bitbucket({ as, path, method: options.method ?? 'GET', body: options.body ?? null });
        const status = answer.status;
        const text = answer.text ?? (answer.json === undefined ? '' : JSON.stringify(answer.json));
        return { status, ok: status >= 200 && status < 300, json: async () => JSON.parse(text), text: async () => text };
      },
    });
    export const route = (strings, ...values) =>
      strings.reduce((path, part, index) => path + part + (index < values.length ? encodeURIComponent(String(values[index])) : ''), '');
    export const fetch = (url, request) => forge.fetch(url, request);
    export default { asApp: () => client('app'), asUser: () => client('user') };
  `,
  '@forge/kvs': `
    const forge = globalThis.__lessonlockForge;
    const note = (key) => { forge.kvsKeys.push(key); return key; };
    const copy = (value) => (value === undefined ? undefined : structuredClone(value));
    export const kvs = {
      get: async (key) => copy(forge.store.get(note(key))),
      set: async (key, value) => { forge.store.set(note(key), copy(value)); },
      delete: async (key) => { forge.store.delete(note(key)); },
      getSecret: async (key) => copy(forge.secrets.get(note(key))),
      setSecret: async (key, value) => { forge.secrets.set(note(key), copy(value)); },
      deleteSecret: async (key) => { forge.secrets.delete(note(key)); },
    };
  `,
  '@forge/resolver': `
    export default class Resolver {
      constructor() { this.definitions = {}; }
      define(name, fn) { this.definitions[name] = fn; }
      getDefinitions() { return this.definitions; }
    }
  `,
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(STUBS, specifier)) return { url: `stub:${encodeURIComponent(specifier)}`, shortCircuit: true };
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') && !/\.[cm]?js$/.test(specifier)) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith('stub:')) return { format: 'module', source: STUBS[decodeURIComponent(url.slice(5))], shortCircuit: true };
    return nextLoad(url, context);
  },
});

// The function log, kept to check what it says.
const logs = [];
console.log = (line) => logs.push(String(line));
console.error = (line) => logs.push(String(line));

const settings = await import('../src/settings.js');
const { check } = await import('../src/check.js');
const { handler, settingsHandler } = await import('../src/resolvers.js');
const { PROBE_KEY, probeAccepted } = await import('../src/jira.js');

// --- The Jira app's static web trigger, as its manifest declares it ---------

const JIRA_MANIFEST = readFileSync(new URL('../../jira-app/manifest.yml', import.meta.url), 'utf8');
const TRIGGER_OUTPUTS = (() => {
  const section = JIRA_MANIFEST.slice(JIRA_MANIFEST.indexOf('key: lessonlock-companion'));
  const block = section.slice(0, section.search(/\n {2}[a-z]+:\n/));
  const outputs = {};
  for (const match of block.matchAll(/- key: ([\w-]+)\s+statusCode: (\d+)\s+contentType: \S+\s+body: '([^']*)'/g)) {
    outputs[match[1]] = { status: Number(match[2]), body: match[3] };
  }
  return outputs;
})();

// The Jira side: the admin-added keys, the nonce table, and the reason code
// of each work item that exists. Verification is the Jira app's own code.
const jira = {
  keys: new Map(),
  nonces: new Set(),
  projects: new Set(),
  codes: {},
  requests: [],
  add(publicKey, { label = 'workspace', revokedAt = null } = {}) {
    const parsed = parseCompanionKey(publicKey);
    assert.equal(parsed.ok, true, 'the Jira admin page takes the companion key');
    this.keys.set(parsed.keyId, { keyId: parsed.keyId, label, publicKey: parsed.publicKey, revokedAt });
  },
  findKey: async (keyId) => jira.keys.get(keyId) ?? null,
  // The site's projects: those of the work items that exist, plus jira.projects.
  projectExists: (projectKey) => jira.projects.has(projectKey) || Object.keys(jira.codes).some((issueKey) => projectKeyOf(issueKey) === projectKey),
  recordNonce: async (keyId, nonce) => {
    const id = `${keyId}:${nonce}`;
    if (jira.nonces.has(id)) return false;
    jira.nonces.add(id);
    return true;
  },
};
// Jira's web trigger receives header values as arrays.
const asReceived = (request) => ({ ...request, headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, [value]])) });
const webTrigger = async (url, request) => {
  jira.requests.push(request);
  const verdict = await verifyCompanionRequest({ request: asReceived(request), findKey: jira.findKey, recordNonce: jira.recordNonce });
  let outputKey;
  if (!verdict.ok) outputKey = verdict.outputKey;
  else if (Object.hasOwn(jira.codes, verdict.issueKey)) outputKey = outputFor(jira.codes[verdict.issueKey]);
  // As the handler: a work item it cannot read is not found in a project that
  // exists, and a word in no project at all (jira-app/src/companion.js).
  else outputKey = unreadableAnswer(jira.projectExists(projectKeyOf(verdict.issueKey))).outputKey;
  const output = TRIGGER_OUTPUTS[outputKey];
  assert.ok(output, `the manifest declares the output ${outputKey}`);
  return { status: output.status, text: async () => output.body };
};

// --- Bitbucket: one workspace, one repository, pull requests by number ------

const WS = '{aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa}';
const REPO = '{11111111-1111-4111-8111-111111111111}';
const OTHER_REPO = '{22222222-2222-4222-8222-222222222222}';
const TRIGGER_URL = 'https://00000000-0000-4000-8000-000000000000.webtrigger.atlassian.app/public/TestToken0123';
const bitbucket = {
  pullRequests: new Map(),
  access: { contributor: { status: 200, json: { values: [] } }, admin: { status: 200, json: { values: [] } } },
  merged: [],
};
const pullRequest = (id, { title = '', description = '', branch = 'main-work', commits = [], more = false, state = 'OPEN', commitsStatus = 200 } = {}) =>
  bitbucket.pullRequests.set(id, { id, title, description, branch, commits, more, state, commitsStatus });

const inWorkspace = (value) => value === 'acme' || value?.toLowerCase() === WS;
const isRepository = (value) => value === 'payments' || value?.toLowerCase() === REPO;
const fakeBitbucket = ({ path, method }) => {
  const [rawPath, query = ''] = path.split('?');
  const parts = rawPath.split('/').map(decodeURIComponent);
  const params = new URLSearchParams(query);
  const [, version, repositories, workspace, repository, kind, id, sub] = parts;
  if (version !== '2.0' || repositories !== 'repositories' || !inWorkspace(workspace)) return { status: 404, json: { error: { message: 'not found' } } };
  if (repository === undefined) {
    const role = params.get('role');
    return bitbucket.access[role] ?? { status: 404, json: { error: { message: 'There is no API hosted at this URL' } } };
  }
  if (!isRepository(repository)) return { status: 404, json: {} };
  if (kind === undefined) return { status: 200, json: { uuid: REPO, full_name: 'acme/payments', workspace: { uuid: WS } } };
  if (kind !== 'pullrequests') return { status: 404, json: {} };
  if (id === undefined) {
    const open = [...bitbucket.pullRequests.values()].filter((pr) => pr.state === params.get('state'));
    const limit = Number(params.get('pagelen'));
    return { status: 200, json: { values: open.slice(0, limit).map((pr) => ({ id: pr.id, title: pr.title, links: { html: { href: `https://bitbucket.org/acme/payments/pull-requests/${pr.id}` } } })), ...(open.length > limit ? { next: 'page-2' } : {}) } };
  }
  const pr = bitbucket.pullRequests.get(Number(id));
  if (!pr) return { status: 404, json: {} };
  if (sub === undefined) {
    return {
      status: 200,
      json: {
        id: pr.id, title: pr.title, summary: { raw: pr.description }, state: pr.state,
        source: { branch: { name: pr.branch }, repository: { full_name: 'acme/payments' } },
        destination: { branch: { name: 'main' }, repository: { full_name: 'acme/payments' } },
      },
    };
  }
  if (sub === 'commits') {
    if (pr.commitsStatus !== 200) return { status: pr.commitsStatus, json: {} };
    return { status: 200, json: { values: pr.commits.map((message) => ({ message })), ...(pr.more ? { next: 'page-2' } : {}) } };
  }
  if (sub === 'merge' && method === 'POST') {
    bitbucket.merged.push(pr.id);
    return { status: 200, json: { state: 'MERGED', merge_commit: { hash: 'abc123' } } };
  }
  return { status: 404, json: {} };
};

const reset = () => {
  forge.store.clear();
  forge.secrets.clear();
  forge.kvsKeys.length = 0;
  forge.calls.length = 0;
  forge.bitbucket = fakeBitbucket;
  forge.fetch = webTrigger;
  jira.keys.clear();
  jira.nonces.clear();
  jira.codes = {};
  jira.projects.clear();
  jira.requests.length = 0;
  bitbucket.pullRequests.clear();
  bitbucket.merged.length = 0;
  bitbucket.access = { contributor: { status: 200, json: { values: [] } }, admin: { status: 200, json: { values: [] } } };
  logs.length = 0;
};

const SETTINGS_CONTEXT = { moduleKey: 'lessonlock-settings', extension: { type: 'bitbucket:workspaceSettingsMenuPage', workspace: { uuid: WS } } };
const cardContext = (id) => ({ moduleKey: 'lessonlock-merge', extension: { type: 'bitbucket:repoPullRequestAction', repository: { uuid: REPO }, pullRequest: { id } } });
const location = (id) => `https://bitbucket.org/acme/payments/pull-requests/${id}`;
const callSettings = (name, payload = {}, context = SETTINGS_CONTEXT) => settingsHandler[name]({ payload, context });
const callCard = (name, id, payload = {}) => handler[name]({ payload: { location: location(id), ...payload }, context: cardContext(id) });

// Pairs the companion the way the admin does: address, key pair, the public
// key added in Jira.
const pair = async () => {
  assert.equal((await callSettings('saveAddress', { url: TRIGGER_URL })).ok, true);
  const created = await callSettings('createKeyPair');
  assert.equal(created.ok, true);
  jira.add(created.pairing.publicKey);
  return created.pairing.publicKey;
};
const mergeEvent = (id, overrides = {}) => ({ workspace: { uuid: WS }, repository: { uuid: REPO }, pullrequest: { id }, trigger: { type: 'on-code-pushed' }, ...overrides });

// A Jira answer body, read the way the companion reads it.
const answer = (status, body) => interpret({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });
const cleared = (key) => ({ key, code: 'CLEARED', pass: true });
const blockedBy = (key, code = 'CHECKS_OPEN') => ({ key, code, pass: false });

// --- Keys ------------------------------------------------------------------

test('lower-case keys in the title, the description and the commits are not keys; only the branch is upper-cased', () => {
  const { keys } = collectKeys({ branch: 'feature/ops-12-timeout', title: 'pay-48 add index', description: 'see pay-49', commitMessages: ['pay-50: migration'] });
  assert.deepEqual(keys, ['OPS-12']);
  assert.deepEqual(keysIn('Pay-48 and pAY-49'), [], 'mixed case in a text is not a key either');
});

test('an underscore inside a project key is part of the key, and keys in URLs, brackets and code spans count', () => {
  assert.deepEqual(keysIn('MY_PROJ-12 is done'), ['MY_PROJ-12']);
  const { keys } = collectKeys({
    title: '[PAY-48] Add index',
    description: 'Jira: https://example.atlassian.net/browse/OPS-12 and `ABC-7`, also (DEF-9).',
  });
  assert.deepEqual(keys, ['PAY-48', 'OPS-12', 'ABC-7', 'DEF-9']);
});

test('keys keep the order of first appearance across sources: branch, title, description, then commits', () => {
  const { keys } = collectKeys({
    branch: 'feature/ops-12',
    title: 'PAY-48 and OPS-12',
    description: 'PAY-48 again, then ABC-1',
    commitMessages: ['ABC-1', 'DEF-2', 'PAY-48'],
  });
  assert.deepEqual(keys, ['OPS-12', 'PAY-48', 'ABC-1', 'DEF-2']);
});

test('sources that are not text add no key and do not throw', () => {
  assert.deepEqual(collectKeys({ branch: 48, title: null, description: { raw: 'PAY-1' }, commitMessages: [null, 7, '', 'PAY-2'] }).keys, ['PAY-2']);
});

test('exactly MAX_KEYS keys are all checked and nothing is flagged; one more is flagged and cut', () => {
  const names = (count) => Array.from({ length: count }, (_, index) => `PAY-${index + 1}`).join(' ');
  const exact = collectKeys({ description: names(MAX_KEYS) });
  assert.equal(exact.keys.length, MAX_KEYS);
  assert.equal(exact.more, false);
  const over = collectKeys({ description: names(MAX_KEYS + 1) });
  assert.equal(over.keys.length, MAX_KEYS);
  assert.equal(over.more, true);
  assert.ok(!over.keys.includes(`PAY-${MAX_KEYS + 1}`), 'the 21st key is the one left out');
});

test('twenty-one keys never pass: blocked when one of the first twenty is blocked, not cleared when all twenty are cleared', () => {
  const twenty = Array.from({ length: MAX_KEYS }, (_, index) => cleared(`PAY-${index + 1}`));
  const allCleared = verdictFor({ paired: true, results: twenty, more: true });
  assert.equal(allCleared.success, false);
  assert.equal(allCleared.state, 'INCOMPLETE');
  const oneBlocked = verdictFor({ paired: true, results: [...twenty.slice(0, 19), blockedBy('PAY-20')], more: true });
  assert.equal(oneBlocked.success, false);
  assert.equal(oneBlocked.state, 'BLOCKED');
  assert.match(oneBlocked.message, /PAY-20: checks are open/);
  // Twenty exactly, all cleared, nothing cut: that passes.
  assert.equal(verdictFor({ paired: true, results: twenty, more: false }).success, true);
});

test('a key followed by an underscore, as in the branch "feature/PAY-48_add_index", is found and checked (K2)', () => {
  for (const pr of [{ branch: 'feature/PAY-48_add_index' }, { branch: 'pay-48_hotfix' }, { title: 'PAY-48_followup' }, { commitMessages: ['PAY-48_wip'] }]) {
    const { keys } = collectKeys(pr);
    assert.deepEqual(keys, ['PAY-48'], JSON.stringify(pr));
    const verdict = verdictFor({ paired: true, results: keys.map((key) => blockedBy(key)) });
    assert.equal(verdict.success, false, `${JSON.stringify(pr)}: ${verdict.message}`);
  }
});

// --- Verdict ---------------------------------------------------------------

test('one cleared work item next to one not found is blocked, and the message names only the one not found', () => {
  const verdict = verdictFor({ paired: true, results: [cleared('PAY-48'), blockedBy('OPS-12', 'NOT_FOUND')] });
  assert.equal(verdict.success, false);
  assert.equal(verdict.state, 'BLOCKED');
  assert.equal(verdict.blocked, 1);
  assert.match(verdict.message, /^Blocked by Lessonlock: OPS-12: not found in Jira, or not readable by Lessonlock\./);
  assert.doesNotMatch(verdict.message, /PAY-48/);
});

test('an override in Jira next to a cleared work item still blocks the merge', () => {
  const verdict = verdictFor({ paired: true, results: [cleared('PAY-48'), { key: 'OPS-12', ...answer(200, TRIGGER_OUTPUTS.overridden.body) }] });
  assert.equal(verdict.success, false);
  assert.match(verdict.message, /OPS-12: the block was overridden in Jira for one transition/);
});

test('every channel code fails closed, whatever the other work items say and whatever the no-key setting is', () => {
  assert.deepEqual([...CHANNEL_CODES].sort(), ['BAD_REQUEST', 'UNAUTHORIZED', 'UNVERIFIABLE']);
  for (const code of CHANNEL_CODES) {
    for (const noKeys of ['pass', 'fail']) {
      for (const commitsComplete of [true, false]) {
        const verdict = verdictFor({ paired: true, results: [cleared('PAY-48'), { key: 'OPS-12', code, pass: true }], noKeys, commitsComplete });
        assert.equal(verdict.success, false, `${code} ${noKeys} ${commitsComplete}`);
        assert.equal(verdict.state, 'CHANNEL');
        assert.ok(verdict.message.includes(WORDS[code]));
      }
    }
  }
});

test('an unknown code with pass false blocks and is shown as a status, not as words it does not have', () => {
  const verdict = verdictFor({ paired: true, results: [{ key: 'PAY-48', code: 'SOMETHING_NEW', pass: false }] });
  assert.equal(verdict.success, false);
  assert.match(verdict.message, /PAY-48: status SOMETHING_NEW/);
});

test('an answer passes only for CLEARED or NO_LESSONS with status 200, whatever pass flag the body carries (V1)', () => {
  for (const [status, body] of [
    [200, { code: 'SOMETHING_NEW', pass: true }],
    [200, { code: 'OVERRIDDEN', pass: true }],
    [200, { code: 'CHECKS_UNVERIFIABLE', pass: true }],
    [404, { code: 'NOT_FOUND', pass: true }],
    [404, { code: 'CLEARED', pass: true }],
  ]) {
    const read = answer(status, body);
    assert.equal(read.pass, false, `${status} ${JSON.stringify(body)}`);
    assert.equal(verdictFor({ paired: true, results: [{ key: 'PAY-48', ...read }] }).success, false);
  }
});

test('bodies that are not the declared shape are unverifiable and never pass', () => {
  for (const [status, body] of [
    [200, 'null'], [200, '[]'], [200, '"CLEARED"'], [200, '{"code":5,"pass":true}'], [200, ''], [200, '{"code":"CLEARED","pass":true'],
    [201, '{"code":"CLEARED","pass":true}'], [204, ''], [302, '{"code":"CLEARED","pass":true}'], [500, '{"code":"CLEARED","pass":true}'],
    [401, '{"code":"CLEARED","pass":true}'], [400, '{"code":"CLEARED","pass":true}'],
  ]) {
    assert.equal(interpret({ status, body }).pass, false, `${status} ${body}`);
  }
  // pass must be the boolean true, not a truthy look-alike.
  for (const pass of ['true', 1, 'yes', {}]) assert.equal(answer(200, { code: 'CLEARED', pass }).pass, false, String(pass));
});

test('nothing but the code and the pass flag is taken from an answer, so no account ID reaches a message', () => {
  const fakeAccount = '000000:00000000-0000-4000-8000-000000000000';
  const read = answer(200, { code: 'CHECKS_OPEN', pass: false, accountId: fakeAccount, lesson: 'secret lesson text' });
  assert.deepEqual(read, { code: 'CHECKS_OPEN', pass: false });
  const verdict = verdictFor({ paired: true, results: [{ key: 'PAY-48', ...read }] });
  assert.doesNotMatch(verdict.message, /000000:|secret lesson/);
});

test('the no-key setting decides only when no key is named and every commit was read', () => {
  assert.equal(verdictFor({ paired: true, results: [], noKeys: 'pass' }).success, true);
  assert.equal(verdictFor({ paired: true, results: [], noKeys: 'fail' }).success, false);
  assert.equal(verdictFor({ paired: true, results: [], noKeys: 'pass', commitsComplete: false }).success, false);
  assert.equal(verdictFor({ paired: true, results: [cleared('PAY-48')], noKeys: 'fail' }).success, true);
  assert.equal(verdictFor({ paired: false, results: [], noKeys: 'pass' }).success, false);
});

test('a stored no-key setting that is not exactly "pass" fails closed (V2)', () => {
  for (const noKeys of ['FAIL', 'Fail ', 'block', true, 0]) {
    assert.equal(verdictFor({ paired: true, results: [], noKeys }).success, false, JSON.stringify(noKeys));
  }
});

test('the message stays within 400 characters, with an ellipsis, when the commits were not all read and many work items are blocked (V3)', () => {
  const results = Array.from({ length: 20 }, (_, index) => blockedBy(`PAYMENTS-${index + 100}`, 'KNOWLEDGE_CHANGED'));
  const verdict = verdictFor({ paired: true, results, commitsComplete: false });
  assert.equal(verdict.success, false);
  assert.ok(verdict.message.length <= 400, `${verdict.message.length} characters`);
  assert.ok(verdict.message.endsWith('…'));
  assert.match(verdict.message, /^Not cleared: /);
});

test('a long blocked message is cut at 400 characters with an ellipsis, and still fails', () => {
  const results = Array.from({ length: 20 }, (_, index) => blockedBy(`PAYMENTS-${index + 100}`, 'OVERRIDDEN'));
  const verdict = verdictFor({ paired: true, results, more: true });
  assert.equal(verdict.success, false);
  assert.ok(verdict.message.length <= 400);
  assert.ok(verdict.message.endsWith('…'));
});

// --- Protocol: the companion's request against the Jira app's verification ---

const verifyAt = (request, now, store = jira) => verifyCompanionRequest({ request: asReceived(request), now, findKey: store.findKey, recordNonce: store.recordNonce });

test('a body with separators, quotes, new lines and non-ASCII text in the origin verifies, and the signature binds it', async () => {
  reset();
  const key = newKeyPair();
  jira.add(key.publicKey);
  const now = 1_800_000_000_000;
  const origin = { workspace: 'a|b|"c"\n', repository: 'Zahlungsläufe ✓', pullRequest: 12 };
  const request = signedRequest({ key, issueKey: 'PAY-48', origin, now });
  const accepted = await verifyAt(request, now);
  assert.equal(accepted.ok, true, accepted.reason);
  assert.equal(accepted.origin.repository, 'Zahlungsläufe ✓');
  // Another pull request, another repository, another work item, the same signature: refused.
  for (const change of [{ pullRequest: 13 }, { repository: 'other' }, { issueKey: 'PAY-49' }]) {
    const body = JSON.stringify({ ...JSON.parse(request.body), ...change });
    const forged = { ...request, headers: { ...request.headers, 'x-lessonlock-nonce': randomBytes(16).toString('base64url') }, body };
    assert.equal((await verifyAt(forged, now)).reason, 'signature', JSON.stringify(change));
  }
  // White space added to the body changes the signed text.
  const spaced = { ...request, headers: { ...request.headers, 'x-lessonlock-nonce': randomBytes(16).toString('base64url') }, body: `${request.body} ` };
  assert.equal((await verifyAt(spaced, now)).reason, 'signature');
});

test('bytes moved across a separator inside the body give the same signed text, and only the fixed nonce shape refuses them', async () => {
  reset();
  const key = newKeyPair();
  jira.add(key.publicKey);
  const now = 1_800_000_000_000;
  const request = signedRequest({ key, issueKey: 'PAY-48', origin: { workspace: 'a|b' }, now });
  const nonce = request.headers['x-lessonlock-nonce'];
  const cut = request.body.indexOf('|');
  // The nonce takes the body up to its "|", the body keeps the rest: v2|id|ts|nonce|body is unchanged.
  const shifted = { ...request, headers: { ...request.headers, 'x-lessonlock-nonce': `${nonce}|${request.body.slice(0, cut)}` }, body: request.body.slice(cut + 1) };
  const text = (r) => signedText({ keyId: r.headers['x-lessonlock-key'], timestamp: r.headers['x-lessonlock-timestamp'], nonce: r.headers['x-lessonlock-nonce'], body: r.body });
  assert.equal(text(shifted), text(request), 'the signature would still verify');
  assert.equal((await verifyAt(shifted, now)).reason, 'format', 'refused by the shape of the nonce before the signature');
  assert.equal((await verifyAt(request, now)).ok, true);
});

test('the five-minute window holds on both sides of the clock and is exact at its edge', async () => {
  reset();
  const key = newKeyPair();
  jira.add(key.publicKey);
  const signedAt = 1_800_000_000_000;
  for (const [offset, expected] of [[MAX_SKEW_MS, true], [-MAX_SKEW_MS, true], [MAX_SKEW_MS + 1000, 'stale'], [-(MAX_SKEW_MS + 1000), 'stale']]) {
    const result = await verifyAt(signedRequest({ key, issueKey: 'PAY-48', now: signedAt }), signedAt + offset);
    assert.equal(expected === true ? result.ok : result.reason, expected, `offset ${offset}`);
  }
});

test('a nonce counts once per key, and a replay is refused even within the window', async () => {
  reset();
  const key = newKeyPair();
  jira.add(key.publicKey);
  const now = 1_800_000_000_000;
  const request = signedRequest({ key, issueKey: 'PAY-48', now });
  assert.equal((await verifyAt(request, now)).ok, true);
  assert.equal((await verifyAt(request, now + 1000)).reason, 'replayed');
  // An unsigned copy with the same nonce does not use it up for anyone.
  const fresh = signedRequest({ key, issueKey: 'PAY-48', now });
  const tampered = { ...fresh, headers: { ...fresh.headers, 'x-lessonlock-signature': fresh.headers['x-lessonlock-signature'].replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) } };
  assert.equal((await verifyAt(tampered, now)).reason, 'signature');
  assert.equal((await verifyAt(fresh, now)).ok, true, 'the bad copy did not burn the nonce');
});

test('a signature by one key under the ID of another paired key is refused; an unknown or revoked key is refused', async () => {
  reset();
  const mine = newKeyPair();
  const theirs = newKeyPair();
  jira.add(mine.publicKey);
  jira.add(theirs.publicKey);
  const now = 1_800_000_000_000;
  const request = signedRequest({ key: mine, issueKey: 'PAY-48', now });
  const borrowed = { ...request, headers: { ...request.headers, 'x-lessonlock-key': keyIdOf(theirs.publicKey) } };
  assert.equal((await verifyAt(borrowed, now)).reason, 'signature');
  // Signed with the private key of one pair but naming the public key of another.
  const mixed = signedRequest({ key: { privateJwk: mine.privateJwk, publicKey: theirs.publicKey }, issueKey: 'PAY-48', now });
  assert.equal((await verifyAt(mixed, now)).reason, 'signature');
  const stranger = newKeyPair();
  assert.equal((await verifyAt(signedRequest({ key: stranger, issueKey: 'PAY-48', now }), now)).reason, 'unknown-key');
  jira.keys.get(keyIdOf(mine.publicKey)).revokedAt = '2026-11-21T00:00:00.000Z';
  assert.equal((await verifyAt(signedRequest({ key: mine, issueKey: 'PAY-48', now }), now)).reason, 'revoked');
});

test('a signature in any other encoding than canonical base64url of 64 bytes is refused', async () => {
  reset();
  const key = newKeyPair();
  jira.add(key.publicKey);
  const now = 1_800_000_000_000;
  const request = signedRequest({ key, issueKey: 'PAY-48', now });
  const signature = request.headers['x-lessonlock-signature'];
  const bytes = Buffer.from(signature, 'base64url');
  // The last character of 86 carries 2 unused bits; a variant decodes to the same 64 bytes.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = alphabet.indexOf(signature.at(-1));
  const variant = signature.slice(0, -1) + alphabet[last ^ 1];
  assert.deepEqual(Buffer.from(variant, 'base64url'), bytes, 'the variant is the same signature bytes');
  for (const bad of [bytes.toString('base64'), `${signature}==`, signature.slice(0, -1), `${signature}A`, variant, bytes.toString('hex'), '']) {
    const fresh = signedRequest({ key, issueKey: 'PAY-48', now });
    const result = await verifyAt({ ...fresh, headers: { ...fresh.headers, 'x-lessonlock-signature': bad } }, now);
    assert.equal(result.ok, false, bad);
  }
});

test('the shared pairing code of version 1 is refused: an HMAC request, and a v1 text signed with a paired key', async () => {
  reset();
  const key = newKeyPair();
  jira.add(key.publicKey);
  const now = 1_800_000_000_000;
  const body = JSON.stringify({ issueKey: 'PAY-48', workspace: 'acme' });
  const timestamp = String(Math.floor(now / 1000));
  const hmac = createHmac('sha256', 'shared-code-of-version-1').update(`${timestamp}.${body}`).digest('hex');
  const v1 = { method: 'POST', headers: { 'content-type': 'application/json', 'x-lessonlock-timestamp': timestamp, 'x-lessonlock-signature': hmac }, body };
  assert.equal((await verifyAt(v1, now)).reason, 'unsigned');
  const withKey = { ...v1, headers: { ...v1.headers, 'x-lessonlock-key': keyIdOf(key.publicKey), 'x-lessonlock-nonce': randomBytes(16).toString('base64url') } };
  assert.equal((await verifyAt(withKey, now)).reason, 'format', 'a hex HMAC is not an Ed25519 signature');
  // A request signed over "v1|…" with the right key is not a v2 request.
  const v2 = signedRequest({ key, issueKey: 'PAY-48', now });
  const { sign, createPrivateKey } = await import('node:crypto');
  const v1Text = ['v1', v2.headers['x-lessonlock-key'], v2.headers['x-lessonlock-timestamp'], v2.headers['x-lessonlock-nonce'], v2.body].join('|');
  const v1Signature = sign(null, Buffer.from(v1Text), createPrivateKey({ key: key.privateJwk, format: 'jwk' })).toString('base64url');
  assert.equal((await verifyAt({ ...v2, headers: { ...v2.headers, 'x-lessonlock-signature': v1Signature } }, now)).reason, 'signature');
});

test('the web trigger answers only fixed outputs, and only no-lessons, cleared and unknown-project read as a pass', () => {
  const declared = Object.keys(TRIGGER_OUTPUTS).sort();
  const known = [...Object.values(OUTPUTS), ...Object.values(PROTOCOL_OUTPUTS)].sort();
  assert.deepEqual(declared, known, 'every output the handler can pick is declared, and nothing else');
  for (const code of Object.values(CODES)) assert.ok(TRIGGER_OUTPUTS[outputFor(code)], code);
  assert.equal(outputFor('A_CODE_JIRA_DOES_NOT_HAVE'), 'unverifiable');
  const passing = Object.entries(TRIGGER_OUTPUTS).filter(([, output]) => interpret(output).pass).map(([name]) => name).sort();
  assert.deepEqual(passing, ['cleared', 'no-lessons', 'unknown-project']);
  assert.equal(interpret(TRIGGER_OUTPUTS.overridden).pass, false);
  assert.equal(interpret(TRIGGER_OUTPUTS['not-found']).code, 'NOT_FOUND');
  assert.deepEqual(TRIGGER_OUTPUTS['unknown-project'], { status: 200, body: '{"code":"UNKNOWN_PROJECT","pass":true}' });
  for (const name of ['unauthorized', 'bad-request']) assert.ok(CHANNEL_CODES.has(interpret(TRIGGER_OUTPUTS[name]).code), name);
  // Every code a passing output can carry has words of its own.
  for (const output of Object.values(TRIGGER_OUTPUTS)) assert.ok(WORDS[interpret(output).code], output.body);
});

// --- Pairing ---------------------------------------------------------------

test('the Jira admin page takes the public key with surrounding white space or a trailing new line, with the same key ID', () => {
  const key = newKeyPair().publicKey;
  for (const pasted of [`${key}\n`, `  ${key}\t`, `\r\n${key}\r\n`, { value: `${key}\n` }]) {
    const parsed = parseCompanionKey(pasted);
    assert.equal(parsed.ok, true, JSON.stringify(pasted));
    assert.equal(parsed.publicKey, key);
    assert.equal(parsed.keyId, keyIdOf(key));
  }
});

test('the Jira admin page refuses what is not a raw Ed25519 public key in canonical base64url', () => {
  const { publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'jwk' }).x;
  const bytes = Buffer.from(raw, 'base64url');
  const pem = publicKey.export({ format: 'pem', type: 'spki' });
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const nonCanonical = raw.slice(0, -1) + alphabet[alphabet.indexOf(raw.at(-1)) ^ 1];
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'pem', type: 'spki' });
  for (const pasted of [
    pem, `\n${pem}\n`, rsa, JSON.stringify(publicKey.export({ format: 'jwk' })), bytes.toString('base64'), `${raw}=`, raw.slice(0, 42), `${raw}A`,
    bytes.toString('hex'), nonCanonical, `${raw.slice(0, 20)} ${raw.slice(20)}`, '', null, 42,
  ]) {
    assert.equal(parseCompanionKey(pasted).ok, false, String(pasted).slice(0, 60));
  }
  assert.equal(parseCompanionKey(raw).ok, true);
});

test('the fingerprint is the first twelve hex digits of the key ID in three groups, the same on both admin pages', () => {
  const key = newKeyPair().publicKey;
  const fingerprint = fingerprintOf(key);
  assert.match(fingerprint, /^[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$/);
  assert.equal(fingerprint.replace(/ /g, ''), keyIdOf(key).slice(0, 12));
  assert.equal(fingerprint, jiraFingerprint(key));
  assert.equal(fingerprintOf(''), null);
  assert.equal(fingerprintOf(null), null);
});

test('replacing the key pair replaces the private key, erases the old code, and the page is no longer paired until Jira accepts the new key', async () => {
  reset();
  forge.secrets.set('pairing-code', 'old-shared-code');
  const first = await pair();
  const firstSecret = forge.secrets.get('private-key');
  assert.equal(forge.secrets.has('pairing-code'), false, 'the shared code of version 1 is erased');
  const tested = await callSettings('testConnection', { workspace: 'acme' });
  assert.equal(tested.lastTest.connected, true);
  assert.equal(tested.pairing.state, 'PAIRED');
  const replaced = await callSettings('createKeyPair');
  assert.equal(replaced.replaced, true);
  assert.notEqual(replaced.pairing.publicKey, first);
  assert.notDeepEqual(forge.secrets.get('private-key'), firstSecret);
  assert.equal(replaced.pairing.state, 'KEY_READY', 'the test of the old key says nothing about the new one');
  // Jira still knows only the old key: the new key's test fails, and the merge check fails closed.
  const refused = await callSettings('testConnection', { workspace: 'acme' });
  assert.equal(refused.lastTest.connected, false);
  assert.equal(refused.lastTest.code, 'UNAUTHORIZED');
  assert.equal(refused.pairing.state, 'TEST_FAILED');
  pullRequest(7, { title: 'PAY-48 index' });
  jira.codes['PAY-48'] = 'CLEARED';
  assert.equal((await check(mergeEvent(7))).success, false);
  // A stored test with another key's ID does not count either.
  assert.equal(currentLastTest({ publicKey: replaced.pairing.publicKey, lastTest: { connected: true, keyId: keyIdOf(first) } }), null);
  assert.equal(pairingState({ publicKey: replaced.pairing.publicKey, lastTest: null }), 'KEY_READY');
});

test('no resolver of the settings page returns the private key', async () => {
  reset();
  await pair();
  for (const name of ['getSettings', 'createKeyPair', 'testConnection']) {
    const result = await callSettings(name, { workspace: 'acme' });
    assert.equal(result.ok, true, name);
    const text = JSON.stringify(result);
    assert.ok(!text.includes(forge.secrets.get('private-key').d), name);
  }
});

test('the connection test reads as connected when the probe key names a real work item, since Jira answered it only after the signature (P1)', async () => {
  reset();
  await pair();
  jira.codes[PROBE_KEY] = 'NO_LESSONS';
  const tested = await callSettings('testConnection', { workspace: 'acme' });
  assert.equal(tested.lastTest.connected, true, `${tested.lastTest.code}: ${tested.lastTest.words}`);
  assert.equal(tested.pairing.state, 'PAIRED');
  // What does not prove the key: a refusal, a bad request, no answer, and Jira's own failure, which it also sends
  // when its store cannot look the key up. An unknown code proves nothing either.
  for (const code of ['NOT_FOUND', 'UNKNOWN_PROJECT', 'NO_LESSONS', 'CLEARED', 'CHECKS_OPEN', 'OVERRIDDEN']) assert.equal(probeAccepted(code), true, code);
  for (const code of ['UNAUTHORIZED', 'BAD_REQUEST', 'UNVERIFIABLE', 'CHECKS_UNVERIFIABLE', 'SOMETHING_NEW', undefined]) assert.equal(probeAccepted(code), false, String(code));
});

// --- Settings --------------------------------------------------------------

test('an empty store reads as not paired with the default options, and the merge check fails closed', async () => {
  reset();
  const read = await callSettings('getSettings');
  assert.equal(read.ok, true);
  assert.equal(read.pairing.state, 'NOT_PAIRED');
  assert.deepEqual(read.pairing.options, { noKeys: 'pass', mergeStrategy: 'merge_commit' });
  pullRequest(7, { title: 'PAY-48 index' });
  const result = await check(mergeEvent(7));
  assert.equal(result.success, false);
  assert.match(result.message, /not paired with Jira yet/);
  assert.equal(jira.requests.length, 0, 'nothing is asked without a key');
});

test('a store with the shared code of version 1 only, or a public key without its private key, is not paired', async () => {
  reset();
  forge.store.set('pairing', { url: TRIGGER_URL });
  forge.secrets.set('pairing-code', 'old-shared-code');
  pullRequest(7, { title: 'PAY-48 index' });
  assert.equal((await check(mergeEvent(7))).success, false);
  forge.store.set('pairing', { url: TRIGGER_URL, publicKey: newKeyPair().publicKey });
  assert.equal((await check(mergeEvent(7))).success, false);
  assert.equal(jira.requests.length, 0);
});

test('malformed stored settings do not crash the settings page and do not make a pull request pass', async () => {
  reset();
  pullRequest(7, { title: 'PAY-48 index' });
  for (const stored of ['garbage', 42, [], { url: 7, publicKey: 9, options: 'x' }, { url: TRIGGER_URL, publicKey: null, options: null }]) {
    forge.store.set('pairing', stored);
    const read = await callSettings('getSettings');
    assert.equal(read.ok, true, JSON.stringify(stored));
    assert.notEqual(read.pairing.state, 'PAIRED');
    assert.equal((await check(mergeEvent(7))).success, false, JSON.stringify(stored));
  }
});

test('the settings page refuses an unknown option and leaves the stored ones as they were', async () => {
  reset();
  await callSettings('setOptions', { noKeys: 'fail' });
  for (const payload of [{ noKeys: 'FAIL' }, { noKeys: true }, { noKeys: null }, { mergeStrategy: 'rebase' }, { mergeStrategy: '' }]) {
    const result = await callSettings('setOptions', payload);
    assert.equal(result.ok, false, JSON.stringify(payload));
    assert.equal(result.code, 'INVALID_OPTION');
  }
  assert.deepEqual((await callSettings('getSettings')).pairing.options, { noKeys: 'fail', mergeStrategy: 'merge_commit' });
});

test('the settings resolvers refuse calls from the card, the merge action or a context without a module', async () => {
  reset();
  for (const context of [cardContext(7), { moduleKey: 'lessonlock-card' }, {}, undefined]) {
    for (const name of ['getSettings', 'saveAddress', 'createKeyPair', 'clearPairing', 'setOptions', 'testConnection', 'dryRun']) {
      const result = await settingsHandler[name]({ payload: { url: TRIGGER_URL, noKeys: 'pass', repository: 'payments' }, context });
      assert.equal(result.ok, false, `${name} ${JSON.stringify(context)}`);
      assert.equal(result.code, 'NOT_SETTINGS');
    }
  }
  assert.equal(forge.store.size + forge.secrets.size, 0, 'nothing was written');
});

test('every key the companion stores matches the pattern the key-value store allows, braces stripped from UUIDs', async () => {
  reset();
  await pair();
  pullRequest(7, { title: 'PAY-48 index' });
  jira.codes['PAY-48'] = 'CLEARED';
  await check(mergeEvent(7));
  await check(mergeEvent(7, { repository: { uuid: REPO.toUpperCase() } }));
  const KVS_KEY = /^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/;
  assert.ok(forge.kvsKeys.length > 0);
  for (const key of forge.kvsKeys) assert.match(key, KVS_KEY);
  assert.equal(forge.store.get(`repo-workspace:${REPO.slice(1, -1)}`), WS);
});

// --- The merge check -------------------------------------------------------

test('a merge check event without a workspace, repository or pull request fails closed without asking anyone', async () => {
  reset();
  await pair();
  for (const event of [null, undefined, {}, { workspace: {}, repository: { uuid: REPO }, pullrequest: { id: 7 } },
    { workspace: { uuid: WS }, repository: {}, pullrequest: { id: 7 } }, { workspace: { uuid: WS }, repository: { uuid: REPO }, pullrequest: {} },
    { workspace: { uuid: WS }, repository: { uuid: REPO }, pullrequest: { id: 0 } }, { workspace: { uuid: '' }, repository: { uuid: REPO }, pullrequest: { id: 7 } }]) {
    const result = await check(event);
    assert.equal(result.success, false, JSON.stringify(event));
    assert.match(result.message, /could not read this pull request/);
  }
  assert.equal(forge.calls.length + jira.requests.length, 0);
});

test('a pull request number given as a string is checked like the number', async () => {
  reset();
  await pair();
  pullRequest(7, { title: 'PAY-48 index' });
  jira.codes['PAY-48'] = 'CLEARED';
  assert.deepEqual(await check(mergeEvent('7')), await check(mergeEvent(7)));
  assert.equal((await check(mergeEvent('7'))).success, true);
  // A number Bitbucket does not know: the pull request cannot be read, fails closed.
  assert.equal((await check(mergeEvent('7abc'))).success, false);
  assert.equal((await check(mergeEvent(99))).success, false);
});

test('end to end: a cleared work item passes; one not found next to it blocks; Jira answering only for known keys', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  // The site has a project OPS with no readable OPS-12.
  jira.projects.add('OPS');
  pullRequest(7, { branch: 'feature/pay-48-index', title: 'Add index' });
  pullRequest(8, { branch: 'feature/pay-48-index', title: 'Add index', commits: ['OPS-12 follow-up'] });
  const passed = await check(mergeEvent(7));
  assert.equal(passed.success, true, passed.message);
  const blocked = await check(mergeEvent(8));
  assert.equal(blocked.success, false);
  assert.match(blocked.message, /OPS-12: not found in Jira/);
  assert.doesNotMatch(blocked.message, /PAY-48/);
  // Every request reached Jira signed and was accepted (no 401 among them).
  assert.ok(jira.requests.length >= 3);
});

test('end to end: a word that looks like a key, in no project of the site, is named as not a work item and blocks nothing (K1)', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { branch: 'release-1', title: 'Switch hashing to SHA-256', description: 'Fixes CVE-2024-1234; the export is UTF-8.' });
  pullRequest(8, { branch: 'feature/pay-48-index', title: 'PAY-48 Switch hashing to SHA-256' });
  pullRequest(9, { title: 'PAY-99999 typo' });
  const words = await check(mergeEvent(7));
  assert.equal(words.success, true, words.message);
  assert.match(words.message, /^Lessonlock: No Jira work item is named .* Not work items: RELEASE-1, SHA-256, CVE-2024, UTF-8 \(no such Jira project\)\.$/);
  assert.doesNotMatch(words.message, /not found in Jira|Blocked/);
  // Jira was asked about each word, as the key it looks like, and answered the fixed output.
  const asked = jira.requests.map((request) => JSON.parse(request.body).issueKey);
  assert.deepEqual(asked.sort(), ['CVE-2024', 'RELEASE-1', 'SHA-256', 'UTF-8']);
  const mixed = await check(mergeEvent(8));
  assert.equal(mixed.success, true, mixed.message);
  assert.match(mixed.message, /PAY-48: cleared\. Not work items: SHA-256 \(no such Jira project\)\.$/);
  // A key of a project that exists is still not found: a block.
  const typo = await check(mergeEvent(9));
  assert.equal(typo.success, false);
  assert.match(typo.message, /PAY-99999: not found in Jira/);
  // The card shows the word as what it is, with Jira's code and words.
  const status = await callCard('getStatus', 8);
  const word = status.items.find((item) => item.key === 'SHA-256');
  assert.deepEqual(word, { key: 'SHA-256', code: 'UNKNOWN_PROJECT', pass: true, words: WORDS.UNKNOWN_PROJECT });
  assert.equal(status.verdict.state, 'CLEARED');
  // A workspace that requires a work item does not take the words for one.
  await callSettings('setOptions', { workspace: 'acme', noKeys: 'fail' });
  const required = await check(mergeEvent(7));
  assert.equal(required.success, false);
  assert.match(required.message, /requires one\. Not work items: RELEASE-1/);
});

test('an override in Jira blocks the merge check end to end', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'OVERRIDDEN';
  pullRequest(7, { title: 'PAY-48 index' });
  const result = await check(mergeEvent(7));
  assert.equal(result.success, false);
  assert.match(result.message, /overridden in Jira for one transition/);
});

test('a revoked key, an unreachable Jira, or a Bitbucket that fails makes the merge check fail closed', async () => {
  reset();
  const publicKey = await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index' });
  assert.equal((await check(mergeEvent(7))).success, true);
  jira.keys.get(keyIdOf(publicKey)).revokedAt = '2026-11-21T00:00:00.000Z';
  const revoked = await check(mergeEvent(7));
  assert.equal(revoked.success, false);
  assert.match(revoked.message, /did not accept the companion's key/);
  jira.keys.get(keyIdOf(publicKey)).revokedAt = null;
  forge.fetch = async () => {
    throw new Error('ECONNRESET');
  };
  const down = await check(mergeEvent(7));
  assert.equal(down.success, false);
  assert.match(down.message, /Jira could not be reached/);
  forge.fetch = webTrigger;
  forge.bitbucket = () => ({ status: 500, json: {} });
  const broken = await check(mergeEvent(7));
  assert.equal(broken.success, false);
  assert.match(broken.message, /fails closed/);
});

test('commits that cannot be read, or more commits than one page, are not cleared even when every named item is', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index', commitsStatus: 500 });
  pullRequest(8, { title: 'PAY-48 index', commits: ['PAY-48 one'], more: true });
  pullRequest(9, { title: 'No key here', commitsStatus: 403 });
  for (const id of [7, 8, 9]) {
    const result = await check(mergeEvent(id));
    assert.equal(result.success, false, `#${id}: ${result.message}`);
    assert.match(result.message, /Not cleared/);
  }
});

test('the function log of a merge check carries no title, description, branch or commit text', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CHECKS_OPEN';
  pullRequest(7, { title: 'PAY-48 Private title words', description: 'Private description words', branch: 'feature/pay-48-private-branch', commits: ['Private commit words'] });
  await check(mergeEvent(7));
  const text = logs.join('\n');
  assert.ok(logs.length > 0);
  assert.doesNotMatch(text, /Private|private-branch/);
});

// --- Merge with Lessonlock --------------------------------------------------

// The listing as Bitbucket returns it for the fields the companion asks for.
const allowed = { status: 200, json: { values: [{ uuid: REPO, full_name: 'acme/payments', workspace: { uuid: WS } }] } };
const merges = () => forge.calls.filter((call) => call.method !== 'GET');

test('a 404 from the repository listing is not permission to merge, and nothing is merged', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index' });
  bitbucket.access = {
    contributor: { status: 404, json: { error: { message: 'There is no API hosted at this URL' } } },
    admin: allowed,
  };
  const result = await callCard('mergeWithLessonlock', 7);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NOT_ALLOWED');
  assert.deepEqual(merges(), []);
});

test('a user the role-filtered listing does not show for either role may not merge', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index' });
  for (const access of [
    { contributor: { status: 200, json: { values: [] } }, admin: { status: 200, json: { values: [] } } },
    { contributor: { status: 200, json: {} }, admin: { status: 403, json: {} } },
    { contributor: { status: 401, json: {} }, admin: allowed },
  ]) {
    bitbucket.access = access;
    const result = await callCard('mergeWithLessonlock', 7);
    assert.equal(result.code, 'NOT_ALLOWED', JSON.stringify(access));
  }
  assert.deepEqual(merges(), []);
});

test('the merge action checks that the listing names this repository before it treats the user as a writer (A1)', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index' });
  bitbucket.access = {
    contributor: { status: 200, json: { values: [{ uuid: OTHER_REPO, full_name: 'acme/sandbox', workspace: { uuid: WS } }] } },
    admin: { status: 200, json: { values: [] } },
  };
  const result = await callCard('mergeWithLessonlock', 7);
  assert.equal(result.code, 'NOT_ALLOWED');
  assert.deepEqual(merges(), []);
});

test('a writer cannot merge a blocked, an incomplete or a closed pull request', async () => {
  reset();
  await pair();
  bitbucket.access = { contributor: allowed, admin: allowed };
  jira.codes['PAY-48'] = 'CHECKS_OPEN';
  jira.codes['PAY-49'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index' });
  pullRequest(8, { title: 'PAY-49 index', commits: ['PAY-49'], more: true });
  pullRequest(9, { title: 'PAY-49 index', state: 'DECLINED' });
  assert.equal((await callCard('mergeWithLessonlock', 7)).code, 'BLOCKED');
  assert.equal((await callCard('mergeWithLessonlock', 8)).code, 'BLOCKED');
  assert.equal((await callCard('mergeWithLessonlock', 9)).code, 'NOT_OPEN');
  assert.deepEqual(merges(), []);
});

test('a writer merges a cleared pull request with the stored strategy when the page asks for an unknown one', async () => {
  reset();
  await pair();
  await callSettings('setOptions', { mergeStrategy: 'squash' });
  bitbucket.access = { contributor: allowed, admin: allowed };
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index' });
  const result = await callCard('mergeWithLessonlock', 7, { strategy: 'rebase; drop table' });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.strategy, 'squash');
  const [merge] = merges();
  assert.equal(merge.as, 'app');
  assert.equal(JSON.parse(merge.body).merge_strategy, 'squash');
  assert.ok(decodeURIComponent(merge.path).includes(REPO), 'the merge names the repository by its UUID');
});

test('the card and the merge action cannot reach a pull request of a repository other than the one in their context', async () => {
  reset();
  await pair();
  bitbucket.access = { contributor: allowed, admin: allowed };
  jira.codes['PAY-48'] = 'CLEARED';
  pullRequest(7, { title: 'PAY-48 index' });
  const context = { moduleKey: 'lessonlock-merge', extension: { repository: { uuid: OTHER_REPO }, pullRequest: { id: 7 } } };
  const result = await handler.mergeWithLessonlock({ payload: { location: location(7) }, context });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NO_WORKSPACE');
  assert.deepEqual(merges(), []);
});

// --- Dry run ---------------------------------------------------------------

test('the dry run asks for the ten most recently updated open pull requests and says when there are more', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  jira.projects.add('OPS');
  for (let id = 1; id <= 12; id += 1) pullRequest(id, { title: id % 2 ? 'PAY-48 index' : 'OPS-1 fix' });
  pullRequest(13, { title: 'PAY-48 merged', state: 'MERGED' });
  const result = await callSettings('dryRun', { repository: 'payments' });
  assert.equal(result.ok, true, result.message);
  const listing = forge.calls.find((call) => /\/pullrequests\?/.test(call.path));
  const params = new URLSearchParams(listing.path.split('?')[1]);
  assert.equal(params.get('state'), 'OPEN');
  assert.equal(params.get('pagelen'), '10');
  assert.equal(params.get('sort'), '-updated_on');
  assert.equal(result.rows.length, 10);
  assert.deepEqual(result.rows.map((row) => row.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'in the order Bitbucket listed them');
  assert.deepEqual(result.counts, { pass: 5, blocked: 5, noKeys: 0, channel: 0 });
  assert.equal(result.line, '10 open pull requests: 5 would pass, 5 would be blocked. Only the 10 most recently updated were checked.');
});

test('the dry run with fewer than ten or no open pull requests says so plainly', async () => {
  reset();
  await pair();
  jira.codes['PAY-48'] = 'CLEARED';
  for (let id = 1; id <= 3; id += 1) pullRequest(id, { title: 'PAY-48 index' });
  const three = await callSettings('dryRun', { repository: 'payments' });
  assert.equal(three.rows.length, 3);
  assert.equal(three.line, '3 open pull requests: 3 would pass.');
  bitbucket.pullRequests.clear();
  const none = await callSettings('dryRun', { repository: 'payments' });
  assert.equal(none.rows.length, 0);
  assert.equal(none.line, 'No open pull requests in this repository.');
});

test('the dry run writes nothing in Bitbucket and reads as the user, so it never merges or sets a merge check', async () => {
  reset();
  await pair();
  bitbucket.access = { contributor: allowed, admin: allowed };
  jira.codes['PAY-48'] = 'CLEARED';
  for (let id = 1; id <= 4; id += 1) pullRequest(id, { title: 'PAY-48 index' });
  forge.calls.length = 0;
  await callSettings('dryRun', { repository: 'payments' });
  assert.ok(forge.calls.length > 0);
  for (const call of forge.calls) {
    assert.equal(call.method, 'GET', call.path);
    assert.equal(call.as, 'user', call.path);
    assert.doesNotMatch(call.path, /merge|commit\/[^/]+\/statuses|settings/, call.path);
  }
  assert.deepEqual(bitbucket.merged, []);
});

test('the dry run refuses a repository that is not a slug and counts an unreadable pull request as not checked', async () => {
  reset();
  await pair();
  for (const repository of ['../other', 'a/b', '', 'x'.repeat(101), 42]) {
    const result = await callSettings('dryRun', { repository });
    assert.equal(result.code, 'NO_REPOSITORY', String(repository));
  }
  assert.deepEqual(summarizeDryRun([{ verdict: { state: 'NO_PR', success: false } }, { verdict: { state: 'INCOMPLETE', success: false } }]), { pass: 0, blocked: 1, noKeys: 0, channel: 1 });
});
