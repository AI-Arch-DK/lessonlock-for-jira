import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import {
  fingerprintOf,
  keyIdOf,
  MAX_BODY_BYTES,
  MAX_SKEW_MS,
  OUTPUTS,
  outputFor,
  parseCompanionKey,
  parseLabel,
  projectKeyOf,
  PROTOCOL_OUTPUTS,
  signedText,
  unreadableAnswer,
  verifyCompanionRequest,
} from '../../src/core/companion.js';
import { describeAudit } from '../../src/core/audit.js';
import { CODES } from '../../src/core/evaluate.js';

// A companion's key pair, made here the way the companion makes it.
const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, publicKey: publicKey.export({ format: 'jwk' }).x };
};
const companion = pair();
const keyId = keyIdOf(companion.publicKey);
const now = 1_800_000_000_000;
const timestamp = String(Math.floor(now / 1000));

const signed = (body, { ts = timestamp, by = companion, id = keyId, nonce = randomBytes(16).toString('base64url'), method = 'POST', headers = {} } = {}) => ({
  method,
  headers: {
    'X-Lessonlock-Key': [id],
    'x-lessonlock-timestamp': [ts],
    'x-lessonlock-nonce': [nonce],
    'x-lessonlock-signature': [sign(null, Buffer.from(signedText({ keyId: id, timestamp: ts, nonce, body }), 'utf8'), by.privateKey).toString('base64url')],
    ...headers,
  },
  body,
});

// The store: the registered keys, and the nonces seen.
const store = (keys = [{ keyId, label: 'acme', publicKey: companion.publicKey, revokedAt: null }]) => {
  const seen = new Set();
  return {
    findKey: async (id) => keys.find((key) => key.keyId === id) ?? null,
    recordNonce: async (id, nonce) => (seen.has(`${id}|${nonce}`) ? false : (seen.add(`${id}|${nonce}`), true)),
  };
};
const verify = (request, options = {}) => verifyCompanionRequest({ request, now, ...store(), ...options });

test('a request signed by a paired key within the window is accepted, the work item normalised', async () => {
  const body = JSON.stringify({ issueKey: ' pay-48 ', workspace: 'acme', repository: 'payments', pullRequest: 12 });
  assert.deepEqual(await verify(signed(body)), {
    ok: true,
    keyId,
    label: 'acme',
    issueKey: 'PAY-48',
    origin: { workspace: 'acme', repository: 'payments', pullRequest: 12 },
  });
});

test('origin fields are optional, shortened and never trusted for anything else', async () => {
  const body = JSON.stringify({ issueKey: 'PAY-48', workspace: 'w'.repeat(200), pullRequest: '12', extra: { accountId: 'x' } });
  const parsed = await verify(signed(body));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.origin.workspace.length, 64);
  assert.equal(parsed.origin.repository, null);
  assert.equal(parsed.origin.pullRequest, null);
});

test('unsigned, unknown, revoked, stale, foreign, tampered, replayed or non-POST requests are refused as unauthorized', async () => {
  const body = JSON.stringify({ issueKey: 'PAY-48' });
  const reason = async (request, options) => {
    const verdict = await verify(request, options);
    assert.equal(verdict.outputKey, PROTOCOL_OUTPUTS.UNAUTHORIZED);
    return verdict.reason;
  };
  assert.equal(await reason({ method: 'POST', headers: {}, body }), 'unsigned');
  assert.equal(await reason(signed(body, { method: 'GET' })), 'method');
  assert.equal(await reason(signed(JSON.stringify({ issueKey: 'PAY-48', pad: 'x'.repeat(MAX_BODY_BYTES) }))), 'too-large');
  assert.equal(await reason(signed(body, { headers: { 'x-lessonlock-nonce': ['short'] } })), 'format');
  // A key nobody added, and a key that was revoked.
  const stranger = pair();
  assert.equal(await reason(signed(body, { by: stranger, id: keyIdOf(stranger.publicKey) })), 'unknown-key');
  assert.equal(
    await reason(signed(body), store([{ keyId, label: 'acme', publicKey: companion.publicKey, revokedAt: '2026-11-08T10:00:00.000Z' }])),
    'revoked',
  );
  // Outside the window, either way.
  assert.equal(await reason(signed(body, { ts: String(Math.floor((now - MAX_SKEW_MS - 1000) / 1000)) })), 'stale');
  assert.equal(await reason(signed(body, { ts: String(Math.floor((now + MAX_SKEW_MS + 1000) / 1000)) })), 'stale');
  // Signed by another key under the paired key's ID.
  assert.equal(await reason(signed(body, { by: stranger })), 'signature');
  // A changed body, work item or origin, breaks the signature.
  for (const changed of [{ issueKey: 'PAY-49' }, { issueKey: 'PAY-48', workspace: 'other' }]) {
    assert.equal(await reason({ ...signed(body), body: JSON.stringify(changed) }), 'signature');
  }
  // The same request twice: the second is a replay.
  const once = signed(body);
  const shared = store();
  assert.equal((await verify(once, shared)).ok, true);
  assert.equal(await reason(once, shared), 'replayed');
});

test('the first protocol (a shared code, HMAC) is not accepted', async () => {
  const body = JSON.stringify({ issueKey: 'PAY-48' });
  const ts = timestamp;
  const legacy = {
    method: 'POST',
    headers: { 'x-lessonlock-timestamp': [ts], 'x-lessonlock-signature': [createHmac('sha256', 'old-pairing-code').update(`${ts}.${body}`).digest('hex')] },
    body,
  };
  const verdict = await verify(legacy);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.outputKey, PROTOCOL_OUTPUTS.UNAUTHORIZED);
});

test('nothing is looked up for a malformed request, and a nonce is recorded only after a valid signature', async () => {
  const looked = [];
  const recorded = [];
  const spy = {
    findKey: async (id) => (looked.push(id), id === keyId ? { keyId, label: 'acme', publicKey: companion.publicKey, revokedAt: null } : null),
    recordNonce: async (id, nonce) => (recorded.push(nonce), true),
  };
  await verify({ method: 'POST', headers: {}, body: '{}' }, spy);
  assert.deepEqual(looked, []);
  await verify(signed('{"issueKey":"PAY-48"}', { by: pair() }), spy);
  assert.deepEqual(recorded, [], 'a bad signature records no nonce');
});

test('a validly signed request with a bad body is a bad request, not unauthorized', async () => {
  const bad = (body) => verify(signed(body));
  assert.equal((await bad('not json')).outputKey, PROTOCOL_OUTPUTS.BAD_REQUEST);
  assert.equal((await bad('[]')).reason, 'shape');
  assert.equal((await bad(JSON.stringify({ issueKey: 'pay 48' }))).reason, 'issue-key');
  assert.equal((await bad(JSON.stringify({}))).reason, 'issue-key');
});

test('every reason code has an output; unknown codes fail closed', () => {
  for (const code of Object.values(CODES)) assert.ok(OUTPUTS[code], code);
  assert.equal(outputFor(CODES.CLEARED), 'cleared');
  assert.equal(outputFor('SOMETHING_ELSE'), 'unverifiable');
  assert.equal(outputFor(undefined), 'unverifiable');
});

test("a work item the app could not read passes only on Jira's word that its project is missing", () => {
  // The project key is what stands before the last dash.
  for (const [issueKey, projectKey] of [['PAY-48', 'PAY'], ['SHA-256', 'SHA'], ['ISO-8601', 'ISO'], ['CVE-2024', 'CVE'], ['RELEASE-1', 'RELEASE'], ['A_B2-7', 'A_B2']]) {
    assert.equal(projectKeyOf(issueKey), projectKey);
  }
  for (const odd of ['NODASH', '', null, undefined]) assert.equal(projectKeyOf(odd), '', String(odd));
  assert.equal(PROTOCOL_OUTPUTS.UNKNOWN_PROJECT, 'unknown-project');
  assert.deepEqual(unreadableAnswer(false), { code: 'UNKNOWN_PROJECT', outputKey: 'unknown-project' });
  // The project exists, Jira could not be asked, or the value is not Jira's
  // own false: a block, as before.
  for (const value of [true, null, undefined, 0, '', 'false', {}, []]) {
    assert.deepEqual(unreadableAnswer(value), { code: 'NOT_FOUND', outputKey: 'not-found' }, JSON.stringify(value));
  }
});

test('a companion key is checked for shape and named by its fingerprint', () => {
  const parsed = parseCompanionKey(` ${companion.publicKey} `);
  assert.deepEqual(parsed, { ok: true, publicKey: companion.publicKey, keyId });
  assert.match(keyId, /^[0-9a-f]{32}$/);
  assert.match(fingerprintOf(companion.publicKey), /^[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$/);
  assert.equal(fingerprintOf(companion.publicKey), keyId.slice(0, 12).match(/.{4}/g).join(' '));
  assert.notEqual(fingerprintOf(pair().publicKey), fingerprintOf(companion.publicKey));
  for (const bad of ['', 'not a key', 'A'.repeat(43), companion.publicKey.slice(1), null]) {
    assert.equal(parseCompanionKey(bad).ok, false, String(bad));
  }
  assert.deepEqual(parseLabel('  acme  workspace '), { ok: true, label: 'acme workspace' });
  assert.equal(parseLabel('').ok, false);
  assert.equal(parseLabel('x'.repeat(81)).ok, false);
});

test('audit lines for the companion name the workspace, the key and the code, never a person', () => {
  const sent = describeAudit({ action: 'COMPANION_REQUEST', actor: null, detail: { key: 'PAY-48', workspace: 'acme', repository: 'payments', pullRequest: 12, code: 'CHECKS_OPEN', companion: 'acme' } });
  assert.deepEqual(sent, { label: 'Bitbucket companion request', detail: 'acme/payments; pull request #12; reason code CHECKS_OPEN sent; key "acme"', by: 'companion' });
  const missing = describeAudit({ action: 'COMPANION_REQUEST', actor: null, detail: { key: 'PAY-99', code: 'NOT_FOUND' } });
  assert.equal(missing.detail, 'work item not found: reason code withheld');
  const word = describeAudit({ action: 'COMPANION_REQUEST', actor: null, detail: { key: 'SHA-256', workspace: 'acme', code: 'UNKNOWN_PROJECT', companion: 'acme' } });
  assert.equal(word.detail, 'acme; no such project, so not a work item key: UNKNOWN_PROJECT sent; key "acme"');
  const line = (value) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'companionKey', label: 'acme', fingerprint: '3f9a 1c2b 4d5e', value } }).detail;
  assert.equal(line(true), 'Bitbucket companion key 3f9a 1c2b 4d5e (acme) added');
  assert.equal(line(false), 'Bitbucket companion key 3f9a 1c2b 4d5e (acme) revoked');
  // Entries of the first protocol still read.
  assert.equal(describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'companionSecret', value: true } }).detail, 'Bitbucket pairing code generated; earlier codes no longer work');
});
