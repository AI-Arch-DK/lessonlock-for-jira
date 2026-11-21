// The channel between Lessonlock for Jira and its Bitbucket companion app
// (docs/design/bitbucket-companion.md). The companion asks, over the Jira
// app's static web trigger, whether one Jira work item may be released; the
// answer is one of the fixed outputs declared in the manifest, which is why
// only the reason code ever leaves Jira: no lesson, check or component names.
//
// Pairing by public key (2026-11-08, the way local AI gateways are paired,
// decision Q): each companion installation creates an Ed25519 key pair and
// keeps the private key in its own secret store; a Jira admin adds the public
// key on the admin page, so Jira keeps no secret of the companion. Every
// request is signed:
//   POST <web trigger URL>
//   x-lessonlock-key:       the key's ID: the first 32 hex digits of SHA-256
//                           of the raw public key, the same on both sides
//   x-lessonlock-timestamp: unix seconds
//   x-lessonlock-nonce:     16 random bytes, base64url (22 characters)
//   x-lessonlock-signature: base64url of the 64-byte Ed25519 signature of the
//                           UTF-8 bytes of v2|<key ID>|<timestamp>|<nonce>|<body>
//   body: {"issueKey":"PAY-48","workspace":"acme","repository":"payments","pullRequest":12}
// The signature covers the whole body, so neither the work item nor the
// origin can be changed; it counts for MAX_SKEW_MS and once (the store keeps
// the nonce). The checks run in this order: shape, a known key that is not
// revoked, the time, the signature, the nonce, and only then the body, so an
// unsigned caller learns nothing. Every refusal is the same 401. The shared
// pairing code of version 1 is not accepted any more.
import { createHash } from 'node:crypto';
import { CODES } from './codes.js';
import { parsePublicKey, verifySignature } from './gateway.js';

export const PROTOCOL_VERSION = 'v2';
export const MAX_SKEW_MS = 5 * 60 * 1000;
export const MAX_BODY_BYTES = 2048;
// Nonces are kept this long, well past the window, then removed.
export const NONCE_TTL_MINUTES = 15;
export const MAX_COMPANION_KEYS = 20;
export const MAX_LABEL = 80;
const MAX_ORIGIN_CHARS = 64;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9}$/;
const KEY_ID = /^[0-9a-f]{32}$/;
const TIMESTAMP = /^(0|[1-9][0-9]{0,11})$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

export const KEY_HEADER = 'x-lessonlock-key';
export const TIMESTAMP_HEADER = 'x-lessonlock-timestamp';
export const NONCE_HEADER = 'x-lessonlock-nonce';
export const SIGNATURE_HEADER = 'x-lessonlock-signature';

// The key's ID from its public key (raw 32 bytes, base64url), and the short
// fingerprint both admin pages show so the two sides can be compared.
export const keyIdOf = (publicKey) =>
  createHash('sha256').update(Buffer.from(String(publicKey ?? ''), 'base64url')).digest('hex').slice(0, 32);
export const fingerprintOf = (publicKey) => (publicKey ? keyIdOf(publicKey).slice(0, 12).match(/.{4}/g).join(' ') : null);

export const signedText = ({ keyId, timestamp, nonce, body }) => [PROTOCOL_VERSION, keyId, timestamp, nonce, body].join('|');

// A companion's public key as the admin pastes it, with its ID.
export const parseCompanionKey = (input) => {
  const parsed = parsePublicKey(input);
  if (!parsed.ok) {
    return {
      ok: false,
      message: "Paste the companion's public key: 43 characters shown on its settings page in Bitbucket (Workspace settings → Lessonlock).",
    };
  }
  return { ok: true, publicKey: parsed.publicKey, keyId: keyIdOf(parsed.publicKey) };
};

// The name the admin gives a companion key, usually its workspace.
export const parseLabel = (input) => {
  const text = typeof input === 'string' ? input.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim() : '';
  if (!text || text.length > MAX_LABEL) return { ok: false, message: `Name the companion (its Bitbucket workspace), at most ${MAX_LABEL} characters.` };
  return { ok: true, label: text };
};

// Output keys of the static web trigger, as declared in manifest.yml. One per
// reason code the evaluation can produce, plus the protocol answers.
export const OUTPUTS = Object.freeze({
  [CODES.NO_LESSONS]: 'no-lessons',
  [CODES.CLEARED]: 'cleared',
  [CODES.KNOWLEDGE_CHANGED]: 'knowledge-changed',
  [CODES.SCOPE_CHANGED]: 'scope-changed',
  [CODES.CHECKS_OPEN]: 'checks-open',
  [CODES.APPROVAL_MISSING]: 'approval-missing',
  [CODES.EVIDENCE_CHANGED]: 'evidence-changed',
  [CODES.CHECKS_UNVERIFIABLE]: 'unverifiable',
  // The companion keeps a pull request blocked: an override is for one Jira
  // transition, not for a merge (owner, 2026-11-09).
  [CODES.OVERRIDDEN]: 'overridden',
});
export const PROTOCOL_OUTPUTS = Object.freeze({
  UNAUTHORIZED: 'unauthorized',
  BAD_REQUEST: 'bad-request',
  NOT_FOUND: 'not-found',
  // A key whose project does not exist on this site (option (d) of
  // docs/design/companion-key-false-positives.md): SHA-256 in a title is not
  // a work item, so it must not block a pull request. The only output besides
  // no-lessons and cleared that passes.
  UNKNOWN_PROJECT: 'unknown-project',
});

// A code the evaluation does not know fails closed, like the gate.
export const outputFor = (code) => OUTPUTS[code] ?? OUTPUTS[CODES.CHECKS_UNVERIFIABLE];

// The project key of a work item key: what stands before the last dash
// (ISSUE_KEY lets a project key carry no dash, so the last one is the one).
export const projectKeyOf = (issueKey) => {
  const key = String(issueKey ?? '');
  return key.slice(0, Math.max(0, key.lastIndexOf('-')));
};

// The answer for a work item the app could not read, from what Jira said
// about its project: false (Jira answered 404: no such project) → the key is
// not a work item, UNKNOWN_PROJECT passes; true (the project exists, so this
// is a mistyped key or a work item the app may not see) → NOT_FOUND blocks.
// Anything else (Jira could not be asked, answered 401, 403 or 5xx, or the
// value is not the boolean false) is NOT_FOUND too: a pass is given only on
// Jira's own word that the project is missing.
export const unreadableAnswer = (projectExists) =>
  projectExists === false
    ? { code: 'UNKNOWN_PROJECT', outputKey: PROTOCOL_OUTPUTS.UNKNOWN_PROJECT }
    : { code: 'NOT_FOUND', outputKey: PROTOCOL_OUTPUTS.NOT_FOUND };

// Header names arrive in whatever case the caller used; values as arrays.
const headerValue = (headers, name) => {
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() !== name) continue;
    const first = Array.isArray(value) ? value[0] : value;
    return typeof first === 'string' ? first.trim() : null;
  }
  return null;
};

const originText = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_ORIGIN_CHARS) : null);

// Where the request came from, for the audit log: the companion's own words,
// shortened. Never account IDs, and the companion is not asked for any.
const originOf = (body) => ({
  workspace: originText(body.workspace),
  repository: originText(body.repository),
  pullRequest: Number.isInteger(body.pullRequest) && body.pullRequest > 0 ? body.pullRequest : null,
});

// The parts of a request that are about the signature: { ok: true, keyId,
// timestamp, nonce, signature, body } or a refusal. Nothing is looked up yet.
const envelopeOf = (request) => {
  if (request?.method !== 'POST') return { ok: false, reason: 'method' };
  const body = typeof request.body === 'string' ? request.body : '';
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) return { ok: false, reason: 'too-large' };
  const keyId = headerValue(request.headers, KEY_HEADER);
  const timestamp = headerValue(request.headers, TIMESTAMP_HEADER);
  const nonce = headerValue(request.headers, NONCE_HEADER);
  const signature = headerValue(request.headers, SIGNATURE_HEADER);
  if (!keyId || !timestamp || !nonce || !signature) return { ok: false, reason: 'unsigned' };
  if (!KEY_ID.test(keyId) || !TIMESTAMP.test(timestamp) || !NONCE.test(nonce) || !SIGNATURE.test(signature)) {
    return { ok: false, reason: 'format' };
  }
  return { ok: true, keyId, timestamp, nonce, signature, body };
};

// The work item and the origin, read only after the signature checked out.
const bodyOf = (body) => {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, reason: 'json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'shape' };
  const issueKey = typeof parsed.issueKey === 'string' ? parsed.issueKey.trim().toUpperCase() : '';
  if (!ISSUE_KEY.test(issueKey)) return { ok: false, reason: 'issue-key' };
  return { ok: true, issueKey, origin: originOf(parsed) };
};

// The whole check of one request, with the store's two steps passed in:
// findKey(keyId) → { keyId, label, publicKey, revokedAt } or null, and
// recordNonce(keyId, nonce) → false when the nonce was used before. Returns
// { ok: true, keyId, label, issueKey, origin } or { ok: false, outputKey,
// reason, keyId? }. The nonce is recorded only after a valid signature, so
// nobody can fill its table; a store that throws makes the caller fail closed.
export const verifyCompanionRequest = async ({ request, now = Date.now(), findKey, recordNonce }) => {
  const refuse = (reason, extra = {}) => ({ ok: false, outputKey: PROTOCOL_OUTPUTS.UNAUTHORIZED, reason, ...extra });
  const envelope = envelopeOf(request);
  if (!envelope.ok) return refuse(envelope.reason);
  const key = await findKey(envelope.keyId);
  if (!key) return refuse('unknown-key');
  if (key.revokedAt) return refuse('revoked', { keyId: key.keyId });
  if (Math.abs(now - Number(envelope.timestamp) * 1000) > MAX_SKEW_MS) return refuse('stale', { keyId: key.keyId });
  const message = signedText({ keyId: envelope.keyId, timestamp: envelope.timestamp, nonce: envelope.nonce, body: envelope.body });
  if (!verifySignature(key.publicKey, message, envelope.signature)) return refuse('signature', { keyId: key.keyId });
  if (!(await recordNonce(key.keyId, envelope.nonce))) return refuse('replayed', { keyId: key.keyId });
  const body = bodyOf(envelope.body);
  if (!body.ok) return { ok: false, outputKey: PROTOCOL_OUTPUTS.BAD_REQUEST, reason: body.reason, keyId: key.keyId };
  return { ok: true, keyId: key.keyId, label: key.label, issueKey: body.issueKey, origin: body.origin };
};
