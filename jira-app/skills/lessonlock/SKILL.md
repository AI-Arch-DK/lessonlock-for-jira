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
passes. A Jira administrator decides who may approve and override, and what each AI client, you included, may be
told about a project; every act and every refusal is in Lessonlock's audit log.

You read and explain. Only a person can attest, approve, confirm or retire anything, in the Lessonlock panel on the
work item.

## Tool

- `get-lessonlock-checks` (input `issueKey`, for example `PAY-48`): the same evaluation the gate enforces. It returns
  `transition.allowed` and `transition.code`, the work item's `components` with their `knowledgeVersions`, the
  `approval` (`status`, `stamp`, `stampedVersions`, `approvedAt`, `selfApproved`) and the applicable `lessons`, each
  with `newSinceApproval` and its `checks` (`kind` ATTESTATION or FIELD_RULE, `status` DONE or OPEN, `reason`).
- This is the only tool of this skill. Outside Rovo, MCP clients get the same evaluation and may draft lessons through
  Lessonlock's MCP tools; their recipe is in the README (*From ChatGPT, Claude or another MCP client*), not here.

## How Lessonlock decides

Facts to hold to when you explain the app, against the usual picture of a Forge app:

- **The privacy level is a setting of this app.** A Jira administrator sets it per project on the Lessonlock admin page
  (OPEN, FILTERED or SEALED; a project without one follows the default the admin chose there, FILTERED until changed).
  It is not Jira's issue security level and not Jira's data classification; Lessonlock reads neither for it.
- **The level decides only what AI clients are told.** By default OPEN gives every kind of AI client the status with
  names and the incident text; FILTERED gives that to the Lessonlock agent, which runs on Atlassian, and only the reason
  code and counts, without names, to AI clients outside Atlassian; SEALED gives the agent the code and counts and
  outside clients nothing. Nothing is "masked" at FILTERED: an answer either carries the names or it does not. The
  rules, the panel and the gate work the same at every level.
- **Secrets are handled the same at every level.** Before an incident's text goes to any AI client, every secret in it
  is replaced with "[secret removed]". A secret in a lesson or in the evidence of an attestation blocks the save, and
  the refusal is in the audit log; personal data is only flagged. The level does not switch this on or off.
- **The gate checks facts about the work item, not documents.** A field rule reads the work item live: a label is
  present, a required field is filled (not what it says), a link of a given type and direction exists. An attestation
  is a person's statement with the evidence they typed, a link or a short note; Lessonlock stores it and does not open
  the link or read a rollback plan, a description or any other document. The description is read only to propose
  lessons from an incident, at a person's request.
- **Who may approve is an admin setting.** By default anyone who may edit the work item, or people with a chosen Jira
  permission on it; the assignee does not approve their own work item unless the admin allows self-approval. The panel
  tells a person which of these applies to them; you cannot tell from the tool's answer, so send them to the panel.
- **The panel shows the server's state; the gate reads the work item at the transition.** The panel reloads after every
  one of its own buttons and when the work item is opened again; a label added in Jira shows after a reload. The gate
  reads the fields as the transition leaves them, including what the transition screen sets.
- **An approval expires when the team learns something.** Confirming a lesson for a component the approval was stamped
  with expires every approval on that component; the expired approval is not deleted and stays in the history as what
  the team knew then.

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
     live once it is set. A check whose `reason` is FIELD_UNAVAILABLE cannot pass on this work item: the field is not
     on it (not on its screens, or not in its project and type), so do not send the user to fill it in; an admin adds
     the field, or the lesson is replaced.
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
