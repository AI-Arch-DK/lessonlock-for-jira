import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseConfig, ROUTES } from '../../../tools/lessonlock-gateway/src/config.js';
import { decideAccess, DEFAULT_LEVELS, changeLevels } from '../../src/core/access.js';
import { describeAudit } from '../../src/core/audit.js';
import {
  attestationDetail,
  checkAttestation,
  GATEWAY_KEY_FILE,
  gatewayConfig,
  gatewayKindOf,
  MAX_SKEW_SECONDS,
  newGatewayId,
  parseAttestation,
  parseGatewayName,
  parsePublicKey,
  signedMessage,
  verifySignature,
  verifyWith,
} from '../../src/core/gateway.js';

// The reference vectors agreed with the gateway (tools/lessonlock-gateway,
// 2026-11-08, format v2): the Ed25519 private key from the seed bytes
// 0x00..0x1f, nonce = bytes 0x10..0x1f. Lessonlock never signs; the tests sign
// as the gateway does.
const SEED = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
const PRIVATE_KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), SEED]), format: 'der', type: 'pkcs8' });
const PUBLIC_KEY = 'A6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg';
const NONCE = 'EBESExQVFhcYGRobHB0eHw';
const TS = 1762600000;
const NOW = TS * 1000;
const VECTORS = [
  {
    tool: 'propose-lessons',
    payload: { issueKey: 'PAY-4', route: 'host-local', model: 'qwen2.5:7b-instruct' },
    message: 'v2|gw-test-1|1762600000|EBESExQVFhcYGRobHB0eHw|propose-lessons|PAY-4|host-local|qwen2.5:7b-instruct',
    attestation: 'v2.gw-test-1.1762600000.EBESExQVFhcYGRobHB0eHw.TTDgROTrXjn4mwanYBPST066fLFmu5xDsu6GdV1YalsWOKx7ejdkmmocPZV8VircYOEXWjhpabSrd0qq64MZCg',
  },
  {
    tool: 'get-lessonlock-status',
    payload: { route: 'org-internal' },
    message: 'v2|gw-test-1|1762600000|EBESExQVFhcYGRobHB0eHw|get-lessonlock-status||org-internal|',
    attestation: 'v2.gw-test-1.1762600000.EBESExQVFhcYGRobHB0eHw.HAJZh6qBsekC4y2-O0qG2wvmCVmlJop51YLs5fEFNAvThWfYFK6xl3b5nQXejM5tRE_8TU_BkuEOdx46Z8jWAg',
  },
];
const GATEWAY = Object.freeze({ gatewayId: 'gw-test-1', name: 'Laptops of the payments team', kind: 'local', publicKey: PUBLIC_KEY, revokedAt: null });

// What a gateway sends, signed with a private key.
const signAttestation = ({ privateKey = PRIVATE_KEY, gatewayId, ts, nonce, tool, issueKey = '', route = '', model = '' }) => {
  const message = signedMessage({ gatewayId, ts: String(ts), nonce, tool, issueKey, route, model });
  return ['v2', gatewayId, String(ts), nonce, sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url')].join('.');
};

// The store's two steps in memory, with the primary key of the nonce table.
const memoryStore = (gateways = [GATEWAY]) => {
  const nonces = new Set();
  return {
    nonces,
    findGateway: async (gatewayId) => gateways.find((gateway) => gateway.gatewayId === gatewayId) ?? null,
    recordNonce: async (gatewayId, nonce) => {
      const key = `${gatewayId}|${nonce}`;
      if (nonces.has(key)) return false;
      nonces.add(key);
      return true;
    },
  };
};
const verify = (payload, tool, { store = memoryStore(), now = NOW } = {}) => verifyWith({ payload, tool, now, ...store });
const signed = (overrides = {}) => {
  const fields = { gatewayId: 'gw-test-1', ts: TS, nonce: NONCE, tool: 'propose-lessons', issueKey: 'PAY-4', route: 'host-local', model: 'qwen2.5:7b-instruct', ...overrides };
  return signAttestation(fields);
};

test('Q: the reference vectors of the gateway sign and verify the same', async () => {
  assert.equal(createPublicKey(PRIVATE_KEY).export({ format: 'jwk' }).x, PUBLIC_KEY);
  for (const vector of VECTORS) {
    const fields = { gatewayId: 'gw-test-1', ts: String(TS), nonce: NONCE, tool: vector.tool, issueKey: vector.payload.issueKey ?? '', route: vector.payload.route ?? '', model: vector.payload.model ?? '' };
    assert.equal(signedMessage(fields), vector.message);
    assert.equal(signAttestation(fields), vector.attestation, 'Ed25519 signatures are deterministic');
    assert.equal(verifySignature(PUBLIC_KEY, vector.message, vector.attestation.split('.')[4]), true);
    const verdict = await verify({ ...vector.payload, attestation: vector.attestation }, vector.tool);
    assert.deepEqual(verdict, { status: 'valid', gatewayId: 'gw-test-1', name: GATEWAY.name, kind: 'local' });
  }
  // Inputs wrapped as { value } (some MCP clients) are signed unwrapped.
  const wrapped = { issueKey: { value: 'PAY-4' }, route: { value: 'host-local' }, model: { value: 'qwen2.5:7b-instruct' }, attestation: { value: VECTORS[0].attestation } };
  assert.equal((await verify(wrapped, 'propose-lessons')).status, 'valid');
});

test('Q: the attestation format; missing is not invalid', () => {
  for (const missing of [undefined, null, '', { value: '' }]) assert.deepEqual(parseAttestation(missing), { status: 'missing' }, JSON.stringify(missing));
  assert.equal(parseAttestation(VECTORS[0].attestation).status, 'parsed');
  const [, , , , sig] = VECTORS[0].attestation.split('.');
  const bad = [
    // v1 (HMAC, never shipped) is not accepted, nor any other version.
    `v1.gw-test-1.${TS}.${NONCE}.${sig}`,
    'v1.gw-test-1.1762600000.EBESExQVFhcYGRobHB0eHw.GQqYSrYVdXGAScnE7W29hPKasYYOZ_qxhLr_2b1_Smc',
    `v3.gw-test-1.${TS}.${NONCE}.${sig}`,
    `v1.gw-test-1.${TS}.${NONCE}`,
    `v1.gw-test-1.${TS}.${NONCE}.${sig}.extra`,
    `v1.gw test.${TS}.${NONCE}.${sig}`,
    `v1..${TS}.${NONCE}.${sig}`,
    `v1.${'g'.repeat(65)}.${TS}.${NONCE}.${sig}`,
    `v1.gw-test-1.0${TS}.${NONCE}.${sig}`,
    `v1.gw-test-1.-5.${NONCE}.${sig}`,
    `v1.gw-test-1.1.5e9.${NONCE}.${sig}`,
    `v1.gw-test-1.${TS}.${NONCE}A.${sig}`,
    `v1.gw-test-1.${TS}.${NONCE.slice(1)}.${sig}`,
    `v1.gw-test-1.${TS}.${NONCE}.${sig.slice(1)}`,
    `v1.gw-test-1.${TS}.${NONCE}.${sig.slice(0, -1)}+`,
    `${VECTORS[0].attestation}${'x'.repeat(256)}`,
    42,
    ['v1'],
  ];
  for (const value of bad) assert.deepEqual(parseAttestation(value), { status: 'invalid', reason: 'bad_format' }, String(value));
});

test('Q: every reason an attestation does not count', async () => {
  const payload = VECTORS[0].payload;
  const reasons = async (attestation, options = {}, overridePayload = payload, tool = 'propose-lessons') =>
    (await verify({ ...overridePayload, attestation }, tool, options)).reason;
  assert.equal(await reasons('v1.nope'), 'bad_format');
  assert.equal(await reasons(signed({ gatewayId: 'gw-other' })), 'unknown_gateway');
  assert.equal(await reasons(signed(), { store: memoryStore([{ ...GATEWAY, revokedAt: '2026-11-08T12:00:00.000Z' }]) }), 'revoked');
  // The window: 300 seconds either way, not one more.
  assert.equal(await reasons(signed(), { now: NOW + MAX_SKEW_SECONDS * 1000 }), undefined, 'at the edge: valid');
  assert.equal(await reasons(signed(), { now: NOW - MAX_SKEW_SECONDS * 1000 }), undefined, 'at the edge, from the future: valid');
  assert.equal(await reasons(signed(), { now: NOW + (MAX_SKEW_SECONDS + 1) * 1000 }), 'expired');
  assert.equal(await reasons(signed(), { now: NOW - (MAX_SKEW_SECONDS + 1) * 1000 }), 'expired');
  // The signature covers the tool, the work item, the route, the model and the key.
  assert.equal(await reasons(signed(), {}, payload, 'read-incident-postmortem'), 'bad_signature');
  for (const changed of [{ issueKey: 'PAY-5' }, { issueKey: 'pay-4' }, { issueKey: ' PAY-4' }, { route: 'vendor-api' }, { model: 'qwen2.5:72b' }, { model: undefined }]) {
    assert.equal(await reasons(signed(), {}, { ...payload, ...changed }), 'bad_signature', JSON.stringify(changed));
  }
  assert.equal(await reasons(signed({ privateKey: generateKeyPairSync('ed25519').privateKey })), 'bad_signature', 'another private key');
  const flipped = (() => {
    const parts = VECTORS[0].attestation.split('.');
    const bytes = Buffer.from(parts[4], 'base64url');
    bytes[10] ^= 1;
    return [...parts.slice(0, 4), bytes.toString('base64url')].join('.');
  })();
  assert.equal(await reasons(flipped), 'bad_signature', 'one bit of the signature');
  assert.equal(await reasons(signed(), { store: memoryStore([{ ...GATEWAY, publicKey: 'not a key' }]) }), 'bad_signature', 'a broken stored key never verifies');
  // A store that cannot be read: unavailable, never valid.
  const broken = { findGateway: async () => { throw new Error('no such table'); }, recordNonce: async () => true };
  assert.equal(await reasons(signed(), { store: broken }), 'unavailable');
  const brokenNonce = { ...memoryStore(), recordNonce: async () => { throw new Error('timeout'); } };
  assert.equal(await reasons(signed(), { store: brokenNonce }), 'unavailable');
});

test('Q: a signature counts once; a nonce is recorded only after a valid signature', async () => {
  const store = memoryStore();
  const payload = { ...VECTORS[0].payload, attestation: VECTORS[0].attestation };
  assert.equal((await verify(payload, 'propose-lessons', { store })).status, 'valid');
  assert.deepEqual(await verify(payload, 'propose-lessons', { store }), { status: 'invalid', reason: 'replayed', gatewayId: 'gw-test-1' });
  // Unsigned or badly signed requests leave no nonce behind.
  const fresh = memoryStore();
  await verify({ ...VECTORS[0].payload, route: 'vendor-api', attestation: VECTORS[0].attestation }, 'propose-lessons', { store: fresh });
  await verify({ ...VECTORS[0].payload, attestation: signed({ gatewayId: 'gw-other' }) }, 'propose-lessons', { store: fresh });
  await verify({ ...VECTORS[0].payload, attestation: VECTORS[0].attestation }, 'propose-lessons', { store: fresh, now: NOW + 3600_000 });
  assert.equal(fresh.nonces.size, 0);
  // Another nonce is another request.
  const other = signed({ nonce: 'AAAAAAAAAAAAAAAAAAAAAA' });
  assert.equal((await verify({ ...VECTORS[0].payload, attestation: other }, 'propose-lessons', { store })).status, 'valid');
});

test('Q: the client is the kind of the gateway that signed validly; a declared route alone is external', async () => {
  const levels = changeLevels(DEFAULT_LEVELS, { row: 'local', level: 'SEALED', variant: 'ALL' }).levels;
  const decide = (verdict) => decideAccess({ levels, caller: 'mcp', gatewayKind: gatewayKindOf(verdict), projects: [{ projectId: '10', level: 'SEALED' }] });
  const valid = await verify({ ...VECTORS[0].payload, attestation: VECTORS[0].attestation }, 'propose-lessons');
  assert.deepEqual([decide(valid).row, decide(valid).drafting, decide(valid).widened], ['local', true, 'local']);
  // Declared host-local without a valid signature: the external row, nothing at SEALED.
  for (const verdict of [{ status: 'missing' }, { status: 'invalid', reason: 'bad_signature' }, { status: 'invalid', reason: 'replayed' }, null]) {
    assert.deepEqual([decide(verdict).row, decide(verdict).decision], ['external', 'DENIED'], JSON.stringify(verdict));
  }
  // A gateway registered inside the organisation decides as internal, whatever route it signs.
  const internal = memoryStore([{ ...GATEWAY, kind: 'internal' }]);
  const asInternal = await verify({ ...VECTORS[0].payload, attestation: VECTORS[0].attestation }, 'propose-lessons', { store: internal });
  assert.equal(gatewayKindOf(asInternal), 'internal');
  assert.equal(gatewayKindOf({ status: 'valid', kind: 'robot' }), null);
});

test('Q: audit lines; the signature and the nonce never reach them', async () => {
  const valid = await verify({ ...VECTORS[0].payload, attestation: VECTORS[0].attestation }, 'propose-lessons');
  const detail = attestationDetail(valid);
  assert.deepEqual(detail, { attestation: 'valid', gatewayId: 'gw-test-1', gateway: GATEWAY.name, gatewayKind: 'local' });
  const line = (extra) => describeAudit({ action: 'AI_ACCESS', actor: null, detail: { key: 'PAY-4', client: 'mcp', route: 'host-local', model: 'qwen2.5:7b-instruct', level: 'SEALED', decision: 'SENT', purpose: 'postmortem', bytes: 1112, ...extra } }).detail;
  const signedLine = line({ ...detail, row: 'local', widened: 'local' });
  assert.match(signedLine, /^AI client through MCP; .*signed by gateway "Laptops of the payments team" \(on the user's machine\)/);
  // External only without a valid signature.
  assert.match(line(attestationDetail({ status: 'missing' })), /^External AI client \(MCP\); /);
  assert.match(line(attestationDetail({ status: 'invalid', reason: 'bad_signature' })), /^External AI client \(MCP\); /);
  assert.match(line({}), /^External AI client \(MCP\); /, 'entries from before decision Q');
  assert.match(signedLine, /more than an external client: the admin's AI access for a gateway on the user's machine/);
  assert.match(line(attestationDetail({ status: 'missing' })), /attestation missing: decided as an external client/);
  assert.match(line(attestationDetail({ status: 'invalid', reason: 'replayed', gatewayId: 'gw-test-1' })), /attestation invalid \(used before\): decided as an external client/);
  assert.match(line(attestationDetail({ status: 'invalid', reason: 'unavailable' })), /attestation invalid \(could not be checked\)/);
  // Entries from before decision Q keep their words.
  assert.match(line({ row: 'local', widened: 'local' }), /the admin's AI access for a declared model on the user's machine/);
  const setting = (extra) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'aiGateway', gatewayId: 'abc', name: 'Build server', kind: 'internal', ...extra } }).detail;
  assert.equal(setting({ added: true, publicKey: PUBLIC_KEY }), 'Local AI gateway "Build server" (inside your organisation) added, public key A6EHv_PO…');
  assert.equal(setting({ revoked: true }), 'Local AI gateway "Build server" (inside your organisation) revoked: its signatures no longer count');
  for (const text of [JSON.stringify(detail), signedLine, JSON.stringify(valid)]) {
    for (const value of [NONCE, VECTORS[0].attestation.split('.')[4]]) assert.ok(!text.includes(value), `${value} in the audit`);
  }
});

test('Q: Lessonlock keeps no secret of a gateway: only its public key', () => {
  const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
  for (const path of ['store/schema.js', 'store/gateways.js', 'resolvers/admin.js', 'core/gateway.js', 'frontend/admin.jsx']) {
    const text = read(path);
    // The field name privateKeyFile is allowed (the box names the key file); a private key value in PEM form (base64
    // key material is checked in the box itself, below), and any other use of "private key" is not.
    assert.ok(!/secret_key|privateKey(?!File\b)|private_key|createHmac|\bsign\(/.test(text), `${path} handles a secret`);
    assert.ok(!/-----BEGIN/.test(text), `${path} holds a PEM key`);
  }
  assert.match(read('store/schema.js'), /public_key CHAR\(43\) NOT NULL/);
});

test('Q: the box shown after Add gateway is a whole gateway.json: every field the gateway requires, no key', () => {
  // The fields the gateway tool's parseConfig requires; "model" is optional there and shown as a placeholder.
  for (const [kind, route] of [['local', 'host-local'], ['internal', 'org-internal']]) {
    const text = gatewayConfig({ gatewayId: newGatewayId(), kind });
    const shown = JSON.parse(text);
    for (const field of ['gatewayId', 'privateKeyFile', 'route', 'model']) assert.ok(Object.hasOwn(shown, field), `${field} is shown`);
    assert.deepEqual(Object.keys(shown).sort(), ['gatewayId', 'model', 'privateKeyFile', 'route']);
    assert.equal(shown.route, route);
    assert.ok(ROUTES.includes(shown.route));
    assert.equal(shown.privateKeyFile, GATEWAY_KEY_FILE);
    assert.deepEqual(parseConfig(shown), shown, 'the gateway accepts the box as it stands');
    // The key file is named by a neutral file name: no path, no key value.
    assert.match(shown.privateKeyFile, /^[A-Za-z0-9._-]+$/);
    assert.ok(!/-----BEGIN|[A-Za-z0-9_+/-]{43,}/.test(text), 'no key material');
  }
  assert.equal(JSON.parse(gatewayConfig({ gatewayId: 'abc', kind: 'unknown' })).route, 'host-local', 'an unknown kind never widens beyond the narrowest route');
});

test('Q: the public key the admin pastes', () => {
  assert.deepEqual(parsePublicKey(PUBLIC_KEY), { ok: true, publicKey: PUBLIC_KEY });
  assert.deepEqual(parsePublicKey({ value: `  ${PUBLIC_KEY}\n` }), { ok: true, publicKey: PUBLIC_KEY });
  for (let index = 0; index < 20; index += 1) {
    const x = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x;
    assert.equal(parsePublicKey(x).ok, true, x);
  }
  // Not 32 bytes of base64url, not canonical, not a point of the curve, or a
  // point of small order (signatures with it would mean nothing).
  const hex = (text) => Buffer.from(text, 'hex').toString('base64url');
  const bad = [
    '', null, 42, PUBLIC_KEY.slice(1), `${PUBLIC_KEY}A`, `${PUBLIC_KEY.slice(0, 42)}+`, `${PUBLIC_KEY.slice(0, 42)}h`,
    hex('0100000000000000000000000000000000000000000000000000000000000000'),
    hex('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'),
    hex('0000000000000000000000000000000000000000000000000000000000000000'),
    hex('0000000000000000000000000000000000000000000000000000000000000080'),
    hex('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05'),
    hex('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a'),
    hex('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85'),
    hex('edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'),
    hex('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'),
  ];
  for (const value of bad) assert.equal(parsePublicKey(value).ok, false, String(value));
  // Of 32 random bytes about half are a point of the curve: some are refused.
  let refused = 0;
  for (let index = 0; index < 64; index += 1) {
    if (!parsePublicKey(Buffer.from(Array.from({ length: 32 }, (_, at) => (index * 37 + at * 11) % 256)).toString('base64url')).ok) refused += 1;
  }
  assert.ok(refused > 0);
});

test('Q: new gateways and their names', () => {
  assert.match(newGatewayId(), /^[0-9a-f]{32}$/);
  assert.notEqual(newGatewayId(), newGatewayId());
  assert.deepEqual(JSON.parse(gatewayConfig({ gatewayId: 'abc' })), { gatewayId: 'abc', privateKeyFile: 'gateway-key.pem', route: 'host-local', model: 'replace-with-your-model-name' });
  assert.deepEqual(parseGatewayName('  Build\u200b   server '), { ok: true, name: 'Build server' });
  assert.equal(parseGatewayName('x'.repeat(200)).name.length, 80);
  for (const bad of ['', '   ', null, 42]) assert.equal(parseGatewayName(bad).ok, false, String(bad));
  assert.equal(parseGatewayName('ghp_' + 'a1B2'.repeat(9)).ok, false, 'a name that looks like a secret');
  // A gateway's own key pair: its signature verifies with its public key.
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ format: 'jwk' }).x;
  const fields = { gatewayId: 'abc', ts: String(TS), nonce: NONCE, tool: 'get-lessonlock-status', issueKey: 'PAY-5', route: 'host-local', model: '' };
  const parsed = parseAttestation(signAttestation({ privateKey: pair.privateKey, ...fields }));
  assert.deepEqual(checkAttestation({ parsed, gateway: { ...GATEWAY, gatewayId: 'abc', publicKey }, tool: fields.tool, payload: { issueKey: 'PAY-5', route: 'host-local' }, now: NOW }), { status: 'valid' });
  assert.equal(checkAttestation({ parsed, gateway: { ...GATEWAY, gatewayId: 'abc' }, tool: fields.tool, payload: { issueKey: 'PAY-5', route: 'host-local' }, now: NOW }).reason, 'bad_signature');
});

test('Q: AI usage counts requests signed by a gateway apart from external clients', async () => {
  const { summarizeAiUsage } = await import('../../src/core/aiusage.js');
  const at = '2026-11-08T17:46:40.000Z';
  const usage = summarizeAiUsage([
    { at, detail: { client: 'mcp', attestation: 'valid', gateway: 'Workstation', decision: 'SENT', bytes: 2841 } },
    { at, detail: { client: 'mcp', attestation: 'missing', decision: 'DENIED', bytes: 200 } },
    { at, detail: { client: 'mcp', attestation: 'invalid:replayed', decision: 'DENIED', bytes: 200 } },
    { at, detail: { client: 'mcp', decision: 'MINIMIZED', bytes: 700 } },
    { at, detail: { client: 'rovo', decision: 'SENT', bytes: 900 } },
  ], { now: new Date('2026-11-08T18:00:00Z') });
  assert.deepEqual(Object.fromEntries(usage.byClient.map((row) => [row.key, row.total])), { mcp: 3, 'mcp-signed': 1, rovo: 1 });
});

test('a public key may not be registered again while its gateway is active, nor ever after that gateway was revoked', async () => {
  const { gatewayKeyConflict } = await import('../../src/core/gateway.js');
  const key = 'xc9nxAZFPlX9UyD5nseSpDUXQ5fJ8Klk4_nlWnWIiRM';
  assert.equal(gatewayKeyConflict([], key), null);
  assert.equal(gatewayKeyConflict([{ publicKey: 'other', revokedAt: null }], key), null);
  assert.equal(gatewayKeyConflict([{ publicKey: key, revokedAt: null }], key).reason, 'ACTIVE');
  // Revoked because it may have leaked: whoever holds it does not come back under a new gateway.
  const revoked = gatewayKeyConflict([{ publicKey: key, revokedAt: '2026-11-08T15:06:11Z' }], key);
  assert.equal(revoked.reason, 'REVOKED');
  assert.match(revoked.message, /revoked and cannot be added again/);
  assert.equal(gatewayKeyConflict([{ publicKey: key, revokedAt: '2026-11-08T15:06:11Z' }, { publicKey: key, revokedAt: null }], key).reason, 'ACTIVE');
  // The resolver asks this before it adds a gateway.
  const admin = readFileSync(new URL('../../src/resolvers/admin.js', import.meta.url), 'utf8');
  assert.match(admin, /const conflict = gatewayKeyConflict\(existing, key\.publicKey\);\n {2}if \(conflict\) throw new UserError\('INVALID_INPUT', conflict\.message\);/);
});
