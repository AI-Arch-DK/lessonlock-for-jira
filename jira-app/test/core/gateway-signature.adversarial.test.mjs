// Adversarial tests of the signed-gateway protocol (decisions N and Q), Jira
// side, with the gateway's own signing code imported from
// tools/lessonlock-gateway so the two ends are held to one canonical text.
// Every key pair is made when the test runs; nothing here is a real key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { changeLevels, decideAccess, DEFAULT_LEVELS, rowFor } from '../../src/core/access.js';
import { describeAudit } from '../../src/core/audit.js';
import { declarationOf } from '../../src/core/declared.js';
import {
  attestationDetail,
  checkAttestation,
  gatewayKindOf,
  INVALID,
  MAX_SKEW_SECONDS,
  NONCE_TTL_MINUTES,
  parseAttestation,
  parsePublicKey,
  signedInputsOf,
  signedMessage,
  verifySignature,
  verifyWith,
} from '../../src/core/gateway.js';
import { attestation as gatewayAttestation, signedText as gatewaySignedText } from '../../../tools/lessonlock-gateway/src/sign.js';
import { createProxy } from '../../../tools/lessonlock-gateway/src/proxy.js';

const NOW = 1762600000000;
const TS = String(NOW / 1000);
const NONCE = 'EBESExQVFhcYGRobHB0eHw';
const TOOL = 'propose-lessons';
const PAYLOAD = Object.freeze({ issueKey: 'PAY-48', route: 'host-local', model: 'qwen2.5:7b-instruct' });

const pairOf = () => {
  const pair = generateKeyPairSync('ed25519');
  return { privateKey: pair.privateKey, publicKey: pair.publicKey.export({ format: 'jwk' }).x, publicKeyObject: pair.publicKey };
};
// Two registered gateways and one stranger that is registered nowhere.
const A = { ...pairOf(), gatewayId: 'gw-a', name: 'Workstation', kind: 'local' };
const B = { ...pairOf(), gatewayId: 'gw-b', name: 'Build server', kind: 'internal' };
const STRANGER = pairOf();
const registered = (gateway, extra = {}) => ({ gatewayId: gateway.gatewayId, name: gateway.name, kind: gateway.kind, publicKey: gateway.publicKey, revokedAt: null, ...extra });

// Signs as a gateway would: over the Jira side's own canonical text.
const attest = ({ privateKey = A.privateKey, gatewayId = A.gatewayId, ts = TS, nonce = NONCE, tool = TOOL, issueKey = PAYLOAD.issueKey, route = PAYLOAD.route, model = PAYLOAD.model } = {}) => {
  const message = signedMessage({ gatewayId, ts, nonce, tool, issueKey, route, model });
  return ['v2', gatewayId, ts, nonce, sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url')].join('.');
};
const withSig = (token, sig) => [...token.split('.').slice(0, 4), sig].join('.');

// The store in memory, with the primary key of ai_gateway_nonces and a count
// of what was asked of it.
const memoryStore = (gateways = [registered(A), registered(B)]) => {
  const nonces = new Set();
  const calls = { findGateway: 0, recordNonce: 0 };
  return {
    nonces,
    calls,
    findGateway: async (gatewayId) => {
      calls.findGateway += 1;
      return gateways.find((gateway) => gateway.gatewayId === gatewayId) ?? null;
    },
    recordNonce: async (gatewayId, nonce) => {
      calls.recordNonce += 1;
      const key = `${gatewayId}|${nonce}`;
      if (nonces.has(key)) return false;
      nonces.add(key);
      return true;
    },
  };
};
const verify = (attestation, { payload = PAYLOAD, tool = TOOL, store = memoryStore(), now = NOW } = {}) =>
  verifyWith({ payload: { ...payload, attestation }, tool, now, ...store });

// The local row opened at SEALED, so that only a valid local signature gets anything there.
const SEALED_LEVELS = changeLevels(DEFAULT_LEVELS, { row: 'local', level: 'SEALED', variant: 'ALL' }).levels;
assert.ok(SEALED_LEVELS, 'the level table for the tests');
const decideAtSealed = (verdict) =>
  decideAccess({ levels: SEALED_LEVELS, caller: 'mcp', gatewayKind: gatewayKindOf(verdict), projects: [{ projectId: '10', level: 'SEALED' }] });

test('a signature made with a key other than the registered one is bad_signature, and the request is decided on the external row', async () => {
  const verdict = await verify(attest({ privateKey: STRANGER.privateKey }));
  assert.deepEqual(verdict, { status: 'invalid', reason: INVALID.BAD_SIGNATURE, gatewayId: A.gatewayId });
  assert.equal(rowFor('mcp', gatewayKindOf(verdict)), 'external');
  assert.equal(decideAtSealed(verdict).decision, 'DENIED');
  assert.deepEqual(attestationDetail(verdict), { attestation: 'invalid:bad_signature', gatewayId: A.gatewayId });
});

test('a signature by another registered gateway does not verify under the first one\'s ID, and under its own ID it is decided as that gateway, not the one the caller named in the route', async () => {
  const labelledAsA = await verify(attest({ privateKey: B.privateKey, gatewayId: A.gatewayId }));
  assert.equal(labelledAsA.reason, INVALID.BAD_SIGNATURE);
  // The same key under its own ID: the request is B's, an internal gateway,
  // whatever the payload declares.
  const asB = await verify(attest({ privateKey: B.privateKey, gatewayId: B.gatewayId }), { payload: PAYLOAD });
  assert.deepEqual(asB, { status: 'valid', gatewayId: B.gatewayId, name: B.name, kind: 'internal' });
  assert.equal(rowFor('mcp', gatewayKindOf(asB)), 'internal');
  assert.equal(declarationOf(PAYLOAD).route, 'host-local', 'the declared route is only a label');
});

test('a revoked gateway\'s valid signature is reported as revoked, names the gateway, and leaves no nonce behind', async () => {
  const store = memoryStore([registered(A, { revokedAt: '2026-11-08T12:00:00.000Z' }), registered(B)]);
  const verdict = await verify(attest(), { store });
  assert.deepEqual(verdict, { status: 'invalid', reason: INVALID.REVOKED, gatewayId: A.gatewayId });
  assert.equal(store.nonces.size, 0);
  assert.equal(store.calls.recordNonce, 0);
  // A revocation recorded as a Date, as a database driver may hand it over, counts too.
  const dated = memoryStore([registered(A, { revokedAt: new Date(NOW) })]);
  assert.equal((await verify(attest(), { store: dated })).reason, INVALID.REVOKED);
});

test('a gateway ID the caller made up is reported as unknown and never reaches the audit detail', async () => {
  const chosen = 'not-registered-anywhere-' + 'x'.repeat(30);
  const verdict = await verify(attest({ gatewayId: chosen, privateKey: STRANGER.privateKey }));
  assert.deepEqual(verdict, { status: 'invalid', reason: INVALID.UNKNOWN_GATEWAY });
  assert.deepEqual(attestationDetail(verdict), { attestation: 'invalid:unknown_gateway' });
  assert.ok(!JSON.stringify(attestationDetail(verdict)).includes(chosen));
});

test('registration refuses every shape of garbage and every other encoding of a real key, with one fixed message that never echoes the input', () => {
  const spki = A.publicKeyObject.export({ type: 'spki', format: 'der' });
  const raw = Buffer.from(A.publicKey, 'base64url');
  const garbage = [
    A.publicKeyObject.export({ type: 'spki', format: 'pem' }),
    spki.toString('base64url'),
    raw.toString('hex'),
    raw.toString('base64'),
    JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: A.publicKey }),
    `${A.publicKey.slice(0, 20)} ${A.publicKey.slice(20)}`,
    Buffer.concat([raw, Buffer.from([0])]).toString('base64url'),
    raw.subarray(0, 31).toString('base64url'),
    `v2.${A.gatewayId}.${TS}.${NONCE}`,
    { value: 42 },
    { publicKey: A.publicKey },
    [A.publicKey],
  ];
  for (const value of garbage) {
    const result = parsePublicKey(value);
    assert.equal(result.ok, false, String(value).slice(0, 40));
    assert.equal(result.message, "Paste the gateway's public key: 43 characters that the gateway prints when it creates its keys.");
    assert.equal(result.publicKey, undefined);
  }
  // Standard base64 of the same 32 bytes differs from base64url only when the
  // bytes contain 0x3e or 0x3f in the right places; a key with a '+' or '/'
  // in it is refused as such.
  const withPlus = 'A'.repeat(42) + '+';
  const withSlash = 'A'.repeat(42) + '/';
  assert.equal(parsePublicKey(withPlus).ok, false);
  assert.equal(parsePublicKey(withSlash).ok, false);
  // The real thing, also wrapped as a client wraps it.
  assert.deepEqual(parsePublicKey(A.publicKey), { ok: true, publicKey: A.publicKey });
  assert.deepEqual(parsePublicKey({ value: `\n${B.publicKey}\t` }), { ok: true, publicKey: B.publicKey });
});

test('changing any one signed field (gateway ID, time, nonce, tool, work item key, route, model) invalidates the signature, and each is decided as an external client', async () => {
  const token = attest();
  const parts = token.split('.');
  const relabelled = (index, value) => [...parts.slice(0, index), value, ...parts.slice(index + 1)].join('.');
  const cases = [
    // In the token: the ID of another registered gateway, the time, the nonce.
    { token: relabelled(1, B.gatewayId), reason: INVALID.BAD_SIGNATURE },
    { token: relabelled(2, String(Number(TS) + 1)), reason: INVALID.BAD_SIGNATURE },
    { token: relabelled(2, String(Number(TS) - 1)), reason: INVALID.BAD_SIGNATURE },
    { token: relabelled(3, 'AAAAAAAAAAAAAAAAAAAAAA'), reason: INVALID.BAD_SIGNATURE },
    // In the request: the tool the app named, the inputs.
    { token, tool: 'read-incident-postmortem', reason: INVALID.BAD_SIGNATURE },
    { token, tool: 'get-lessonlock-status', reason: INVALID.BAD_SIGNATURE },
    { token, payload: { ...PAYLOAD, issueKey: 'PAY-49' }, reason: INVALID.BAD_SIGNATURE },
    { token, payload: { ...PAYLOAD, route: 'org-internal' }, reason: INVALID.BAD_SIGNATURE },
    { token, payload: { ...PAYLOAD, route: undefined }, reason: INVALID.BAD_SIGNATURE },
    { token, payload: { ...PAYLOAD, model: 'qwen2.5:72b-instruct' }, reason: INVALID.BAD_SIGNATURE },
    { token, payload: { ...PAYLOAD, model: '' }, reason: INVALID.BAD_SIGNATURE },
  ];
  for (const { token: used, reason, ...rest } of cases) {
    const verdict = await verify(used, rest);
    assert.equal(verdict.status, 'invalid', JSON.stringify(rest));
    assert.equal(verdict.reason, reason, JSON.stringify(rest));
    assert.equal(rowFor('mcp', gatewayKindOf(verdict)), 'external');
  }
  // Unchanged, it verifies: the cases above fail for their change alone.
  assert.equal((await verify(token)).status, 'valid');
});

test('the order of the signed fields is fixed: route and model swapped, or key and route swapped, do not verify', async () => {
  const token = attest({ issueKey: 'PAY-48', route: 'host-local', model: 'org-internal' });
  assert.equal((await verify(token, { payload: { issueKey: 'PAY-48', route: 'org-internal', model: 'host-local' } })).reason, INVALID.BAD_SIGNATURE);
  assert.equal((await verify(token, { payload: { issueKey: 'host-local', route: 'PAY-48', model: 'org-internal' } })).reason, INVALID.BAD_SIGNATURE);
  assert.equal((await verify(token, { payload: { issueKey: 'PAY-48', route: 'host-local', model: 'org-internal' } })).status, 'valid');
});

test('whitespace and letter case of the work item key are signed: PAY-48 does not verify as pay-48, " PAY-48", "PAY-48 " or "PAY-48\\n"', async () => {
  const token = attest({ issueKey: 'PAY-48' });
  for (const issueKey of ['pay-48', 'Pay-48', ' PAY-48', 'PAY-48 ', 'PAY-48\n', 'PAY-48​', 'PAY-048', 'PAY48']) {
    assert.equal((await verify(token, { payload: { ...PAYLOAD, issueKey } })).reason, INVALID.BAD_SIGNATURE, JSON.stringify(issueKey));
  }
  // The other way round, a gateway that signed a lower-case key: the
  // signature verifies for exactly that string, and the app upper-cases the
  // key afterwards (rovo.js issueKeyOf) without touching the signed text.
  const lower = attest({ issueKey: 'pay-48' });
  assert.equal((await verify(lower, { payload: { ...PAYLOAD, issueKey: 'pay-48' } })).status, 'valid');
  assert.equal((await verify(lower, { payload: { ...PAYLOAD, issueKey: 'PAY-48' } })).reason, INVALID.BAD_SIGNATURE);
});

test('unicode in the model name and the key is signed as its exact UTF-8: a composed e does not verify as its decomposed twin, and a lone surrogate signs the same as U+FFFD', async () => {
  const composed = 'modèle-français';
  const decomposed = composed.normalize('NFD');
  assert.notEqual(composed, decomposed);
  const token = attest({ model: composed });
  assert.equal((await verify(token, { payload: { ...PAYLOAD, model: composed } })).status, 'valid');
  assert.equal((await verify(token, { payload: { ...PAYLOAD, model: decomposed } })).reason, INVALID.BAD_SIGNATURE);
  const cjkKey = attest({ issueKey: '支付-48' });
  assert.equal((await verify(cjkKey, { payload: { ...PAYLOAD, issueKey: '支付-48' } })).status, 'valid');
  assert.equal((await verify(cjkKey, { payload: { ...PAYLOAD, issueKey: '支付-49' } })).reason, INVALID.BAD_SIGNATURE);
  // Buffer.from(text, 'utf8') turns a lone surrogate into U+FFFD, so the two
  // names sign to the same bytes. Nothing is gained: both are the same name on
  // every screen, and the gateway refuses a lone surrogate in its own
  // configuration (tools/lessonlock-gateway/src/config.js).
  const lone = attest({ model: 'x\ud800y' });
  assert.equal((await verify(lone, { payload: { ...PAYLOAD, model: 'x�y' } })).status, 'valid');
});

test('empty route and model are signed as empty strings however they are absent: missing, "", { value: "" }, or of another kind', async () => {
  const token = attest({ route: '', model: '' });
  for (const absent of [{}, { route: '', model: '' }, { route: { value: '' }, model: { value: '' } }, { route: 7, model: ['x'] }, { route: null, model: { value: 9 } }]) {
    assert.equal((await verify(token, { payload: { issueKey: PAYLOAD.issueKey, ...absent } })).status, 'valid', JSON.stringify(absent));
  }
  // But not as a space, nor as the word "undeclared".
  for (const present of [{ route: ' ' }, { model: ' ' }, { route: 'undeclared' }]) {
    assert.equal((await verify(token, { payload: { issueKey: PAYLOAD.issueKey, ...present } })).reason, INVALID.BAD_SIGNATURE, JSON.stringify(present));
  }
});

test('a key, route or model with the field separator in it is not an attestation\'s input: bad_format before the store is asked, so one signature cannot read as a second split of the fields', async () => {
  // Signed as a gateway that did not refuse the key would sign it: the same
  // bytes as key PAY-48, route org-internal, model "host-local|qwen".
  const asSigned = { issueKey: 'PAY-48|org-internal', route: 'host-local', model: 'qwen' };
  const shifted = { issueKey: 'PAY-48', route: 'org-internal', model: 'host-local|qwen' };
  assert.equal(signedMessage({ gatewayId: A.gatewayId, ts: TS, nonce: NONCE, tool: TOOL, ...asSigned }), signedMessage({ gatewayId: A.gatewayId, ts: TS, nonce: NONCE, tool: TOOL, ...shifted }), 'the two readings are one text');
  const token = attest(asSigned);
  const store = memoryStore();
  for (const payload of [shifted, asSigned, { ...PAYLOAD, route: 'host-local|' }, { ...PAYLOAD, model: '|' }, { ...PAYLOAD, issueKey: { value: '|PAY-48' } }]) {
    assert.deepEqual(await verify(token, { payload, store }), { status: 'invalid', reason: INVALID.BAD_FORMAT }, JSON.stringify(payload));
    assert.equal(signedInputsOf(payload), null);
    assert.equal(rowFor('mcp', gatewayKindOf(await verify(token, { payload, store }))), 'external');
  }
  assert.equal(store.calls.findGateway, 0, 'refused before the store is asked');
  assert.equal(checkAttestation({ parsed: parseAttestation(token), gateway: registered(A), tool: TOOL, payload: shifted, now: NOW }).reason, INVALID.BAD_FORMAT, 'checkAttestation alone fails closed too');
  assert.deepEqual(signedInputsOf(PAYLOAD), PAYLOAD);
  assert.deepEqual(signedInputsOf({}), { issueKey: '', route: '', model: '' });
  // Cross-end: the gateway tool's own signing code over such a key gives a
  // token the Jira side refuses in both readings; the texts stay identical.
  assert.equal(gatewaySignedText({ gatewayId: A.gatewayId, ts: Number(TS), nonce: NONCE, tool: TOOL, ...asSigned }), signedMessage({ gatewayId: A.gatewayId, ts: TS, nonce: NONCE, tool: TOOL, ...asSigned }));
  const byTool = gatewayAttestation({ privateKey: A.privateKey, gatewayId: A.gatewayId, tool: TOOL, ...asSigned }, { now: NOW });
  assert.equal((await verify(byTool, { payload: asSigned })).reason, INVALID.BAD_FORMAT);
  assert.equal((await verify(byTool, { payload: shifted })).reason, INVALID.BAD_FORMAT);
  // The gateway's proxy does not sign such a call at all: it goes on as it
  // came, without attestation, route or model, and is decided as an external
  // client's with the attestation missing.
  const proxy = createProxy({ gatewayId: A.gatewayId, privateKey: A.privateKey, route: 'host-local', model: 'qwen' }, { now: NOW });
  const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TOOL, arguments: { issueKey: 'PAY-48|org-internal', route: 'org-internal' } } });
  const out = JSON.parse(proxy.fromClient(call)).params.arguments;
  assert.deepEqual(out, { issueKey: 'PAY-48|org-internal' });
  assert.deepEqual(await verifyWith({ payload: out, tool: TOOL, now: NOW, ...memoryStore() }), { status: 'missing' });
});

test('the window is 300 seconds to the millisecond, in both directions: 300.000 s passes, 300.001 s and 300.999 s are expired', async () => {
  const token = attest();
  for (const [offset, status] of [[0, 'valid'], [300_000, 'valid'], [-300_000, 'valid'], [300_001, 'invalid'], [-300_001, 'invalid'], [300_999, 'invalid'], [-300_999, 'invalid'], [301_000, 'invalid']]) {
    const verdict = await verify(token, { now: NOW + offset, store: memoryStore() });
    assert.equal(verdict.status, status, `${offset} ms`);
    if (status === 'invalid') assert.equal(verdict.reason, INVALID.EXPIRED, `${offset} ms`);
  }
  assert.equal(MAX_SKEW_SECONDS, 300);
  // A gateway stamps whole seconds (floor), so its clock read up to 999 ms
  // more than the stamp when it signed. The window is measured from the
  // stamp: a request signed at 0.999 s past the second and checked by a clock
  // 300 s ahead of the gateway's is 300.999 s past its stamp, and expired.
  // So the five minutes hold from the stamp, and a gateway's own clock gets
  // between 299.001 s and 300 s of them.
  const stamped = Math.floor((NOW + 999) / 1000);
  assert.equal(stamped * 1000, NOW);
  assert.equal((await verify(attest({ ts: String(stamped) }), { now: stamped * 1000 + 300_000 })).status, 'valid');
  assert.equal((await verify(attest({ ts: String(stamped) }), { now: NOW + 999 + 300_000 })).reason, INVALID.EXPIRED);
});

test('a time that is not plain decimal seconds is not an attestation at all, and a 12-digit one far in the future is expired, never valid', async () => {
  const store = memoryStore();
  const notATime = ['', ' 1762600000', '1762600000 ', '+1762600000', '-1762600000', '1762600000.0', '1.7626e9', '0x6911a0c0', '01762600000', 'now', '١٧٦٢٦٠٠٠٠٠', '1762600000000', String(NOW), '1'.repeat(13), 'NaN', 'Infinity'];
  for (const ts of notATime) {
    const token = withSig(['v2', A.gatewayId, ts, NONCE, 'x'].join('.'), attest().split('.')[4]);
    assert.deepEqual(parseAttestation(token), { status: 'invalid', reason: INVALID.BAD_FORMAT }, JSON.stringify(ts));
    assert.equal((await verify(token, { store })).reason, INVALID.BAD_FORMAT, JSON.stringify(ts));
  }
  assert.equal(store.calls.findGateway, 0, 'a bad time is refused before the store is asked');
  for (const ts of ['0', '1', '999999999999']) {
    const verdict = await verify(attest({ ts }), { store });
    assert.equal(verdict.reason, INVALID.EXPIRED, ts);
  }
});

test('a nonce is per gateway: two registered gateways may use the same nonce value, each once, as the primary key of the table says', async () => {
  const store = memoryStore();
  const byA = attest({ nonce: NONCE });
  const byB = attest({ privateKey: B.privateKey, gatewayId: B.gatewayId, nonce: NONCE });
  assert.equal((await verify(byA, { store })).status, 'valid');
  assert.equal((await verify(byB, { store })).status, 'valid');
  assert.deepEqual(await verify(byA, { store }), { status: 'invalid', reason: INVALID.REPLAYED, gatewayId: A.gatewayId });
  assert.deepEqual(await verify(byB, { store }), { status: 'invalid', reason: INVALID.REPLAYED, gatewayId: B.gatewayId });
  const schema = readFileSync(new URL('../../src/store/schema.js', import.meta.url), 'utf8');
  const table = schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS ai_gateway_nonces'), schema.indexOf(')`', schema.indexOf('CREATE TABLE IF NOT EXISTS ai_gateway_nonces')));
  assert.match(table, /PRIMARY KEY \(gateway_id, nonce\)/);
  assert.match(table, /nonce CHAR\(22\) NOT NULL/);
});

test('a replay inside the window is refused by the nonce, and a replay after the nonce was swept is refused by the time: the sweep comes later than any signature can live', async () => {
  const store = memoryStore();
  const token = attest();
  assert.equal((await verify(token, { store })).status, 'valid');
  assert.equal((await verify(token, { store, now: NOW + 299_000 })).reason, INVALID.REPLAYED);
  // The sweep (store/gateways.js) removes nonces older than NONCE_TTL_MINUTES;
  // a signature stamped up to 300 s ahead and accepted 300 s after that lives
  // at most 600 s after it was first seen.
  assert.ok(NONCE_TTL_MINUTES * 60 >= 2 * MAX_SKEW_SECONDS, 'the TTL covers the whole window, in both directions');
  const swept = memoryStore();
  assert.equal((await verify(token, { store: swept, now: NOW + (NONCE_TTL_MINUTES * 60 + 1) * 1000 })).reason, INVALID.EXPIRED);
  assert.equal(swept.nonces.size, 0);
});

test('a nonce of the wrong length or alphabet is bad_format before the store is asked, and the store is never asked to record a nonce for an invalid signature', async () => {
  const store = memoryStore();
  const sig = attest().split('.')[4];
  for (const nonce of [NONCE.slice(1), `${NONCE}A`, `${NONCE.slice(0, 21)}+`, `${NONCE.slice(0, 21)}/`, `${NONCE.slice(0, 21)}=`, `${NONCE.slice(0, 21)} `, `${NONCE.slice(0, 21)}|`, '', NONCE.toUpperCase().slice(0, 21) + '*']) {
    const token = ['v2', A.gatewayId, TS, nonce, sig].join('.');
    assert.equal((await verify(token, { store })).reason, INVALID.BAD_FORMAT, JSON.stringify(nonce));
  }
  assert.equal(store.calls.findGateway, 0);
  // Every invalid reason that reaches the store: the nonce is never recorded.
  await verify(attest({ privateKey: STRANGER.privateKey }), { store });
  await verify(attest({ gatewayId: 'nobody', privateKey: STRANGER.privateKey }), { store });
  await verify(attest(), { store, now: NOW + 301_000 });
  await verify(attest(), { store: { ...store, findGateway: async () => registered(A, { revokedAt: '2026-11-08T12:00:00.000Z' }) } });
  assert.equal(store.calls.recordNonce, 0);
  assert.equal(store.nonces.size, 0);
});

test('a declared route of host-local or org-internal without a valid signature stays an external client for every invalid reason and when the attestation is missing', async () => {
  const verdicts = [
    { status: 'missing' },
    ...Object.values(INVALID).map((reason) => ({ status: 'invalid', reason, gatewayId: A.gatewayId })),
    { status: 'valid', gatewayId: A.gatewayId, name: A.name, kind: 'external' },
    { status: 'valid', gatewayId: A.gatewayId, name: A.name },
    { status: 'valid', gatewayId: A.gatewayId, name: A.name, kind: 'rovo' },
    { status: 'VALID', gatewayId: A.gatewayId, name: A.name, kind: 'local' },
    undefined,
  ];
  for (const verdict of verdicts) {
    assert.equal(gatewayKindOf(verdict), null, JSON.stringify(verdict));
    for (const route of ['host-local', 'org-internal']) {
      assert.equal(declarationOf({ route }).route, route, 'the declaration is kept as a label');
      assert.equal(rowFor('mcp', gatewayKindOf(verdict)), 'external', JSON.stringify(verdict));
      assert.equal(decideAtSealed(verdict).decision, 'DENIED', JSON.stringify(verdict));
    }
  }
  // And with a valid signature, the row is the gateway's kind, for both kinds.
  const valid = await verify(attest());
  assert.equal(rowFor('mcp', gatewayKindOf(valid)), 'local');
  assert.equal(decideAtSealed(valid).row, 'local');
  const internal = await verify(attest({ privateKey: B.privateKey, gatewayId: B.gatewayId }));
  assert.equal(rowFor('mcp', gatewayKindOf(internal)), 'internal');
  // The Rovo agent is never a gateway's client, whatever is passed.
  assert.equal(rowFor('rovo', 'local'), 'rovo');
});

test('a store that answers nonsense fails closed: a row without a key, a row of another gateway, a string, a nonce record that returns nothing, a store that throws synchronously', async () => {
  const token = attest();
  const cases = [
    [{ findGateway: async () => ({ gatewayId: A.gatewayId, name: A.name, kind: 'local', revokedAt: null }), recordNonce: async () => true }, INVALID.BAD_SIGNATURE],
    [{ findGateway: async () => registered(A, { publicKey: B.publicKey }), recordNonce: async () => true }, INVALID.BAD_SIGNATURE],
    [{ findGateway: async () => registered(B), recordNonce: async () => true }, INVALID.BAD_SIGNATURE],
    [{ findGateway: async () => 'gw-a', recordNonce: async () => true }, INVALID.BAD_SIGNATURE],
    [{ findGateway: async () => registered(A, { publicKey: 42 }), recordNonce: async () => true }, INVALID.BAD_SIGNATURE],
    [{ findGateway: async () => registered(A), recordNonce: async () => undefined }, INVALID.REPLAYED],
    [{ findGateway: async () => registered(A), recordNonce: async () => 0 }, INVALID.REPLAYED],
    [{ findGateway: async () => registered(A), recordNonce: async () => 'ok' }, undefined],
    [{ findGateway: () => { throw new Error('sync'); }, recordNonce: async () => true }, INVALID.UNAVAILABLE],
    [{ findGateway: async () => registered(A), recordNonce: () => { throw new Error('sync'); } }, INVALID.UNAVAILABLE],
    [{ findGateway: async () => Promise.reject(new Error('rejected')), recordNonce: async () => true }, INVALID.UNAVAILABLE],
    [{ findGateway: undefined, recordNonce: async () => true }, INVALID.UNAVAILABLE],
  ];
  for (const [store, reason] of cases) {
    const verdict = await verify(token, { store });
    if (reason === undefined) assert.equal(verdict.status, 'valid', 'a truthy record counts as recorded');
    else assert.equal(verdict.reason, reason, String(reason));
    if (reason !== undefined) assert.equal(rowFor('mcp', gatewayKindOf(verdict)), 'external');
  }
  // Nothing in verifyWith throws, whatever the payload is.
  for (const payload of [undefined, null, 42, 'v2', [], { attestation: { value: { value: token } } }, { attestation: () => token }]) {
    const verdict = await verifyWith({ payload, tool: TOOL, now: NOW, ...memoryStore() });
    assert.notEqual(verdict.status, 'valid', JSON.stringify(payload));
  }
});

test('a signature in non-canonical base64url (the same 64 bytes, other trailing bits) is refused, as is the malleable twin with S + L', async () => {
  const token = attest();
  const sig = token.split('.')[4];
  const bytes = Buffer.from(sig, 'base64url');
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  // 86 characters carry 516 bits for 512: the last 4 bits of the last
  // character are padding, so flipping its lowest bit leaves the bytes alone.
  const last = ALPHABET.indexOf(sig.at(-1));
  const twin = sig.slice(0, -1) + ALPHABET[last ^ 1];
  assert.notEqual(twin, sig);
  assert.ok(Buffer.from(twin, 'base64url').equals(bytes), 'the same bytes');
  assert.equal(verifySignature(A.publicKey, signedMessage({ gatewayId: A.gatewayId, ts: TS, nonce: NONCE, tool: TOOL, ...PAYLOAD }), twin), false);
  assert.equal((await verify(withSig(token, twin))).reason, INVALID.BAD_SIGNATURE);
  // S + L: the group order added to the scalar half of the signature. A
  // verifier that does not check S < L would accept it as a second valid
  // signature with the same nonce.
  const L = (1n << 252n) + 27742317777372353535851937790883648493n;
  const S = BigInt(`0x${Buffer.from(bytes.subarray(32)).reverse().toString('hex')}`);
  const sPlusL = Buffer.from((S + L).toString(16).padStart(64, '0'), 'hex').reverse();
  const malleable = Buffer.concat([bytes.subarray(0, 32), sPlusL]).toString('base64url');
  assert.equal(malleable.length, 86);
  assert.equal((await verify(withSig(token, malleable))).reason, INVALID.BAD_SIGNATURE);
  // A signature of the right length over the wrong message: 64 zero bytes.
  assert.equal((await verify(withSig(token, Buffer.alloc(64).toString('base64url')))).reason, INVALID.BAD_SIGNATURE);
});

test('an attestation given as a number, boolean, object, array or nested wrapper is invalid, not missing, and still an external client', async () => {
  const token = attest();
  for (const value of [0, 1, true, false, {}, { value: 42 }, { value: { value: token } }, [token], ['v2'], Symbol.for('v2')]) {
    const parsed = parseAttestation(value);
    assert.deepEqual(parsed, { status: 'invalid', reason: INVALID.BAD_FORMAT }, String(value));
    assert.equal(rowFor('mcp', gatewayKindOf(parsed)), 'external');
  }
  // Only the five dot-separated parts, in one string, count as present.
  assert.equal(parseAttestation({ value: token }).status, 'parsed');
  assert.equal(parseAttestation(`${token}.`).reason, INVALID.BAD_FORMAT);
  assert.equal(parseAttestation(` ${token}`).reason, INVALID.BAD_FORMAT, 'nothing is trimmed');
  assert.equal(parseAttestation(token.toUpperCase()).reason, INVALID.BAD_FORMAT, 'V2 is not v2');
});

test('the audit detail and its words never carry the signature, the nonce or raw reason codes, and every reason has words', async () => {
  const token = attest();
  const [, , , nonce, sig] = token.split('.');
  const verdicts = [
    await verify(token),
    await verify(token, { store: memoryStore([registered(A, { revokedAt: '2026-11-08T12:00:00.000Z' })]) }),
    await verify(attest({ privateKey: STRANGER.privateKey })),
    await verify(token, { now: NOW + 301_000 }),
    await verify(attest({ gatewayId: 'nobody', privateKey: STRANGER.privateKey })),
    await verify('v2.nope'),
    await verify(token, { store: { findGateway: async () => { throw new Error('down'); }, recordNonce: async () => true } }),
    { status: 'missing' },
  ];
  const replayStore = memoryStore();
  await verify(token, { store: replayStore });
  verdicts.push(await verify(token, { store: replayStore }));
  const reasons = new Set();
  for (const verdict of verdicts) {
    const detail = attestationDetail(verdict);
    const line = describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-48', client: 'mcp', route: 'host-local', level: 'SEALED', decision: 'DENIED', bytes: 10, ...detail } }).detail;
    for (const text of [JSON.stringify(detail), line, JSON.stringify(verdict)]) {
      assert.ok(!text.includes(sig), `the signature in ${text}`);
      assert.ok(!text.includes(nonce), `the nonce in ${text}`);
      assert.ok(!text.includes(A.publicKey), `the public key in ${text}`);
    }
    if (verdict.status === 'invalid') {
      reasons.add(verdict.reason);
      assert.match(line, /attestation invalid \([a-z0-9 ]+\): decided as an external client/, line);
      assert.ok(!line.includes(verdict.reason) || !verdict.reason.includes('_'), `raw code in ${line}`);
      assert.match(line, /^External AI client \(MCP\); /);
    }
  }
  assert.deepEqual([...reasons].sort(), Object.values(INVALID).sort(), 'every reason was exercised');
});

test('both ends compute one canonical text and one attestation: the gateway tool\'s signature verifies here for unicode, empty, wrapped and suffixed inputs, with a fresh nonce each call', async () => {
  const fields = [
    { tool: 'propose-lessons', issueKey: 'PAY-48', route: 'host-local', model: 'qwen2.5:7b-instruct' },
    { tool: 'get-lessonlock-status', issueKey: '', route: 'org-internal', model: '' },
    { tool: 'read-incident-postmortem', issueKey: '支付-7', route: 'host-local', model: 'modèle — 7b' },
    { tool: 'propose-lessons', issueKey: 'OPS-12', route: '', model: 'with "quotes" and \\ backslash' },
  ];
  for (const field of fields) {
    const text = signedMessage({ gatewayId: A.gatewayId, ts: TS, nonce: NONCE, ...field });
    assert.equal(gatewaySignedText({ gatewayId: A.gatewayId, ts: Number(TS), nonce: NONCE, ...field }), text, field.tool);
    const token = gatewayAttestation({ privateKey: A.privateKey, gatewayId: A.gatewayId, ...field }, { now: NOW });
    const payload = { issueKey: field.issueKey, route: field.route, model: field.model };
    assert.equal((await verify(token, { payload, tool: field.tool })).status, 'valid', field.tool);
    // The same request with the tool name the environment suffixes is signed
    // for the bare key; the Jira side knows only the bare key.
    assert.equal((await verify(token, { payload, tool: `${field.tool}_development` })).reason, INVALID.BAD_SIGNATURE);
  }
  // Through the proxy: the model's wrapped, padded key is trimmed and the
  // trimmed one is both sent and signed; the model's route and model are gone.
  const proxy = createProxy({ gatewayId: A.gatewayId, privateKey: A.privateKey, route: 'org-internal', model: '' }, { now: NOW });
  const call = (id) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'propose-lessons_development', arguments: { issueKey: { value: '\n PAY-48 \t' }, route: 'host-local', model: 'gpt', attestation: attest() } } });
  const first = JSON.parse(proxy.fromClient(call(1))).params.arguments;
  const second = JSON.parse(proxy.fromClient(call(2))).params.arguments;
  assert.deepEqual(Object.keys(first).sort(), ['attestation', 'issueKey', 'route']);
  assert.equal(first.issueKey, 'PAY-48');
  assert.equal(first.route, 'org-internal');
  const store = memoryStore([registered(A, { kind: 'internal' })]);
  assert.equal((await verifyWith({ payload: first, tool: 'propose-lessons', now: NOW, ...store })).kind, 'internal');
  assert.equal((await verifyWith({ payload: second, tool: 'propose-lessons', now: NOW, ...store })).status, 'valid', 'a second call has its own nonce');
  assert.notEqual(first.attestation.split('.')[3], second.attestation.split('.')[3]);
  // What the model wrote as the key is not what was signed when it differs
  // from the trimmed one: a request rewritten after the gateway fails.
  assert.equal((await verifyWith({ payload: { ...first, issueKey: ' PAY-48' }, tool: 'propose-lessons', now: NOW, ...store })).reason, INVALID.BAD_SIGNATURE);
});

test('a request whose tool the app did not name, or named with the environment suffix, never verifies, even with a real gateway signature over every tool', async () => {
  for (const tool of ['propose-lessons', 'read-incident-postmortem', 'get-lessonlock-status']) {
    const token = attest({ tool });
    assert.equal((await verify(token, { tool })).status, 'valid');
    for (const asked of [undefined, null, '', `${tool}_development`, `${tool}_production`, tool.toUpperCase()]) {
      // verifyWith directly: the helper above would fill in a tool for undefined.
      const verdict = await verifyWith({ payload: { ...PAYLOAD, attestation: token }, tool: asked, now: NOW, ...memoryStore() });
      assert.equal(verdict.reason, INVALID.BAD_SIGNATURE, `${tool} asked as ${String(asked)}`);
    }
  }
  // checkAttestation alone: a parsed token against a row of another gateway
  // fails on the ID inside the signed text, not only on the key.
  const parsed = parseAttestation(attest());
  assert.equal(checkAttestation({ parsed, gateway: registered(B, { publicKey: A.publicKey }), tool: TOOL, payload: PAYLOAD, now: NOW }).status, 'valid', 'the row is read by its key: the store is trusted for the ID it was asked');
  assert.equal(checkAttestation({ parsed: { ...parsed, gatewayId: B.gatewayId }, gateway: registered(B, { publicKey: A.publicKey }), tool: TOOL, payload: PAYLOAD, now: NOW }).reason, INVALID.BAD_SIGNATURE);
});
