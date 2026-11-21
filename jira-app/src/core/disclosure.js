// What the Lessonlock action tells an AI client about a work item. Two
// clients call the same evaluation through two actions in the manifest, so
// the caller is known from the action, not guessed from the request:
//   rovo — the Lessonlock agent in Rovo chat: AI that stays on Atlassian;
//   mcp  — ChatGPT, Claude or another client connected through Atlassian's
//          MCP endpoint: AI outside Atlassian, chosen by the user.
// The AI access settings for the projects of the answer (core/access.js,
// decision P) then decide how much:
//   SENT      — lessons, checks, components and the approval;
//   MINIMIZED — only whether the transition is allowed, the reason code and
//               counts; no lesson, check or component names;
//   DENIED    — nothing about the work item.
import { CODES } from './codes.js';

export const CALLERS = Object.freeze({ ROVO: 'rovo', MCP: 'mcp' });
export const DECISIONS = Object.freeze({ SENT: 'SENT', MINIMIZED: 'MINIMIZED', DENIED: 'DENIED' });

// The decisions before decision P, by caller and privacy level: the level
// table's defaults reproduce them (core/access.js DEFAULT_LEVELS).
const MATRIX = Object.freeze({
  rovo: { OPEN: DECISIONS.SENT, FILTERED: DECISIONS.SENT, SEALED: DECISIONS.MINIMIZED },
  mcp: { OPEN: DECISIONS.SENT, FILTERED: DECISIONS.MINIMIZED, SEALED: DECISIONS.DENIED },
});

// An unknown caller or level gets nothing.
export const disclosureFor = (caller, level) => MATRIX[caller]?.[level] ?? DECISIONS.DENIED;

// A work item no lesson applies to passes the gate, and a client that reads
// "passes" as "approved" tells the user so. The agent's prompt and the skill
// say it is not; an MCP client sees neither, so the answer itself says it, in
// the same words, under the same key, in the full and the minimal answer. A
// key of its own rather than a longer `note` or `message`: existing tests pin
// those wordings.
export const NOT_AN_APPROVAL = 'This is not an approval: nothing was checked or reviewed.';
const approvalNote = (evaluation) => (evaluation.gate.code === CODES.NO_LESSONS ? { approvalNote: NOT_AN_APPROVAL } : {});

// The full answer.
export const summarize = (evaluation) => ({
  issueKey: evaluation.key,
  components: evaluation.components,
  knowledgeVersions: evaluation.versions,
  transition: {
    allowed: evaluation.gate.pass,
    code: evaluation.gate.code,
    message: evaluation.gate.message,
  },
  approval: {
    status: evaluation.clearance.status,
    reason: evaluation.clearance.reason,
    approvedAt: evaluation.clearance.approvedAt ?? null,
    selfApproved: evaluation.clearance.selfApproved ?? false,
    stamp: evaluation.clearance.stampHash ?? null,
    stampedVersions: evaluation.clearance.stampedVersions ?? {},
  },
  lessons: evaluation.lessons.map((lesson) => ({
    title: lesson.title,
    components: lesson.via,
    newSinceApproval: Boolean(lesson.novelty),
    checks: lesson.checks.map((check) => ({
      title: check.title,
      kind: check.kind,
      status: check.passed ? 'DONE' : 'OPEN',
      reason: check.reason,
    })),
  })),
  ...(evaluation.gate.code === CODES.NO_LESSONS
    ? {
      note: evaluation.skipped
        ? 'This work item is a sub-task, and on this site the Lessonlock gate does not apply to sub-tasks.'
        : 'No confirmed Lessonlock lessons apply to the components of this work item.',
    }
    : {}),
  ...approvalNote(evaluation),
});

// The gate messages name lessons and components; these do not.
const plainStatus = (evaluation) => {
  switch (evaluation.gate.code) {
    case CODES.NO_LESSONS: return 'No Lessonlock lessons apply to this work item.';
    case CODES.CLEARED: return 'Cleared: every check passes and the approval is current.';
    case CODES.KNOWLEDGE_CHANGED: return 'Blocked: the approval expired because the team confirmed a new lesson for a component of this work item.';
    case CODES.SCOPE_CHANGED: return 'Blocked: the approval expired because a component with lessons was added to this work item.';
    case CODES.CHECKS_OPEN: return `Blocked: ${evaluation.openChecks} ${evaluation.openChecks === 1 ? 'check is' : 'checks are'} open.`;
    case CODES.APPROVAL_MISSING: return 'Blocked: every check passes, but nobody has approved the work item yet.';
    case CODES.EVIDENCE_CHANGED: return 'Blocked: a check was attested again after the approval.';
    case CODES.OVERRIDDEN: return `Passes once: a project admin overrode the block (${evaluation.gate.overridden}) for one transition.`;
    default: return `Status: ${evaluation.gate.code}.`;
  }
};

// The agent reads the withheld note as covering everything that is not
// named, so the note says outright that the stamp hash is not withheld.
const withheldNote = (level, stamp) =>
  'Lesson, check and component names are withheld by Lessonlock\'s AI access settings for this work item\'s data ' +
  `(privacy level ${level}). ` +
  (stamp
    ? `The approval's stamp hash ${stamp} names nothing and is not withheld: quote it, so the user can match this ` +
      'approval with the panel, the comment on the work item and the audit log. '
    : '') +
  'The Lessonlock panel on the work item in Jira shows the details.';

export const minimalSummary = (evaluation, level) => ({
  issueKey: evaluation.key,
  transition: { allowed: evaluation.gate.pass, code: evaluation.gate.code, message: plainStatus(evaluation) },
  // The stamp hash names nothing: it is safe at every level.
  approval: { status: evaluation.clearance.status, reason: evaluation.clearance.reason, stamp: evaluation.clearance.stampHash ?? null },
  counts: {
    lessons: evaluation.lessons.length,
    openChecks: evaluation.openChecks,
    newSinceApproval: evaluation.lessons.filter((lesson) => lesson.novelty).length,
  },
  ...approvalNote(evaluation),
  withheld: withheldNote(level, evaluation.clearance.stampHash),
});

export const deniedText = (issueKey, level) =>
  `Lessonlock does not share anything about ${issueKey} with this AI assistant: the AI access settings for the ` +
  `work item's data (privacy level ${level}) do not allow it. Open the Lessonlock panel on the work item in Jira.`;

// The text the action returns for a decision.
export const answerFor = ({ decision, evaluation, level }) => {
  if (decision === DECISIONS.SENT) return JSON.stringify(summarize(evaluation));
  if (decision === DECISIONS.MINIMIZED) return JSON.stringify(minimalSummary(evaluation, level));
  return deniedText(evaluation.key, level);
};
