import { fetch } from '@forge/api';
import { interpret, signedRequest } from './core/protocol.js';
import { logError, logEvent } from './log';

// Asks Lessonlock for Jira about one work item. The answer is a code and a
// pass flag, nothing else (docs/design/bitbucket-companion.md). Network
// failures are UNVERIFIABLE, so the check fails closed.
export const askJira = async ({ url, secret, issueKey, origin }) => {
  const started = Date.now();
  const request = signedRequest({ secret, issueKey, origin });
  try {
    const response = await fetch(url, request);
    const body = await response.text();
    const answer = interpret({ status: response.status, body });
    logEvent('ask-jira', { issue: issueKey, status: response.status, code: answer.code, ms: Date.now() - started });
    return { key: issueKey, ...answer };
  } catch (error) {
    logError('ask-jira-failed', error, { issue: issueKey, ms: Date.now() - started });
    return { key: issueKey, code: 'UNVERIFIABLE', pass: false };
  }
};

// The connection test asks about a work item that cannot exist: 404 means the
// Jira app accepted the signature; 401 means it did not.
export const PROBE_KEY = 'LESSONLOCK-1';
