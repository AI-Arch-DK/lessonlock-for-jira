import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprintOf, interpret, normalizeCode, normalizeUrl, signedRequest } from '../src/core/protocol.js';
// The other side of the channel, from the Jira app in this repository.
import { fingerprintOf as jiraFingerprint, newPairingCode, parseRequest } from '../../jira-app/src/core/companion.js';

test('a request the companion signs is accepted by the Jira app, with the origin it named', () => {
  const secret = newPairingCode();
  const now = 1_800_000_000_000;
  const request = signedRequest({ secret, issueKey: 'PAY-48', origin: { workspace: 'acme', repository: 'payments', pullRequest: 12 }, now });
  const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, [value]]));
  assert.deepEqual(parseRequest({ method: request.method, headers, body: request.body }, { secret, now }), {
    ok: true,
    issueKey: 'PAY-48',
    origin: { workspace: 'acme', repository: 'payments', pullRequest: 12 },
  });
  assert.equal(parseRequest({ method: request.method, headers, body: request.body }, { secret: newPairingCode(), now }).outputKey, 'unauthorized');
  assert.equal(fingerprintOf(secret), jiraFingerprint(secret));
});

test('the probe request carries only the workspace', () => {
  const request = signedRequest({ secret: 's', issueKey: 'LESSONLOCK-1', origin: { workspace: 'acme' } });
  assert.deepEqual(JSON.parse(request.body), { issueKey: 'LESSONLOCK-1', workspace: 'acme' });
});

test('addresses and codes pasted by the admin are checked for shape', () => {
  assert.equal(normalizeUrl(' https://00000000-0000-4000-8000-000000000000.webtrigger.atlassian.app/public/example-token-not-real/ '), 'https://00000000-0000-4000-8000-000000000000.webtrigger.atlassian.app/public/example-token-not-real');
  assert.equal(normalizeUrl('https://evil.example.com/public/x'), null);
  assert.equal(normalizeUrl('http://x.webtrigger.atlassian.app/public/x'), null);
  assert.equal(normalizeUrl('https://x.webtrigger.atlassian.app.evil.com/public/x'), null);
  const code = newPairingCode();
  assert.equal(normalizeCode(` ${code} `), code);
  assert.equal(normalizeCode('short'), null);
  assert.equal(normalizeCode('x'.repeat(200)), null);
});

test('answers of the Jira app are read by status and body; anything else fails closed', () => {
  assert.deepEqual(interpret({ status: 200, body: '{"code":"CLEARED","pass":true}' }), { code: 'CLEARED', pass: true });
  assert.deepEqual(interpret({ status: 200, body: '{"code":"CHECKS_OPEN","pass":false}' }), { code: 'CHECKS_OPEN', pass: false });
  assert.deepEqual(interpret({ status: 404, body: '{"code":"NOT_FOUND","pass":false}' }), { code: 'NOT_FOUND', pass: false });
  assert.deepEqual(interpret({ status: 401, body: '{"error":"UNAUTHORIZED"}' }), { code: 'UNAUTHORIZED', pass: false });
  assert.deepEqual(interpret({ status: 400, body: '' }), { code: 'BAD_REQUEST', pass: false });
  assert.deepEqual(interpret({ status: 200, body: '{"pass":true}' }), { code: 'UNVERIFIABLE', pass: false });
  assert.deepEqual(interpret({ status: 502, body: 'gateway' }), { code: 'UNVERIFIABLE', pass: false });
});
