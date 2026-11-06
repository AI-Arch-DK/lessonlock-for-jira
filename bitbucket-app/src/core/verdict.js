// Words for what the Jira app answered, and the verdict of a whole pull
// request. Jira's reason codes are in the Lessonlock README; the companion
// adds its own for the channel itself.
export const WORDS = Object.freeze({
  NO_LESSONS: 'no Lessonlock lesson applies',
  CLEARED: 'cleared',
  KNOWLEDGE_CHANGED: 'approval expired, a new lesson was confirmed',
  SCOPE_CHANGED: 'approval expired, a component with lessons was added',
  CHECKS_OPEN: 'checks are open',
  APPROVAL_MISSING: 'checks pass, nobody has approved',
  EVIDENCE_CHANGED: 'approval expired, a check was attested again',
  CHECKS_UNVERIFIABLE: 'Lessonlock could not verify the checks',
  NOT_FOUND: 'not found in Jira, or not readable by Lessonlock',
  UNAUTHORIZED: 'Jira refused the pairing code',
  BAD_REQUEST: 'Jira did not accept the request',
  UNVERIFIABLE: 'Jira could not be reached',
});

export const wordsFor = (code) => WORDS[code] ?? `status ${code}`;

// Codes that are about the channel, not the work item: shown differently in
// the card and the settings page.
export const CHANNEL_CODES = new Set(['UNAUTHORIZED', 'BAD_REQUEST', 'UNVERIFIABLE']);

const MAX_MESSAGE = 400;
const PANEL_HINT = 'Details are in the Lessonlock panel on the work item in Jira.';

// results: [{ key, code, pass }]. noKeys: 'pass' | 'fail' (workspace setting).
// Returns what the merge check reports and what the card shows.
export const verdictFor = ({ paired, results, more = false, noKeys = 'pass' }) => {
  if (!paired) {
    return {
      success: false,
      state: 'NOT_PAIRED',
      message: 'Lessonlock is not paired with Jira yet: a workspace admin pastes the pairing code in Workspace settings → Lessonlock.',
    };
  }
  if (!results.length) {
    const pass = noKeys !== 'fail';
    return {
      success: pass,
      state: 'NO_KEYS',
      message: pass
        ? 'No Jira work item is named in the branch, title, description or commits, so Lessonlock has nothing to check.'
        : 'Name a Jira work item in the branch, title, description or a commit: this workspace requires one.',
    };
  }
  const channel = results.find((result) => CHANNEL_CODES.has(result.code));
  if (channel) {
    return {
      success: false,
      state: 'CHANNEL',
      message: `Lessonlock could not ask Jira: ${wordsFor(channel.code)}. A workspace admin can test the connection in Workspace settings → Lessonlock.`,
    };
  }
  const blocked = results.filter((result) => !result.pass);
  const lines = results.map((result) => `${result.key}: ${wordsFor(result.code)}`);
  let message;
  if (!blocked.length) {
    message = `Every work item is cleared by Lessonlock: ${lines.join('; ')}.`;
  } else {
    message = `Blocked by Lessonlock: ${lines.filter((_, index) => !results[index].pass).join('; ')}. ${PANEL_HINT}`;
  }
  if (more) message += ' Only the first work items were checked.';
  if (message.length > MAX_MESSAGE) message = `${message.slice(0, MAX_MESSAGE - 1)}…`;
  return { success: blocked.length === 0, state: blocked.length ? 'BLOCKED' : 'CLEARED', message, blocked: blocked.length };
};
