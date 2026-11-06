# Spike 02 — Rovo agent, action, and `rovo.open` from the issue panel

Date: 2026-11-06. App version 3.3.0 in the development environment, installed with `forge install --demo-site` on a
demo site created by `forge site provision` (Rovo enabled). Company-managed Kanban space, one work item.
Code: `jira-app/src/rovo.js`, the `rovo:agent` and `action` modules in `jira-app/manifest.yml`, and the
"Ask Lessonlock in Rovo" button in `jira-app/src/frontend/index.jsx`.

## Questions and results

| # | Question | Result |
|---|---|---|
| 1 | Does a Forge `rovo:agent` show up in Rovo? | **Yes**, right after deploy and install, with no extra admin step. The agent picker lists "Lessonlock" with our description and both conversation starters; Rovo adds "Tell me about yourself" by itself. |
| 2 | Does the agent call a Forge action and use its result? | **Yes.** Asked "Which Lessonlock checks are still open here?" on a work item, it called `get-lessonlock-checks` and answered "1 check still open … blocked by the Lessonlock gate". After **Attest** in the panel, the same question gave "ATTESTED (at …) … the transition to Done is allowed". It did not invent state. |
| 3 | What does the action handler receive? | `payload` keys: `issueKey` (the input, filled by the agent from the page), `context`, `orgId`, `contextToken`. `payload.context` keys: `jira`, `agentId`, `accountId`, `cloudId`, `moduleKey`, `userAccess`. `payload.context.jira` keys: `url`, `resourceType`, `issueKey`, `issueId`, `issueType`, `issueTypeId`, `projectName`, `projectKey`, `projectId`. Only the keys were logged, not the values. |
| 4 | How long does the action take? | 601 ms and 620 ms, one Forge SQL read included. Well below the 55 s action limit. |
| 5 | Do `rovo.isEnabled()` and `rovo.open()` work from a UI Kit `jira:issuePanel`? | **Yes**, with `@forge/bridge` 7.2.1. `isEnabled()` returned `true` on the demo site. `rovo.open({ type: 'forge', agentKey: 'lessonlock-agent', agentName: 'Lessonlock', prompt })` opened the Rovo side panel on our agent with the prompt already sent, and the work item as context. `agentKey` is the manifest module key, not an ARI. |

## Side findings

- No new scopes were needed: the action reads only the app's own Forge SQL data.
- The new issue view hides app panels behind the app icon under the work item title (menu: "Lessonlock", "Add apps").
  The judges' instructions must say this.
- Rovo also offers its own follow-up questions under each answer ("What closed the Lessonlock check?", "Is PAYM-1 ready
  to deploy?"). We do not control them; the agent prompt must keep answers grounded in the action.
- The CLI hit `ECONNRESET`, `fetch failed` and "Command failed due to validation error" several times during deploy.
  Re-running the unchanged deploy succeeded, and the log of the successful run had no warnings, so these are treated
  as connection problems. The exact cause of the "validation error" was not found.
- `forge site provision` keeps provisioning on the server when the CLI loses its connection; re-running it shows the
  existing site. The demo site expires one day after judging ends — do not rely on it after that.

## Consequences for the build

- Keep the agent read-only. Attestation stays a human action in the panel (decision C: AI proposes, a human confirms).
- **Before the judged build:** the action must check that the calling user can see the work item. It currently answers
  for any key the agent passes. Candidates: `payload.context.userAccess` (contents not inspected yet) or a Jira REST
  call `asUser()` — the latter needs a scope, so decide before scopes are frozen.
- Prefer `payload.context.jira.issueKey` when it is present and treat the `issueKey` input as a fallback for chats
  outside a work item.
- The panel keeps working without Rovo; the button appears only when `rovo.isEnabled()` is true. The panel's
  "Rovo: enabled / not enabled" line is spike-only and goes away in the product UI.

## Not covered yet

- What `userAccess` contains, and the action called for a work item the user cannot see.
- The panel on a site without Rovo (expect "not enabled" and no button) — part of the judge's-view install test.
- Actions that write (`actionVerb: CREATE/UPDATE`), e.g. drafting a lesson for human confirmation.
