import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprintOf, interpret, keyIdOf, newKeyPair, normalizeUrl, signedRequest } from '../src/core/protocol.js';
// The other side of the channel, from the Jira app in this repository.
import {
  fingerprintOf as jiraFingerprint,
  keyIdOf as jiraKeyId,
  parseCompanionKey,
  verifyCompanionRequest,
} from '../../jira-app/src/core/companion.js';

// Jira's side with one paired key, as its store would answer.
const jira = (publicKey, { revokedAt = null } = {}) => {
  const seen = new Set();
  const added = parseCompanionKey(publicKey);
  return {
    findKey: async (id) => (added.ok && id === added.keyId ? { keyId: added.keyId, label: 'acme', publicKey: added.publicKey, revokedAt } : null),
    recordNonce: async (id, nonce) => (seen.has(nonce) ? false : (seen.add(nonce), true)),
  };
};
// Jira's web trigger gets header values as arrays.
const asReceived = (request) => ({ ...request, headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, [value]])) });

test('a request the companion signs with its key is accepted by the Jira app, with the origin it named', async () => {
  const key = newKeyPair();
  const now = 1_800_000_000_000;
  const request = signedRequest({ key, issueKey: 'PAY-48', origin: { workspace: 'acme', repository: 'payments', pullRequest: 12 }, now });
  assert.deepEqual(await verifyCompanionRequest({ request: asReceived(request), now, ...jira(key.publicKey) }), {
    ok: true,
    keyId: keyIdOf(key.publicKey),
    label: 'acme',
    issueKey: 'PAY-48',
    origin: { workspace: 'acme', repository: 'payments', pullRequest: 12 },
  });
  // Another companion's key, a revoked key, a changed body: all refused.
  const other = newKeyPair();
  assert.equal((await verifyCompanionRequest({ request: asReceived(request), now, ...jira(other.publicKey) })).reason, 'unknown-key');
  assert.equal((await verifyCompanionRequest({ request: asReceived(request), now, ...jira(key.publicKey, { revokedAt: 'x' }) })).reason, 'revoked');
  const changed = { ...asReceived(request), body: JSON.stringify({ issueKey: 'PAY-49', workspace: 'acme' }) };
  assert.equal((await verifyCompanionRequest({ request: changed, now, ...jira(key.publicKey) })).reason, 'signature');
});

test('the key pair: a private key to keep, a public key both sides name the same way', () => {
  const key = newKeyPair();
  assert.equal(key.privateJwk.kty, 'OKP');
  assert.equal(key.privateJwk.crv, 'Ed25519');
  assert.ok(typeof key.privateJwk.d === 'string' && key.privateJwk.d.length === 43);
  assert.match(key.publicKey, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(parseCompanionKey(key.publicKey).ok, true, 'the Jira admin page takes it');
  assert.equal(keyIdOf(key.publicKey), jiraKeyId(key.publicKey));
  assert.equal(fingerprintOf(key.publicKey), jiraFingerprint(key.publicKey));
  assert.notEqual(newKeyPair().publicKey, key.publicKey);
  // The request carries the public key's ID and never the private key.
  const request = signedRequest({ key, issueKey: 'PAY-48' });
  assert.equal(request.headers['x-lessonlock-key'], keyIdOf(key.publicKey));
  assert.doesNotMatch(JSON.stringify(request), new RegExp(key.privateJwk.d));
});

test('the probe request carries only the workspace', () => {
  const request = signedRequest({ key: newKeyPair(), issueKey: 'LESSONLOCK-1', origin: { workspace: 'acme' } });
  assert.deepEqual(JSON.parse(request.body), { issueKey: 'LESSONLOCK-1', workspace: 'acme' });
});

test('addresses pasted by the admin are checked for shape', () => {
  assert.equal(normalizeUrl(' https://00000000-0000-4000-8000-000000000000.webtrigger.atlassian.app/public/example-token-not-real/ '), 'https://00000000-0000-4000-8000-000000000000.webtrigger.atlassian.app/public/example-token-not-real');
  assert.equal(normalizeUrl('https://evil.example.com/public/x'), null);
  assert.equal(normalizeUrl('http://x.webtrigger.atlassian.app/public/x'), null);
  assert.equal(normalizeUrl('https://x.webtrigger.atlassian.app.evil.com/public/x'), null);
});

test('answers of the Jira app are read by status and body; anything else fails closed', () => {
  assert.deepEqual(interpret({ status: 200, body: '{"code":"CLEARED","pass":true}' }), { code: 'CLEARED', pass: true });
  assert.deepEqual(interpret({ status: 200, body: '{"code":"CHECKS_OPEN","pass":false}' }), { code: 'CHECKS_OPEN', pass: false });
  assert.deepEqual(interpret({ status: 404, body: '{"code":"NOT_FOUND","pass":false}' }), { code: 'NOT_FOUND', pass: false });
  // A key whose project does not exist passes, on the declared output only.
  assert.deepEqual(interpret({ status: 200, body: '{"code":"UNKNOWN_PROJECT","pass":true}' }), { code: 'UNKNOWN_PROJECT', pass: true });
  assert.deepEqual(interpret({ status: 404, body: '{"code":"UNKNOWN_PROJECT","pass":true}' }), { code: 'UNKNOWN_PROJECT', pass: false });
  assert.deepEqual(interpret({ status: 200, body: '{"code":"UNKNOWN_PROJECT","pass":false}' }), { code: 'UNKNOWN_PROJECT', pass: false });
  assert.deepEqual(interpret({ status: 401, body: '{"error":"UNAUTHORIZED"}' }), { code: 'UNAUTHORIZED', pass: false });
  assert.deepEqual(interpret({ status: 400, body: '' }), { code: 'BAD_REQUEST', pass: false });
  assert.deepEqual(interpret({ status: 200, body: '{"pass":true}' }), { code: 'UNVERIFIABLE', pass: false });
  assert.deepEqual(interpret({ status: 502, body: 'gateway' }), { code: 'UNVERIFIABLE', pass: false });
});
