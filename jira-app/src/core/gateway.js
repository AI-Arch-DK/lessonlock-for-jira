// Local AI gateways (decision Q, 2026-11-08). A route an MCP client declares
// (`host-local`, `org-internal`, N1) widens nothing by itself any more: only a
// request signed by a gateway an admin registered on the admin page gets the
// AI access of a model on the user's machine or inside the organisation. The
// gateway sits between the user's MCP client and Atlassian's MCP server, on
// the machine or network the admin vouches for, and adds the input
//   attestation = v2.<gatewayId>.<ts>.<nonce>.<sig>
//   gatewayId   — the gateway's ID from the admin page ([A-Za-z0-9_-], no dots)
//   ts          — unix seconds when it signed
//   nonce       — 16 random bytes, base64url (22 characters)
//   sig         — base64url of the 64-byte Ed25519 signature (86 characters) of
//                 the UTF-8 bytes of v2|<gatewayId>|<ts>|<nonce>|<tool>|<issueKey>|<route>|<model>
// made with the gateway's private key, which never leaves the gateway; the
// admin registers only its public key (the raw 32 bytes, base64url, as JWK
// x), so Lessonlock stores no secret. tool is the action's key in the
// manifest without the environment suffix; issueKey, route and model are the
// inputs as they arrived ({ value } unwrapped, nothing trimmed), "" when
// absent; an input with "|" in it, the separator of the signed text, is not an
// attestation's input (bad_format). So a signature covers one tool, one work
// item and one declaration, for 300 seconds, once. Version v1 (HMAC with a
// shared key, never shipped) is not accepted.
// A missing or invalid attestation is never refused: the request is decided
// as an external AI client's, whatever route it declares (fail closed on
// access). Pure: no Forge imports; the store checks the nonce.
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { scanText, textInput } from './input.js';

export const ATTESTATION_VERSION = 'v2';
export const MAX_SKEW_SECONDS = 300;
// Nonces are kept this long, well past the window, then removed.
export const NONCE_TTL_MINUTES = 15;
export const MAX_ATTESTATION = 256;
export const MAX_GATEWAY_NAME = 80;
export const MAX_ACTIVE_GATEWAYS = 20;

// The kinds a gateway is registered as, and the client of the AI access
// table (core/access.js) its signed requests are decided as.
export const GATEWAY_KINDS = Object.freeze({ local: 'local', internal: 'internal' });
export const GATEWAY_KIND_LABELS = Object.freeze({ local: "On the user's machine", internal: 'Inside your organisation' });

// Why an attestation did not count, for the audit log.
export const INVALID = Object.freeze({
  BAD_FORMAT: 'bad_format',
  UNKNOWN_GATEWAY: 'unknown_gateway',
  REVOKED: 'revoked',
  EXPIRED: 'expired',
  BAD_SIGNATURE: 'bad_signature',
  REPLAYED: 'replayed',
  // The store could not be read (a schema behind the code, a database error).
  UNAVAILABLE: 'unavailable',
});

const GATEWAY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TS = /^(0|[1-9][0-9]{0,11})$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;
const SIG = /^[A-Za-z0-9_-]{86}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;

// The attestation input: { status: 'missing' } when there is none,
// { status: 'invalid', reason: 'bad_format' } when it is not one, else
// { status: 'parsed', gatewayId, ts, nonce, sig }.
export const parseAttestation = (input) => {
  if (input === undefined || input === null) return { status: 'missing' };
  const value = textInput(input);
  if (value === undefined) return { status: 'invalid', reason: INVALID.BAD_FORMAT };
  if (value === '') return { status: 'missing' };
  if (value.length > MAX_ATTESTATION) return { status: 'invalid', reason: INVALID.BAD_FORMAT };
  const parts = value.split('.');
  if (parts.length !== 5 || parts[0] !== ATTESTATION_VERSION) return { status: 'invalid', reason: INVALID.BAD_FORMAT };
  const [, gatewayId, ts, nonce, sig] = parts;
  if (!GATEWAY_ID.test(gatewayId) || !TS.test(ts) || !NONCE.test(nonce) || !SIG.test(sig)) {
    return { status: 'invalid', reason: INVALID.BAD_FORMAT };
  }
  return { status: 'parsed', gatewayId, ts, nonce, sig };
};

// An input as the gateway signed it: the string, or the string inside
// { value }; "" when absent or of another kind.
export const signedInput = (value) => textInput(value) ?? '';

// The separator of the signed text. No other part can hold it: the gateway
// ID, the time, the nonce and the signature are checked against alphabets
// without it, and the tool is a key of the manifest.
const SEPARATOR = '|';

// The three inputs the signature covers, as signed; null when one of them
// holds the separator. Such an input would let one signature read as another
// split of the fields: key "PAY-4|org-internal" with route "host-local" and
// model "qwen" signs the same bytes as key "PAY-4" with route "org-internal"
// and model "host-local|qwen". So it is not an attestation's input at all,
// whatever the signature says (fail closed).
export const signedInputsOf = (payload) => {
  const inputs = { issueKey: signedInput(payload?.issueKey), route: signedInput(payload?.route), model: signedInput(payload?.model) };
  return Object.values(inputs).some((value) => value.includes(SEPARATOR)) ? null : inputs;
};

// The signed text of a request.
export const signedMessage = ({ gatewayId, ts, nonce, tool, issueKey, route, model }) =>
  [ATTESTATION_VERSION, gatewayId, ts, nonce, tool, issueKey, route, model].map((part) => String(part ?? '')).join(SEPARATOR);

// The public key as Node takes it; null when it is not one.
const publicKeyObject = (publicKey) => {
  if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) return null;
  try {
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
  } catch {
    return null;
  }
};

// Whether sig (base64url) is a valid Ed25519 signature of message by the
// gateway's public key. Ed25519 verification needs no secret and takes the
// same time whatever the signature, so nothing is learned from timing.
export const verifySignature = (publicKey, message, sig) => {
  const key = publicKeyObject(publicKey);
  if (!key || typeof sig !== 'string' || !SIG.test(sig)) return false;
  const bytes = Buffer.from(sig, 'base64url');
  if (bytes.length !== 64 || bytes.toString('base64url') !== sig) return false;
  try {
    return verify(null, Buffer.from(message, 'utf8'), key, bytes);
  } catch {
    return false;
  }
};

// Everything but the nonce: parsed (from parseAttestation), the registered
// gateway with that ID or null, the request's tool and inputs, now in
// milliseconds. Returns { status: 'valid' } or { status: 'invalid', reason }.
// The order keeps an unsigned caller from learning anything but the format:
// the inputs' format, the gateway, then the time, then the signature. The
// store records the nonce only after a valid signature, so nobody can fill
// its table.
export const checkAttestation = ({ parsed, gateway, tool, payload, now = Date.now() }) => {
  const inputs = signedInputsOf(payload);
  if (!inputs) return { status: 'invalid', reason: INVALID.BAD_FORMAT };
  if (!gateway) return { status: 'invalid', reason: INVALID.UNKNOWN_GATEWAY };
  if (gateway.revokedAt) return { status: 'invalid', reason: INVALID.REVOKED };
  if (Math.abs(now / 1000 - Number(parsed.ts)) > MAX_SKEW_SECONDS) return { status: 'invalid', reason: INVALID.EXPIRED };
  const message = signedMessage({ gatewayId: parsed.gatewayId, ts: parsed.ts, nonce: parsed.nonce, tool, ...inputs });
  if (!verifySignature(gateway.publicKey, message, parsed.sig)) return { status: 'invalid', reason: INVALID.BAD_SIGNATURE };
  return { status: 'valid' };
};

// The whole check of an MCP request's attestation, with the store's two
// steps passed in: findGateway(gatewayId) → { gatewayId, name, kind,
// publicKey, revokedAt } or null, and recordNonce(gatewayId, nonce) → false
// when the nonce was used before. Returns { status: 'missing' }, { status:
// 'invalid', reason, gatewayId? } or { status: 'valid', gatewayId, name,
// kind }. A store that throws is `unavailable`; like every invalid case the
// request is then decided as an external client's.
export const verifyWith = async ({ payload, tool, now = Date.now(), findGateway, recordNonce }) => {
  const parsed = parseAttestation(payload?.attestation);
  if (parsed.status !== 'parsed') return parsed;
  // An input with the separator in it is refused before the store is asked,
  // like any other flaw of the format.
  if (!signedInputsOf(payload)) return { status: 'invalid', reason: INVALID.BAD_FORMAT };
  const { gatewayId } = parsed;
  try {
    const gateway = await findGateway(gatewayId);
    const verdict = checkAttestation({ parsed, gateway, tool, payload, now });
    if (verdict.status !== 'valid') return { ...verdict, ...(gateway ? { gatewayId } : {}) };
    if (!(await recordNonce(gatewayId, parsed.nonce))) return { status: 'invalid', reason: INVALID.REPLAYED, gatewayId };
    return { status: 'valid', gatewayId, name: gateway.name, kind: gateway.kind };
  } catch {
    return { status: 'invalid', reason: INVALID.UNAVAILABLE };
  }
};

// The client of the AI access table a request is decided as: the kind of a
// gateway that signed it validly, else none (an external client).
export const gatewayKindOf = (verdict) =>
  (verdict?.status === 'valid' && Object.hasOwn(GATEWAY_KINDS, verdict.kind) ? verdict.kind : null);

// The verdict as the audit log keeps it: never the signature or the nonce.
export const attestationDetail = (verdict) => {
  if (!verdict) return {};
  if (verdict.status === 'valid') return { attestation: 'valid', gatewayId: verdict.gatewayId, gateway: verdict.name, gatewayKind: verdict.kind };
  if (verdict.status === 'invalid') return { attestation: `invalid:${verdict.reason}`, ...(verdict.gatewayId ? { gatewayId: verdict.gatewayId } : {}) };
  return { attestation: 'missing' };
};

// --- Registration on the admin page -----------------------------------------

// A new gateway's ID: a UUID without dashes.
export const newGatewayId = () => randomUUID().replace(/-/g, '');

// The Ed25519 curve, to tell a public key from 32 random bytes: Node accepts
// any 32 bytes as a key, and a key that is not a point of the curve, or one of
// its few points of small order, would make signatures meaningless.
const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const power = (base, exponent) => {
  let result = 1n;
  let b = ((base % P) + P) % P;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
};
const yOf = (bytes) => BigInt(`0x${Buffer.from(bytes).reverse().toString('hex')}`) & ((1n << 255n) - 1n);
// The y coordinates of the points of order 1, 2, 4 and 8 (the sign of x aside).
const SMALL_ORDER_Y = new Set([
  1n,
  P - 1n,
  0n,
  yOf(Buffer.from('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', 'hex')),
  yOf(Buffer.from('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', 'hex')),
]);

const onCurve = (bytes) => {
  const y = yOf(bytes);
  if (y >= P || SMALL_ORDER_Y.has(y)) return false;
  const y2 = (y * y) % P;
  const x2 = ((y2 - 1n + P) % P) * power(D * y2 + 1n, P - 2n) % P;
  // x = 0 has no sign; otherwise x² must be a square modulo P.
  if (x2 === 0n) return (bytes[31] & 0x80) === 0;
  return power(x2, (P - 1n) / 2n) === 1n;
};

// The public key the admin pastes: the gateway's Ed25519 public key as
// base64url of its 32 raw bytes (JWK x). { ok: true, publicKey } or
// { ok: false, message }.
export const parsePublicKey = (input) => {
  const value = typeof textInput(input) === 'string' ? textInput(input).trim() : '';
  const bytes = PUBLIC_KEY.test(value) ? Buffer.from(value, 'base64url') : null;
  if (!bytes || bytes.length !== 32 || bytes.toString('base64url') !== value || !onCurve(bytes) || !publicKeyObject(value)) {
    return { ok: false, message: "Paste the gateway's public key: 43 characters that the gateway prints when it creates its keys." };
  }
  return { ok: true, publicKey: value };
};

// Whether a public key may be registered as a new gateway: not while a gateway
// with it is active, and never again once a gateway with it was revoked. A key
// is revoked because it may have leaked, so whoever holds it must not be let
// back in under a new gateway; the companion's keys are kept the same way. A
// new key pair (keygen --force) gives a new key. Returns null when it may, or
// { reason, message }.
export const gatewayKeyConflict = (existing, publicKey) => {
  const same = (existing ?? []).filter((gateway) => gateway?.publicKey === publicKey);
  if (same.some((gateway) => !gateway.revokedAt)) return { reason: 'ACTIVE', message: 'A gateway with this public key is registered already.' };
  if (same.length) {
    return { reason: 'REVOKED', message: 'This key was revoked and cannot be added again. Make a new key pair with the gateway (keygen --force) and add its public key.' };
  }
  return null;
};

// Hidden characters that could disguise a name, as for model names (N1).
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

// The name the admin gives a gateway, cleaned; { ok: false, message } when it
// is empty, or looks like a secret or personal data (it is shown in the audit
// log and on the admin page).
export const parseGatewayName = (input) => {
  const value = textInput(input);
  const clean = typeof value === 'string' ? value.replace(HIDDEN, '').replace(/\s+/g, ' ').trim() : '';
  if (!clean) return { ok: false, message: 'Give the gateway a name, for example "Build server" or "Laptops of the payments team".' };
  const name = [...clean].slice(0, MAX_GATEWAY_NAME).join('');
  const { secrets, personal } = scanText(name);
  if (secrets.length) return { ok: false, message: 'The name looks like it contains a secret. Choose another name.' };
  if (personal.length) return { ok: false, message: 'The name looks like it contains personal data. Choose another name.' };
  return { ok: true, name };
};

// The gateway's whole gateway.json (tools/lessonlock-gateway, src/config.js), for the box the admin page shows
// after Add gateway. The key file is named by a placeholder: the private key never leaves the gateway, and
// nothing of it, not even a path, is known here. "model" is a placeholder the owner replaces.
export const GATEWAY_ROUTES = Object.freeze({ local: 'host-local', internal: 'org-internal' });
export const GATEWAY_KEY_FILE = 'gateway-key.pem';
export const GATEWAY_MODEL_PLACEHOLDER = 'replace-with-your-model-name';
export const gatewayConfig = ({ gatewayId, kind = GATEWAY_KINDS.local }) => JSON.stringify({
  gatewayId,
  privateKeyFile: GATEWAY_KEY_FILE,
  route: GATEWAY_ROUTES[kind] ?? GATEWAY_ROUTES.local,
  model: GATEWAY_MODEL_PLACEHOLDER,
}, null, 2);
