import { fetch } from '@forge/api';
import { interpret, signedRequest } from './core/protocol.js';
import { CHANNEL_CODES, WORDS } from './core/verdict.js';
import { logError, logEvent } from './log';

// Asks Lessonlock for Jira about one work item. The answer is a code and a
// pass flag, nothing else (docs/design/bitbucket-companion.md). Network
// failures are UNVERIFIABLE, so the check fails closed.
export const askJira = async ({ url, key, issueKey, origin }) => {
  const started = Date.now();
  const request = signedRequest({ key, issueKey, origin });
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

// The connection test asks about a work item that should not exist: Jira
// answers UNKNOWN_PROJECT (no project LESSONLOCK on the site; a Jira app from
// before that output answers 404 NOT_FOUND) once the signature checked out;
// 401 means it did not.
export const PROBE_KEY = 'LESSONLOCK-1';

// But LESSONLOCK is a valid project key, so on a site that has one the probe
// gets NOT_FOUND or that work item's reason code. Jira sends any of these
// only after the signature checked out, so each of them proves the key. Not
// the channel codes, and not CHECKS_UNVERIFIABLE: Jira also sends that when
// its store fails before the key could be looked up.
export const probeAccepted = (code) =>
  code === 'NOT_FOUND' || (Object.hasOwn(WORDS, code) && !CHANNEL_CODES.has(code) && code !== 'CHECKS_UNVERIFIABLE');
