// The attestation a gateway adds to every call of a Lessonlock tool (decision
// Q). Format, shared with the Jira side of the app:
//   v2.<gatewayId>.<ts>.<nonce>.<sig>
// ts: unix seconds; nonce: 16 random bytes, base64url; sig: base64url of the
// Ed25519 signature (64 bytes) over the UTF-8 bytes of
//   v2|<gatewayId>|<ts>|<nonce>|<tool>|<issueKey>|<route>|<model>
// where tool is the action key without the environment suffix and issueKey,
// route and model are exactly the strings sent as inputs ('' when absent).
// The private key stays with the gateway; the admin registers the public one.
import { createPublicKey, randomBytes, sign, verify } from 'node:crypto';

export const VERSION = 'v2';

// The Lessonlock tools. On a development or staging installation Atlassian's
// MCP server lists them with the environment as a suffix
// ("propose-lessons_development").
export const LESSONLOCK_TOOLS = Object.freeze(['get-lessonlock-status', 'read-incident-postmortem', 'propose-lessons']);

// The action key of a Lessonlock tool name, or null for any other tool.
export const lessonlockTool = (name) => {
  if (typeof name !== 'string') return null;
  if (LESSONLOCK_TOOLS.includes(name)) return name;
  const match = /^(.+)_[A-Za-z0-9-]+$/.exec(name);
  return match && LESSONLOCK_TOOLS.includes(match[1]) ? match[1] : null;
};

export const signedText = ({ gatewayId, ts, nonce, tool, issueKey = '', route = '', model = '' }) =>
  [VERSION, gatewayId, String(ts), nonce, tool, issueKey, route, model].join('|');

export const signature = ({ privateKey, ...fields }) => sign(null, Buffer.from(signedText(fields), 'utf8'), privateKey).toString('base64url');

// What the Jira side checks, for the tests.
export const signatureValid = ({ publicKey, sig, ...fields }) =>
  verify(null, Buffer.from(signedText(fields), 'utf8'), publicKey, Buffer.from(sig, 'base64url'));

// The public key as the admin page takes it: the raw 32 bytes, base64url (JWK x).
export const publicKeyText = (key) => (key.type === 'public' ? key : createPublicKey(key)).export({ format: 'jwk' }).x;

// A fresh attestation for one call. `now` (milliseconds) and `random` are for
// tests.
export const attestation = ({ privateKey, gatewayId, tool, issueKey = '', route = '', model = '' }, { now = Date.now(), random = randomBytes } = {}) => {
  const ts = Math.floor(now / 1000);
  const nonce = random(16).toString('base64url');
  const sig = signature({ privateKey, gatewayId, ts, nonce, tool, issueKey, route, model });
  return [VERSION, gatewayId, ts, nonce, sig].join('.');
};
