import { InputError } from '../core/input.js';
import { logError, logEvent } from '../log';

// Shared by the resolvers of the issue panel and the admin page: the error
// shape, the messages and the wrapper that times and logs every call.

// Messages for the codes the core and the store return.
const MESSAGES = {
  NOT_VISIBLE: 'This work item is not visible to you.',
  NOT_ALLOWED: 'You need permission to edit this work item to do this.',
  LESSON_NOT_FOUND: 'This lesson no longer exists.',
  NOT_EDITABLE: 'Only proposed lessons can be edited. To change a confirmed lesson, use Replace: the new wording is proposed, and confirming it retires the old one.',
  NOT_REPLACEABLE: 'Only a confirmed lesson can be replaced.',
  REPLACEMENT_PENDING: 'A replacement for this lesson is already proposed. Confirm or reject it first.',
  NOT_LINKABLE: 'This lesson does not apply to this work item: it is not confirmed, shares no component with it, or was learned from it.',
  QUOTE_NOT_FOUND: 'Paste a sentence from the description of this work item, word for word (at least 12 characters). It is kept as the evidence that this incident confirms the lesson.',
  ALREADY_LINKED: 'This work item already confirms this lesson.',
  SECRET_FOUND: 'This text looks like it contains a secret. Remove it and try again: Lessonlock never stores a secret.',
  NO_COMPONENTS: 'Add at least one component before confirming the lesson.',
  NO_CHECKS: 'Add at least one check before confirming the lesson.',
  STATE_CHANGED: 'Someone changed this lesson in the meantime. Reload the panel.',
  EDITED_MEANWHILE: 'Someone edited this proposal while you were editing it, so your changes were not saved. Close this form and open it again to see their version.',
  CHECK_NOT_APPLICABLE: 'This check does not apply to this work item any more. Reload the panel.',
  ALREADY_ATTESTED: 'This check is already attested.',
  NOT_ATTESTED: 'This check is not attested.',
  NOTHING_TO_APPROVE: 'No lessons apply to this work item, so there is nothing to approve.',
  ALREADY_CLEARED: 'This work item is already approved and the approval is current.',
  SEND_BACK_APPROVED: 'This work item is approved and the approval is current. Revoke the approval first to send it back.',
  CHECKS_OPEN: 'Every check must pass before the work item can be approved.',
  SELF_APPROVAL_NOT_ALLOWED: 'You are the assignee. Another person has to approve, unless an admin allows self-approval.',
  SELF_CONFIRMATION_NOT_ALLOWED: 'You proposed this lesson, so another person confirms it, unless an admin allows one person to confirm their own proposals. You can still reject it.',
  EDITOR_CONFIRMATION_NOT_ALLOWED: 'You edited this proposal last, so another person confirms it, unless an admin allows one person to confirm their own proposals. You can still reject it.',
  EDIT_NOT_RECORDED: 'The last edit of this proposal is not in the audit log, so Lessonlock cannot tell who made it. Reload the panel in a moment; if this stays, edit and save the proposal again, and another person confirms it.',
  RETIRE_NOT_PROJECT_ADMIN: 'Only a person who administers the project of the incident this lesson came from (Administer Projects) can retire it. Anyone who may edit the incident can propose a replacement with Replace; confirming the replacement retires this lesson.',
  CONCURRENT_APPROVAL: 'Someone else approved at the same moment. Reload the panel.',
  NO_APPROVAL: 'There is no current approval to revoke.',
  OVERRIDE_DISABLED: 'Overrides of a block are turned off. A Jira admin can allow them on the Lessonlock admin page.',
  NOT_APPROVER: 'On this site only people with a chosen Jira permission on this work item may approve it, send it back or revoke its approval (a Lessonlock admin setting).',
  NOT_PROJECT_ADMIN: 'Only a person who administers this project (Administer Projects) can override a block.',
  OVERRIDE_STANDING: 'This block is already overridden for one transition.',
  NOT_BLOCKED: 'There is no block to override: the work item passes, or Lessonlock cannot read its checks.',
  NO_OVERRIDE: 'There is no standing override to revoke.',
  APP_CAN_READ: 'Lessonlock can see this work item now, so there is nothing to ask for. Reload the panel.',
  SCHEMA_PENDING: 'Lessonlock is setting up or updating its database. Reload the page in a minute.',
  NOT_ADMIN: 'Only Jira administrators can change Lessonlock settings.',
  PROJECT_NOT_FOUND: 'This project is not visible to you.',
  COMPONENT_NOT_FOUND: 'This component does not exist in the project any more. Reload the page.',
  NO_ISSUE_TYPES: 'Lessonlock found no work item type it can create in this project.',
  SAMPLE_FAILED: 'Jira did not create the sample work items.',
};

export class UserError extends Error {
  constructor(code, message = MESSAGES[code] ?? code) {
    super(message);
    this.code = code;
  }
}

// Returns define(name, work) for a resolver: work gets { payload, context,
// accountId } and returns an object. Errors meant for the user carry a code
// and a message; anything else is logged (without account IDs) and reported
// as INTERNAL.
export const defineOn = (resolver) => (name, work) => {
  resolver.define(name, async ({ payload, context }) => {
    const started = Date.now();
    try {
      const result = await work({ payload: payload ?? {}, context, accountId: context.accountId });
      logEvent('resolver-done', { resolver: name, ms: Date.now() - started });
      return { ok: true, ...result, ms: Date.now() - started };
    } catch (error) {
      if (error instanceof UserError || error instanceof InputError) {
        logEvent('resolver-refused', { resolver: name, code: error.code });
        return { ok: false, code: error.code, message: error.message };
      }
      logError('resolver-error', error, { resolver: name });
      return { ok: false, code: 'INTERNAL', message: 'Lessonlock could not complete this. Try again in a minute.' };
    }
  });
};
