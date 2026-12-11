// How the issue panel runs its buttons and when it reads the work item again.
// Pure, and bundle-safe: the panel (frontend/index.jsx) imports it; the tests
// drive it with stand-ins for the resolver call and the reload.

// The event Jira's issue view emits to its app modules when the work item is
// updated or commented on: a field edit, a transition, a comment (the
// jira:issuePanel module reference, "Events"; a few seconds after the change).
// The panel reads the work item again on it, as the right-hand column does.
export const ISSUE_CHANGED = 'JIRA_ISSUE_CHANGED';

// Added to an action's notice when the action worked but the panel could not
// be read again after it.
export const RELOAD_HINT = 'Reload the work item to see the change.';

// What the panel says under the buttons when the approval is current and the
// viewer could otherwise act on it: Approve and Send back are closed then,
// and nothing else on the panel says why. The server refuses both the same
// way (resolvers/common.js ALREADY_CLEARED, SEND_BACK_APPROVED).
export const CURRENT_APPROVAL_NOTE = 'The approval is current, so there is nothing to approve; revoke it first to send the work item back.';

// Whether that note shows. The assignee and the reviewer rule have notes of
// their own, which already say why every button is closed.
export const showsCurrentApprovalNote = ({ clearanceStatus, blockedAsAssignee, notReviewer }) =>
  clearanceStatus === 'VALID' && !blockedAsAssignee && !notReviewer;

// The notice for an action's answer: the resolver's message in red when it
// refused; otherwise what `success` says, a string or a function of the
// answer returning a string or { appearance, text }; null when there is
// nothing to say.
export const noticeFor = (result, success) => {
  if (!result?.ok) return { appearance: 'error', text: result?.message ?? 'Something went wrong.' };
  if (!success) return null;
  const said = typeof success === 'function' ? success(result) : success;
  const notice = typeof said === 'string' ? { appearance: 'success', text: said } : said;
  return notice?.text ? { appearance: notice.appearance ?? 'success', text: notice.text } : null;
};

// Runs one button: the resolver, then the reload of the panel, and only then
// the notice. A notice shown before the reload pointed at what was not on the
// panel yet ("Lesson proposed. Review and confirm it below." for about two
// seconds with no card below, production 4.1.0, 2026-12-11). Returns the
// resolver's answer and the notice to show.
export const runPanelAction = async ({ call, reload, success }) => {
  const result = await call();
  let notice = noticeFor(result, success);
  try {
    await reload();
  } catch {
    notice = notice
      ? { ...notice, text: `${notice.text} ${RELOAD_HINT}` }
      : { appearance: 'warning', text: RELOAD_HINT };
  }
  return { result, notice };
};

// A reader of the panel that never lets an older answer replace a newer one
// already shown: the panel reads again after its buttons and after Jira's
// change event, and those reads may overlap and come back out of order. Each
// answer newer than the one on screen is applied as it arrives, so a button's
// own read is shown even when a read the change event started is still on
// its way.
export const newerOnly = (read, apply) => {
  let started = 0;
  let shown = 0;
  return async () => {
    started += 1;
    const mine = started;
    const value = await read();
    if (mine > shown) {
      shown = mine;
      apply(value);
    }
    return value;
  };
};
