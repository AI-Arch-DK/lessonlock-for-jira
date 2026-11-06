// The companion's side of the channel to Lessonlock for Jira
// (docs/design/bitbucket-companion.md in the repository root). Must match
// jira-app/src/core/companion.js; test/protocol.test.mjs checks that it does.
import { createHmac } from 'node:crypto';

export const TIMESTAMP_HEADER = 'x-lessonlock-timestamp';
export const SIGNATURE_HEADER = 'x-lessonlock-signature';

export const sign = ({ secret, timestamp, body }) =>
  createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

// Headers and body of one signed request about one work item. origin is what
// the Jira audit log will show: workspace and repository slugs and the pull
// request number, nothing about people.
export const signedRequest = ({ secret, issueKey, origin = {}, now = Date.now() }) => {
  const timestamp = String(Math.floor(now / 1000));
  const body = JSON.stringify({
    issueKey,
    ...(origin.workspace ? { workspace: origin.workspace } : {}),
    ...(origin.repository ? { repository: origin.repository } : {}),
    ...(Number.isInteger(origin.pullRequest) ? { pullRequest: origin.pullRequest } : {}),
  });
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [TIMESTAMP_HEADER]: timestamp,
      [SIGNATURE_HEADER]: sign({ secret, timestamp, body }),
    },
    body,
  };
};

// The fingerprint the Jira admin page shows for a pairing code, so both sides
// can see they hold the same one. Same derivation as in the Jira app.
export const fingerprintOf = (secret) =>
  (secret ? createHmac('sha256', 'lessonlock-pairing').update(secret).digest('hex').slice(0, 8) : null);

// The web trigger URL the admin pastes: https, on the web trigger domain the
// manifest allows, nothing else.
const URL_SHAPE = /^https:\/\/[a-z0-9-]+\.webtrigger\.atlassian\.app\/public\/[A-Za-z0-9_-]+\/?$/;
export const normalizeUrl = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return URL_SHAPE.test(text) ? text.replace(/\/$/, '') : null;
};

const CODE_SHAPE = /^[A-Za-z0-9_-]{32,128}$/;
export const normalizeCode = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return CODE_SHAPE.test(text) ? text : null;
};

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
    return { code: parsed.code, pass: parsed.pass === true };
  }
  return { code: 'UNVERIFIABLE', pass: false };
};
