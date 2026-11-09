// Sub-tasks and the gate (decision S4, 2026-11-09). By default a sub-task is
// a work item like any other: with a gated component it needs its own checks
// and its own approval. A Jira admin may turn the gate off for sub-tasks
// (work item types Jira marks as sub-tasks): then no lesson applies to a
// sub-task, whatever its components, and it passes with NO_LESSONS; its
// parent and every other work item are checked as before. Decided once, in
// the evaluation every reader shares (service.js), so the gate, the panel,
// the AI answers, the Bitbucket companion and the expiry job agree. Pure.

export const SUBTASK_SKIPPED = 'SUBTASK';

// Whether the gate leaves this work item alone. Only an explicit false turns
// it off; nothing stored or a value that cannot be read keeps the gate on
// (fail closed).
export const skipsSubtask = (item, gateSubtasks) => item?.subtask === true && gateSubtasks === false;

// Why no lesson applies, for the gate message, the panel and the AI answers.
export const SUBTASK_NOTE = 'it is a sub-task, and on this site the gate does not apply to sub-tasks (a Lessonlock admin setting)';
