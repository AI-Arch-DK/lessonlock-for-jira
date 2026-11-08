// The attestation a gateway adds to every call of a Lessonlock tool (decision
// Q). Format, shared with the Jira side (core of the app):
//   v1.<gatewayId>.<ts>.<nonce>.<sig>
// ts: unix seconds; nonce: 16 random bytes, base64url; sig: base64url of
// HMAC-SHA256 with the 32-byte key over
//   v1|<gatewayId>|<ts>|<nonce>|<tool>|<issueKey>|<route>|<model>
// where tool is the action key without the environment suffix and issueKey,
// route and model are exactly the strings sent as inputs ('' when absent).
import { createHmac, randomBytes } from 'node:crypto';

export const VERSION = 'v1';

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

export const signature = ({ key, gatewayId, ts, nonce, tool, issueKey = '', route = '', model = '' }) =>
  createHmac('sha256', key).update([VERSION, gatewayId, String(ts), nonce, tool, issueKey, route, model].join('|')).digest('base64url');

// A fresh attestation for one call. `now` (milliseconds) and `random` are for
// tests.
export const attestation = ({ key, gatewayId, tool, issueKey = '', route = '', model = '' }, { now = Date.now(), random = randomBytes } = {}) => {
  const ts = Math.floor(now / 1000);
  const nonce = random(16).toString('base64url');
  const sig = signature({ key, gatewayId, ts, nonce, tool, issueKey, route, model });
  return [VERSION, gatewayId, ts, nonce, sig].join('.');
};
