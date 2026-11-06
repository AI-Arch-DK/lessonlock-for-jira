import { asUser, route } from '@forge/api';
import { describeError, findAttestation, SPIKE_CHECK } from './db';

// Spike 02: Rovo action behind the Lessonlock agent. It is read-only and
// returns the same check state that the workflow validator enforces, so the
// agent can explain a blocked transition instead of guessing.
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,9}$/;

// The agent may pass the key as an input; on an issue page Rovo also sends the
// issue in the context. Both shapes are logged (keys only) to record what arrives.
const issueKeyOf = (payload) => {
  const candidate = payload?.issueKey ?? payload?.context?.jira?.issueKey;
  const key = typeof candidate === 'string' ? candidate.trim().toUpperCase() : '';
  return ISSUE_KEY.test(key) ? key : null;
};

// The agent must never reveal checks of a work item the user cannot see, so Jira
// is asked as the calling user. Anything but 200 means "not visible" (fail closed).
const visibleToUser = async (issueKey) => {
  const response = await asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=none`, {
    headers: { Accept: 'application/json' },
  });
  return { visible: response.status === 200, status: response.status };
};

// Spike only: record what Rovo puts in userAccess, to decide whether it can serve
// as an extra layer. Shapes and booleans only; strings are reduced to their length.
const shapeOf = (value, depth = 0) => {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' ? `string(${value.length})` : value;
  }
  if (depth > 2) return '…';
  if (Array.isArray(value)) return value.slice(0, 5).map((item) => shapeOf(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shapeOf(item, depth + 1)]));
};

export const getChecks = async (payload) => {
  const started = Date.now();
  console.log(JSON.stringify({
    event: 'rovo-action',
    payloadKeys: Object.keys(payload ?? {}),
    contextKeys: Object.keys(payload?.context ?? {}),
    jiraContextKeys: Object.keys(payload?.context?.jira ?? {}),
    userAccess: shapeOf(payload?.context?.userAccess),
  }));

  const issueKey = issueKeyOf(payload);
  if (!issueKey) {
    return 'No valid Jira work item key was given. Ask the user for the key, for example PAY-1.';
  }

  try {
    const access = await visibleToUser(issueKey);
    console.log(JSON.stringify({ event: 'rovo-access', issue: issueKey, status: access.status, ms: Date.now() - started }));
    if (!access.visible) {
      return `Work item ${issueKey} was not found or is not visible to you, so Lessonlock cannot report on it.`;
    }
    const attestation = await findAttestation(issueKey);
    console.log(JSON.stringify({ event: 'rovo-action-done', issue: issueKey, attested: Boolean(attestation), ms: Date.now() - started }));
    return JSON.stringify({
      issueKey,
      checks: [{
        key: SPIKE_CHECK,
        title: 'Migration sets lock_timeout',
        status: attestation ? 'ATTESTED' : 'OPEN',
        attestedAt: attestation?.attested_at ?? null,
      }],
      transitionToDone: attestation ? 'allowed' : 'blocked by the Lessonlock gate',
    });
  } catch (error) {
    console.error(JSON.stringify({ event: 'rovo-action-error', issue: issueKey, error: describeError(error) }));
    return 'Lessonlock could not read the checks right now. Tell the user to open the Lessonlock panel on the work item.';
  }
};
