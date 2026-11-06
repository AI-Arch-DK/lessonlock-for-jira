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

export const getChecks = async (payload) => {
  const started = Date.now();
  console.log(JSON.stringify({
    event: 'rovo-action',
    payloadKeys: Object.keys(payload ?? {}),
    contextKeys: Object.keys(payload?.context ?? {}),
    jiraContextKeys: Object.keys(payload?.context?.jira ?? {}),
  }));

  const issueKey = issueKeyOf(payload);
  if (!issueKey) {
    return 'No valid Jira work item key was given. Ask the user for the key, for example PAY-1.';
  }

  try {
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
