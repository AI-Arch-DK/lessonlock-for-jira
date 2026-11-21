// The companion's side of the channel to Lessonlock for Jira
// (docs/design/bitbucket-companion.md in the repository root). Must match
// jira-app/src/core/companion.js; test/protocol.test.mjs checks that it does.
// The companion signs each request with its own Ed25519 private key, which
// never leaves its secret store; the Jira admin adds only the public key.
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

export const PROTOCOL_VERSION = 'v2';
export const KEY_HEADER = 'x-lessonlock-key';
export const TIMESTAMP_HEADER = 'x-lessonlock-timestamp';
export const NONCE_HEADER = 'x-lessonlock-nonce';
export const SIGNATURE_HEADER = 'x-lessonlock-signature';

// A new key pair: the private key as JWK (kept as a secret), the public key
// as the raw 32 bytes in base64url (JWK x), which the Jira admin pastes.
export const newKeyPair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateJwk: privateKey.export({ format: 'jwk' }), publicKey: publicKey.export({ format: 'jwk' }).x };
};

// The key's ID and fingerprint, derived from the public key the same way the
// Jira app derives them, so both admin pages show the same fingerprint.
export const keyIdOf = (publicKey) =>
  createHash('sha256').update(Buffer.from(String(publicKey ?? ''), 'base64url')).digest('hex').slice(0, 32);
export const fingerprintOf = (publicKey) => (publicKey ? keyIdOf(publicKey).slice(0, 12).match(/.{4}/g).join(' ') : null);

export const signedText = ({ keyId, timestamp, nonce, body }) => [PROTOCOL_VERSION, keyId, timestamp, nonce, body].join('|');

// Headers and body of one signed request about one work item. origin is what
// the Jira audit log will show: workspace and repository slugs and the pull
// request number, nothing about people. key: { privateJwk, publicKey }.
export const signedRequest = ({ key, issueKey, origin = {}, now = Date.now(), nonce = randomBytes(16).toString('base64url') }) => {
  const timestamp = String(Math.floor(now / 1000));
  const keyId = keyIdOf(key.publicKey);
  const body = JSON.stringify({
    issueKey,
    ...(origin.workspace ? { workspace: origin.workspace } : {}),
    ...(origin.repository ? { repository: origin.repository } : {}),
    ...(Number.isInteger(origin.pullRequest) ? { pullRequest: origin.pullRequest } : {}),
  });
  const privateKey = createPrivateKey({ key: key.privateJwk, format: 'jwk' });
  const signature = sign(null, Buffer.from(signedText({ keyId, timestamp, nonce, body }), 'utf8'), privateKey).toString('base64url');
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [KEY_HEADER]: keyId,
      [TIMESTAMP_HEADER]: timestamp,
      [NONCE_HEADER]: nonce,
      [SIGNATURE_HEADER]: signature,
    },
    body,
  };
};

// The web trigger URL the admin pastes: https, on the web trigger domain the
// manifest allows, nothing else.
const URL_SHAPE = /^https:\/\/[a-z0-9-]+\.webtrigger\.atlassian\.app\/public\/[A-Za-z0-9_-]+\/?$/;
export const normalizeUrl = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return URL_SHAPE.test(text) ? text.replace(/\/$/, '') : null;
};

// The only codes that let a work item through. The answers are not signed,
// so the body's own pass flag is not enough: an override, an unknown code or
// a 404 stays a block whatever it says (the Jira app's fixed outputs agree).
// UNKNOWN_PROJECT (Jira app since 2026-11-21): the key's project does not
// exist on the site, so the word is not a work item key (SHA-256, CVE-2024).
// A companion older than this list never saw that code, so it read the
// answer as pass: false and showed the raw code; a Jira app older than the
// output answers NOT_FOUND for such a word, which blocks as before. Either
// way nothing passes that one side did not mean to pass.
const PASSING_CODES = new Set(['CLEARED', 'NO_LESSONS', 'UNKNOWN_PROJECT']);

// What the Jira app answered, from status and body. Anything unexpected is
// UNVERIFIABLE: the check then fails closed, like the Jira gate.
export const interpret = ({ status, body }) => {
  let parsed = null;
  try {
    parsed = body ? JSON.parse(body) : null;
  } catch {
    parsed = null;
  }
  if (status === 401) return { code: 'UNAUTHORIZED', pass: false };
  if (status === 400) return { code: 'BAD_REQUEST', pass: false };
  if ((status === 200 || status === 404) && parsed && typeof parsed.code === 'string') {
    return { code: parsed.code, pass: status === 200 && PASSING_CODES.has(parsed.code) && parsed.pass === true };
  }
  return { code: 'UNVERIFIABLE', pass: false };
};
