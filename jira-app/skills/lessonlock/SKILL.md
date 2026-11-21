---
name: lessonlock
description: Prepare a Jira work item to pass the Lessonlock gate before it moves to release. Use when asked whether a work item can move to Done or release, why Lessonlock blocks it, what is left to do, or what changed since it was approved, and before handing in a change on a work item whose components carry confirmed lessons.
allowed-tools: get-lessonlock-checks
license: Apache-2.0
---

# Lessonlock: prepare a change for the gate

Lessonlock turns a team's confirmed lessons from past incidents into required checks on every Jira work item that
shares a component with the lesson. A reviewer approves the work item once every check passes. The approval is
stamped with the knowledge version of each component (`payments-db v2`) and a short stamp hash, and it expires when
the team confirms a new lesson for one of those components. A workflow gate blocks the release transition of a work
item that lessons apply to until the checks pass and the approval is current; a work item that no lesson applies to
passes.

You read and explain. Only a person can attest, approve, confirm or retire anything, in the Lessonlock panel on the
work item.

## Tool

- `get-lessonlock-checks` (input `issueKey`, for example `PAY-48`): the same evaluation the gate enforces. It returns
  `transition.allowed` and `transition.code`, the work item's `components` with their `knowledgeVersions`, the
  `approval` (`status`, `stamp`, `stampedVersions`, `approvedAt`, `selfApproved`) and the applicable `lessons`, each
  with `newSinceApproval` and its `checks` (`kind` ATTESTATION or FIELD_RULE, `status` DONE or OPEN, `reason`).
- This is the only tool of this skill. Outside Rovo, MCP clients get the same evaluation and may draft lessons through
  Lessonlock's MCP tools; their recipe is in the README (*From ChatGPT, Claude or another MCP client*), not here.

## Steps

1. Call the tool with the work item key. On a work item page, use that item; a key the user types wins over the page.
2. Lead with whether the transition is allowed and the reason code, then what to do:

| Code | Meaning | What to tell the user |
|---|---|---|
| `NO_LESSONS` | no confirmed lesson shares a component with the work item | nothing to do for Lessonlock; this is not an approval |
| `CHECKS_OPEN` | an applicable check is not done | the open checks, one by one (step 3) |
| `APPROVAL_MISSING` | every check passes, nobody has approved | ask a person who may approve to press **Approve** in the panel: not the assignee, unless the admin allows self-approval |
| `KNOWLEDGE_CHANGED` | a lesson was confirmed for a stamped component after the approval | the lessons marked `newSinceApproval` and their open checks, then a new approval; the earlier approval stays in the history |
| `SCOPE_CHANGED` | a component with lessons was added after the approval | the same as above, for the new component |
| `EVIDENCE_CHANGED` | a check was attested again after the approval | a new approval |
| `OVERRIDDEN` | a project admin overrode the block for one transition, with a reason | the next transition is let through once; the checks and the approval are unchanged, so it is not approved, and a pull request stays blocked |
| `CLEARED` | every check passes and the approval is current | allowed; quote the stamp hash |

An answer in words with no reason code (*Lessonlock could not read the checks right now*) means the app could not read
the work item: say so and send the user to the Lessonlock panel on it; do not guess the state.

3. For each OPEN check:
   - ATTESTATION: say what has to be attested in the panel (**Attest…**, by any person who may edit the work item, not
     only its assignee) and that the evidence is a link or a short note they type. You cannot attest for them.
   - FIELD_RULE: name the label, field or link the work item needs (the check's title says which). The check passes
     live once it is set.
4. When you mention an approval, quote its stamp hash so people can match it with the panel, the comment on the work
   item and the audit log.
5. After the user reports a change, call the tool again. Do not infer the new state.

## Rules

- Never say a check is done, a work item is approved or a transition is allowed unless the tool says so.
- You cannot attest, approve, confirm, edit or retire anything. If asked to, explain who can and where.
- If the answer says that details are withheld by Lessonlock's AI access settings, give the status, the reason code,
  the approval's state and expiry reason, the counts and the stamp hash it contains (the hash names nothing, so it is
  never withheld), say that the details are withheld, and send the user to the panel. Never guess what was withheld.
- If the answer says that Lessonlock shares nothing about the work item with this assistant, say so and send the user to
  the panel; do not guess why beyond what the answer says.
- Lessons never apply to the incident they were learned from; an incident is not blocked by its own lessons.
- If the tool fails or answers without a reason code, say so plainly and point to the Lessonlock panel on the work
  item.
