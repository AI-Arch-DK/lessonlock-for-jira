import { describeError, findAttestation } from './db';

// jira:workflowValidator handler. It fails closed: when the checks cannot be
// read, the transition is blocked rather than let through.
export const gate = async ({ issue, transition }) => {
  const started = Date.now();
  try {
    const attestation = await findAttestation(issue.key);
    console.log(JSON.stringify({
      event: 'gate',
      issue: issue.key,
      from: transition?.from?.id,
      to: transition?.to?.id,
      attested: Boolean(attestation),
      ms: Date.now() - started,
    }));
    if (attestation) {
      return { result: true };
    }
    return {
      result: false,
      errorMessage: `Lessonlock: CHECKS_OPEN. "Migration sets lock_timeout" is not attested on ${issue.key}. Attest it in the Lessonlock panel, then try again.`,
    };
  } catch (error) {
    console.error(JSON.stringify({ event: 'gate-error', issue: issue?.key, ms: Date.now() - started, error: describeError(error) }));
    return {
      result: false,
      errorMessage: 'Lessonlock: CHECKS_UNVERIFIABLE. The checks could not be read, so the transition is blocked. Try again in a minute.',
    };
  }
};
