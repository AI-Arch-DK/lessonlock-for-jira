import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fingerprintOf,
  MAX_BODY_BYTES,
  MAX_SKEW_MS,
  newPairingCode,
  OUTPUTS,
  outputFor,
  parseRequest,
  PROTOCOL_OUTPUTS,
  sign,
} from '../../src/core/companion.js';
import { describeAudit } from '../../src/core/audit.js';
import { CODES } from '../../src/core/evaluate.js';

const secret = 'test-pairing-code';
const now = 1_800_000_000_000;
const timestamp = String(Math.floor(now / 1000));

const signed = (body, { ts = timestamp, key = secret, method = 'POST', headers = {} } = {}) => ({
  method,
  headers: { 'X-Lessonlock-Timestamp': [ts], 'x-lessonlock-signature': [sign({ secret: key, timestamp: ts, body })], ...headers },
  body,
});

test('a signed request within the time window is accepted and the key is normalised', () => {
  const body = JSON.stringify({ issueKey: ' pay-48 ', workspace: 'acme', repository: 'payments', pullRequest: 12 });
  assert.deepEqual(parseRequest(signed(body), { secret, now }), {
    ok: true,
    issueKey: 'PAY-48',
    origin: { workspace: 'acme', repository: 'payments', pullRequest: 12 },
  });
});

test('origin fields are optional, shortened and never trusted for anything else', () => {
  const body = JSON.stringify({ issueKey: 'PAY-48', workspace: 'w'.repeat(200), pullRequest: '12', extra: { accountId: 'x' } });
  const parsed = parseRequest(signed(body), { secret, now });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.origin.workspace.length, 64);
  assert.equal(parsed.origin.repository, null);
  assert.equal(parsed.origin.pullRequest, null);
});

test('unsigned, stale, foreign, oversized or non-POST requests are refused as unauthorized', () => {
  const body = JSON.stringify({ issueKey: 'PAY-48' });
  const refused = (request, options = {}) => parseRequest(request, { secret, now, ...options });
  assert.equal(refused({ method: 'POST', headers: {}, body }).outputKey, PROTOCOL_OUTPUTS.UNAUTHORIZED);
  assert.equal(refused(signed(body, { key: 'another-code' })).reason, 'signature');
  assert.equal(refused(signed(body, { ts: String(Math.floor((now - MAX_SKEW_MS - 1000) / 1000)) })).reason, 'stale');
  assert.equal(refused(signed(body, { ts: String(Math.floor((now + MAX_SKEW_MS + 1000) / 1000)) })).reason, 'stale');
  assert.equal(refused(signed(body, { method: 'GET' })).reason, 'method');
  assert.equal(refused(signed(JSON.stringify({ issueKey: 'PAY-48', pad: 'x'.repeat(MAX_BODY_BYTES) }))).reason, 'too-large');
  assert.equal(refused(signed(body), { secret: null }).reason, 'not-paired');
  // A tampered body fails the signature even though it is otherwise valid.
  const tampered = { ...signed(body), body: JSON.stringify({ issueKey: 'PAY-49' }) };
  assert.equal(refused(tampered).reason, 'signature');
  // Signatures of a different length never match and never throw.
  const short = signed(body);
  short.headers['x-lessonlock-signature'] = ['abc'];
  assert.equal(refused(short).reason, 'signature');
});

test('a signed request with a bad body is a bad request, not unauthorized', () => {
  const bad = (body) => parseRequest(signed(body), { secret, now });
  assert.equal(bad('not json').outputKey, PROTOCOL_OUTPUTS.BAD_REQUEST);
  assert.equal(bad('[]').reason, 'shape');
  assert.equal(bad(JSON.stringify({ issueKey: 'pay 48' })).reason, 'issue-key');
  assert.equal(bad(JSON.stringify({})).reason, 'issue-key');
});

test('every reason code has an output; unknown codes fail closed', () => {
  for (const code of Object.values(CODES)) assert.ok(OUTPUTS[code], code);
  assert.equal(outputFor(CODES.CLEARED), 'cleared');
  assert.equal(outputFor('SOMETHING_ELSE'), 'unverifiable');
  assert.equal(outputFor(undefined), 'unverifiable');
});

test('pairing codes are long, distinct and shown only as a fingerprint', () => {
  const a = newPairingCode();
  const b = newPairingCode();
  assert.ok(a.length >= 40 && a !== b);
  assert.equal(fingerprintOf(a).length, 8);
  assert.equal(fingerprintOf(a), fingerprintOf(a));
  assert.notEqual(fingerprintOf(a), fingerprintOf(b));
  assert.equal(fingerprintOf(null), null);
  assert.ok(!fingerprintOf(a).includes(a.slice(0, 8)));
});

test('audit lines for the companion name the workspace and the code, never a person', () => {
  const sent = describeAudit({ action: 'COMPANION_REQUEST', actor: null, detail: { key: 'PAY-48', workspace: 'acme', repository: 'payments', pullRequest: 12, code: 'CHECKS_OPEN' } });
  assert.deepEqual(sent, { label: 'Bitbucket companion request', detail: 'acme/payments; pull request #12; reason code CHECKS_OPEN sent', by: 'companion' });
  const missing = describeAudit({ action: 'COMPANION_REQUEST', actor: null, detail: { key: 'PAY-99', code: 'NOT_FOUND' } });
  assert.equal(missing.detail, 'work item not found: reason code withheld');
  assert.equal(describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'companionSecret', value: true } }).detail, 'Bitbucket pairing code generated; earlier codes no longer work');
  assert.equal(describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'companionSecret', value: false } }).detail, 'Bitbucket pairing revoked');
});
