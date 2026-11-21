// The invitation to write a postmortem, in the one place where it is useful:
// an incident that is closed and that no lesson ever came out of. A team that
// does not keep postmortems has nothing to feed Lessonlock, so the panel asks
// the three questions that turn an outage into a rule. The same three
// questions are used by the Jira Automation template and by the README, word
// for word, so a person meets one wording wherever they start.
//
// The panel already told such a work item to propose lessons from its
// description; the invitation grows out of that sentence rather than standing
// next to it. It shows nothing new to Jira: every input below is already in
// the panel's payload (whether the work item looks like an incident, its
// status category, how many lessons name it as their source, whether the app
// can read it at all), so no extra read of Jira pays for it.
//
// Pure: no imports, no Forge. The frontend and the tests use it directly.

// The three questions, in the order a person answers them. The third is the
// one that makes a rule out of a story: a lesson without a component applies
// to nothing.
export const POSTMORTEM_QUESTIONS = Object.freeze([
  Object.freeze({
    question: 'What broke?',
    hint: 'In one sentence, in plain words.',
  }),
  Object.freeze({
    question: 'What would have caught it before the release?',
    hint: 'The check a person could have made.',
  }),
  Object.freeze({
    question: 'Which component must carry that check from now on?',
    hint: 'This is the one that turns the story into a rule.',
  }),
]);

// Said under the third question when the work item has no component yet:
// without one, the answer has nowhere to attach.
export const NO_COMPONENT_NOTE =
  'This work item has no component yet: a lesson without one applies nowhere. Add the component the check belongs to, then propose the lesson.';

export const INVITATION_LEAD =
  'This incident is closed and no lesson came out of it. Three questions make one:';

// Where each answer goes, said after the questions. The rules read the
// description by its headings (core/extract.js): a lesson heading is named
// first, because "Root cause" is read as the rationale and a lesson written
// under it alone proposes nothing. The third answer is no line of the
// description at all: a proposal takes the components of the work item, so
// one written there is either ignored or becomes a lesson of its own.
export const INVITATION_ANSWERS =
  'Write the answers in the description: the check under a heading such as "What we will do differently" or ' +
  '"Action items", one line per lesson, and what broke under "Root cause", which becomes the rationale. The ' +
  'component is not written in the description: set it in the incident\'s Components field before you press ' +
  'Propose lessons from description, or on the lesson with Edit before it is confirmed. Nothing becomes a check ' +
  'until a person confirms it.';

// The same advice in one line, on an incident that is still open or that
// lessons already came out of.
export const PROPOSE_HINT =
  'Propose lessons from the postmortem in the description: lessons under a heading such as "What we will do ' +
  'differently" or "Action items", the rationale under "Root cause". Nothing becomes a check until a person ' +
  'confirms it.';

// Whether the panel shows the invitation on this work item, from what the
// panel already knows:
//   looksLikeIncident — the admin's own rule for what counts as an incident;
//   statusCategory    — 'done' only: an incident still being worked on is not
//                       ready for a postmortem;
//   sourcedCount      — lessons that name this work item as their source, in
//                       any state. One proposal, even a rejected one, means a
//                       person has already been here, so the invitation goes;
//   appCanRead        — false means the panel is already warning that the app
//                       cannot see the work item (S1); nothing else belongs
//                       next to that.
// No age is asked for: a person who opens a year-old incident to learn from it
// should be helped, not turned away, and a threshold in days would be one more
// number to explain.
export const invitesPostmortem = ({ looksLikeIncident, statusCategory, sourcedCount, appCanRead } = {}) =>
  looksLikeIncident === true
  && statusCategory === 'done'
  && Number(sourcedCount ?? 0) === 0
  && appCanRead !== false;

// What the panel says when "Propose lessons from description" stored nothing.
// The resolver answers with `found` (how many lesson lines the extractor made)
// and `sections` (the postmortem headings it recognised), so the two cases are
// told apart instead of being reported as one: a heading with nothing under it
// is not the same as a description with no headings at all, and neither is a
// success, so both are said as a warning rather than in green. A third case
// looks like the first and is not: a description whose only section is the
// root cause has nowhere for a lesson to stand, and "write it under the
// heading" would send the person back to the same heading.
export const NO_LESSON_LINES =
  'The description has the sections Lessonlock reads, but no lesson lines under them. Write each lesson as its own list item or paragraph under the heading, then press the button again.';

export const ONLY_ROOT_CAUSE =
  'The description has only a root cause section ("Root cause" or "Contributing factors"), which Lessonlock reads as the rationale, not as a lesson. Add a heading such as "What we will do differently" or "Action items" and write each lesson under it, then press the button again.';

export const NO_SECTIONS =
  'No lesson sections found in the description. Add a heading such as "What we will do differently" or "Action items" and write each lesson under it ("Root cause" is read as the rationale), then press the button again.';

// { appearance, text } for an extraction that proposed nothing.
export const emptyProposal = ({ sections } = {}) => {
  if (!Array.isArray(sections) || !sections.length) return { appearance: 'warning', text: NO_SECTIONS };
  const onlyRationale = sections.every((section) => section?.kind === 'rationale');
  return { appearance: 'warning', text: onlyRationale ? ONLY_ROOT_CAUSE : NO_LESSON_LINES };
};
