// The "Check to attest" field of the panel's lesson form (Edit proposed lesson
// and Replace a confirmed lesson). Every path that proposes a lesson suggests
// an attestation made of the lesson text (core/extract.js suggestedAttestation).
// While the field still holds that suggestion and nobody typed in it, it
// follows the Lesson text as the person rewrites it: otherwise a replacement
// would carry the check of the wording it replaces (found 2026-11-22 in a
// rehearsal of the README on production). A check someone wrote is never
// rewritten: a person typed it, so it says what they meant to confirm.
//
// Pure functions, imported by the frontend bundle: nothing here may reach a
// server-side module (test/core/bundle-safe.test.mjs).

import { suggestedAttestation } from './extract.js';

// Where the lesson's attestation came from, as far as its text tells:
//   SUGGESTED: it is the check suggested from the lesson text, word for word;
//   WRITTEN:   someone wrote or edited it;
//   NONE:      the lesson has no attestation.
export const ATTESTATION_ORIGIN = Object.freeze({ SUGGESTED: 'SUGGESTED', WRITTEN: 'WRITTEN', NONE: 'NONE' });

// The form's hints under the field: one for a check that follows the Lesson,
// one for a written check that a replacement carries over as it is.
export const FOLLOWS_HINT = 'Follows the Lesson text until you edit this field.';
export const CARRIED_HINT = 'This check carries over from the current lesson. Change it if the new wording changes what has to be confirmed.';

const suggestionFor = (statement) => suggestedAttestation(typeof statement === 'string' ? statement.trim() : '');

// The field as the form opens on a lesson: its value, whether it follows the
// Lesson text, and where the lesson's own attestation came from. The origin is
// fixed for the life of the form, so the hint under the field does not come
// and go as the person types.
export const openAttestation = (lesson) => {
  const attestation = (lesson?.checks ?? []).find((check) => check?.kind === 'ATTESTATION');
  if (!attestation) return { value: '', follows: false, origin: ATTESTATION_ORIGIN.NONE };
  const value = attestation.title ?? '';
  const follows = value !== '' && value === suggestionFor(lesson.statement);
  return { value, follows, origin: follows ? ATTESTATION_ORIGIN.SUGGESTED : ATTESTATION_ORIGIN.WRITTEN };
};

// The Lesson text changed: a field that follows takes the check suggested from
// the new text; any other field stays as it is.
export const followLesson = (field, statement) => (field.follows ? { ...field, value: suggestionFor(statement) } : field);

// The person typed in the field: from now on the value is theirs, even when it
// happens to match the suggestion again.
export const typeAttestation = (field, value) => ({ ...field, value, follows: false });

// The hint under the field, or null. A written check gets its hint in a
// replacement only: there the new wording may need a different check, while
// an edit of a proposal changes the same lesson the person is looking at.
export const attestationHint = (field, { replacing = false } = {}) => {
  if (field.origin === ATTESTATION_ORIGIN.SUGGESTED) return FOLLOWS_HINT;
  if (field.origin === ATTESTATION_ORIGIN.WRITTEN && replacing) return CARRIED_HINT;
  return null;
};
