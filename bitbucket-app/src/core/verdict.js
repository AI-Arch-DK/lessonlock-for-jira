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
  // An override in Jira is for one Jira transition; the merge stays blocked
  // until the work item is approved (owner, 2026-11-09).
  OVERRIDDEN: 'the block was overridden in Jira for one transition; the merge stays blocked until the work item is approved',
  CHECKS_UNVERIFIABLE: 'Lessonlock could not verify the checks',
  NOT_FOUND: 'not found in Jira, or not readable by Lessonlock',
  UNAUTHORIZED: "Jira did not accept the companion's key (pair it again from the Jira admin page)",
  BAD_REQUEST: 'Jira did not accept the request',
  UNVERIFIABLE: 'Jira could not be reached',
});

export const wordsFor = (code) => WORDS[code] ?? `status ${code}`;

// Codes that are about the channel, not the work item: shown differently in
// the card and the settings page.
export const CHANNEL_CODES = new Set(['UNAUTHORIZED', 'BAD_REQUEST', 'UNVERIFIABLE']);

const MAX_MESSAGE = 400;
const PANEL_HINT = 'Details are in the Lessonlock panel on the work item in Jira.';
// Every message is cut as a whole, with an ellipsis that says it was cut.
const capped = (message) => (message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE - 1)}…` : message);

// The most work items checked per pull request (core/keys.js MAX_KEYS) and
// the commits read (bitbucket.js); repeated here for the messages.
const MAX_CHECKED = 20;
const COMMITS_READ = 50;

// results: [{ key, code, pass }]. noKeys: 'pass' | 'fail' (workspace setting;
// anything else counts as 'fail').
// more: the pull request names more work items than were checked.
// commitsComplete: every commit message was read.
// Returns what the merge check reports and what the card shows. It fails
// closed: a pull request is cleared only when every work item it names was
// checked and is cleared.
export const verdictFor = ({ paired, results, more = false, commitsComplete = true, noKeys = 'pass' }) => {
  if (!paired) {
    return {
      success: false,
      state: 'NOT_PAIRED',
      message: 'Lessonlock is not paired with Jira yet: a workspace admin saves the Jira address and creates a key pair in Workspace settings → Forge apps → Lessonlock, and adds its public key on the Lessonlock admin page in Jira.',
    };
  }
  const channel = results.find((result) => CHANNEL_CODES.has(result.code));
  if (channel) {
    return {
      success: false,
      state: 'CHANNEL',
      message: `Lessonlock could not ask Jira: ${wordsFor(channel.code)}. A workspace admin can test the connection in Workspace settings → Forge apps → Lessonlock.`,
    };
  }
  // Commits Lessonlock did not read may name work items it did not check,
  // so neither "no work item" nor "cleared" can be said.
  if (!commitsComplete) {
    const blocked = results.filter((result) => !result.pass);
    const message =
      `Not cleared: this pull request has more commits than Lessonlock reads at once (${COMMITS_READ}), or they could not ` +
      'be read, so a work item named in a later commit would go unchecked. Squash the commits or split the pull ' +
      `request.${blocked.length ? ` Blocked: ${blocked.map((result) => `${result.key}: ${wordsFor(result.code)}`).join('; ')}.` : ''}`;
    return { success: false, state: blocked.length ? 'BLOCKED' : 'INCOMPLETE', message: capped(message), blocked: blocked.length };
  }
  if (!results.length) {
    // Only the exact default passes: a stored value the settings page would
    // never write is treated as the stricter choice.
    const pass = noKeys === 'pass';
    return {
      success: pass,
      state: 'NO_KEYS',
      message: pass
        ? 'No Jira work item is named in the branch, title, description or commits, so Lessonlock has nothing to check.'
        : 'Name a Jira work item in the branch, title, description or a commit: this workspace requires one.',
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
  // More work items than Lessonlock checks at once: the rest are unknown, so
  // the pull request is not cleared even when the checked ones are.
  if (more && !blocked.length) {
    message =
      `Not cleared: this pull request names more work items than Lessonlock checks at once (${MAX_CHECKED}). The first ` +
      `${results.length} are cleared; the rest were not checked. Split the pull request or name fewer work items.`;
    return { success: false, state: 'INCOMPLETE', message: capped(message), blocked: 0 };
  }
  if (more) message += ` Only the first ${MAX_CHECKED} work items were checked.`;
  return { success: blocked.length === 0, state: blocked.length ? 'BLOCKED' : 'CLEARED', message: capped(message), blocked: blocked.length };
};
