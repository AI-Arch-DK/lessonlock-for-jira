import { describeFindings, scanFields } from '../core/input.js';
import { logEvent } from '../log';
import { auditBlocked } from '../store/audit';
import { UserError } from './common';

// Why a secret may not be stored, by what was typed: a reason for sending a
// work item back or for overriding a block is not (only) a lesson.
const WHY_NO_SECRET = Object.freeze({
  review: 'the reason is posted as your comment, shown in the panel, kept in the audit log and may become a lesson',
  override: 'the reason is posted as your comment, shown in the panel and kept in the audit log',
});
const WHY_NO_SECRET_IN_A_LESSON = 'a lesson is shown on every work item with its component';

// Scans what a person typed or selected before it is stored (decision J),
// for the panel and for the Confluence context menu alike. A secret stops the
// save, and the attempt is in the audit log with the kinds and fields found,
// never the value. Personal data is returned for the flag only.
export const refuseSecrets = async ({ fields, path, issueId = null, lessonId = null, accountId }) => {
  const scan = scanFields(fields);
  if (scan.secrets.length) {
    await auditBlocked({ actor: accountId, issueId, lessonId, path, secrets: scan.secrets, fields: scan.fields.secrets });
    logEvent('lesson-blocked', { path, kinds: scan.secrets.map((hit) => hit.kind) });
    throw new UserError(
      'SECRET_FOUND',
      `This text looks like it contains ${describeFindings(scan.secrets)}. Remove it and try again: Lessonlock never ` +
        `stores a secret, because ${WHY_NO_SECRET[path] ?? WHY_NO_SECRET_IN_A_LESSON}.`,
    );
  }
  return scan.personal;
};

// The audit detail and the answer for personal data found in a save.
export const personalDetail = (personal) => (personal.length ? { personal: personal.map((hit) => hit.kind) } : {});
export const personalWords = (personal) => (personal.length ? describeFindings(personal) : null);
