// The channel between Lessonlock for Jira and its Bitbucket companion app
// (docs/design/bitbucket-companion.md). The companion asks, over the Jira
// app's static web trigger, whether one Jira work item may be released; the
// answer is one of the fixed outputs declared in the manifest, which is why
// only the reason code ever leaves Jira: no lesson, check or component names.
//
// Every request is signed with a pairing code the Jira admin generated on the
// admin page and pasted into the companion:
//   POST <web trigger URL>
//   x-lessonlock-timestamp: <unix seconds>
//   x-lessonlock-signature: hex HMAC-SHA256(pairing code, "<timestamp>.<body>")
//   body: {"issueKey":"PAY-48","workspace":"acme","repository":"payments","pullRequest":12}
// A request older than MAX_SKEW_MS, unsigned or signed with another code is
// answered 401 without reading anything.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { CODES } from './evaluate.js';

export const MAX_SKEW_MS = 5 * 60 * 1000;
export const MAX_BODY_BYTES = 2048;
const MAX_ORIGIN_CHARS = 64;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9}$/;

export const TIMESTAMP_HEADER = 'x-lessonlock-timestamp';
export const SIGNATURE_HEADER = 'x-lessonlock-signature';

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
});
export const PROTOCOL_OUTPUTS = Object.freeze({
  UNAUTHORIZED: 'unauthorized',
  BAD_REQUEST: 'bad-request',
  NOT_FOUND: 'not-found',
});

// A code the evaluation does not know fails closed, like the gate.
export const outputFor = (code) => OUTPUTS[code] ?? OUTPUTS[CODES.CHECKS_UNVERIFIABLE];

export const sign = ({ secret, timestamp, body }) =>
  createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

const equalHex = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
};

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

// Checks the signature first and the body only afterwards, so an unsigned
// caller learns nothing about what a valid body looks like.
export const parseRequest = (request, { secret, now = Date.now() }) => {
  const refuse = (outputKey, reason) => ({ ok: false, outputKey, reason });
  if (!secret) return refuse(PROTOCOL_OUTPUTS.UNAUTHORIZED, 'not-paired');
  if (request?.method !== 'POST') return refuse(PROTOCOL_OUTPUTS.UNAUTHORIZED, 'method');
  const body = typeof request.body === 'string' ? request.body : '';
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) return refuse(PROTOCOL_OUTPUTS.UNAUTHORIZED, 'too-large');
  const timestamp = headerValue(request.headers, TIMESTAMP_HEADER);
  const signature = headerValue(request.headers, SIGNATURE_HEADER);
  if (!timestamp || !/^[0-9]{1,12}$/.test(timestamp) || !signature) return refuse(PROTOCOL_OUTPUTS.UNAUTHORIZED, 'unsigned');
  if (Math.abs(now - Number(timestamp) * 1000) > MAX_SKEW_MS) return refuse(PROTOCOL_OUTPUTS.UNAUTHORIZED, 'stale');
  if (!equalHex(signature, sign({ secret, timestamp, body }))) return refuse(PROTOCOL_OUTPUTS.UNAUTHORIZED, 'signature');

  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return refuse(PROTOCOL_OUTPUTS.BAD_REQUEST, 'json');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return refuse(PROTOCOL_OUTPUTS.BAD_REQUEST, 'shape');
  const issueKey = typeof parsed.issueKey === 'string' ? parsed.issueKey.trim().toUpperCase() : '';
  if (!ISSUE_KEY.test(issueKey)) return refuse(PROTOCOL_OUTPUTS.BAD_REQUEST, 'issue-key');
  return { ok: true, issueKey, origin: originOf(parsed) };
};

// A pairing code: 32 random bytes, shown to the admin once. Its fingerprint is
// what the admin page shows afterwards, so two sides can tell they hold the
// same code without showing it.
export const newPairingCode = () => randomBytes(32).toString('base64url');

export const fingerprintOf = (secret) =>
  (secret ? createHmac('sha256', 'lessonlock-pairing').update(secret).digest('hex').slice(0, 8) : null);
