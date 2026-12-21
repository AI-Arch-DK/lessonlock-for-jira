# Spike 02 — Rovo agent, action, and `rovo.open` from the issue panel

Date: 2026-11-06. App version 3.3.0 in the development environment, installed with `forge install --demo-site` on a
demo site created by `forge site provision` (Rovo enabled). Company-managed Kanban space, one work item.
Questions 7–8 (the access check): version 4.0.0, the same site after `forge install --upgrade`.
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
| 6 | Where is the manifest reference for these modules? | Two doc pages were not reachable; the module fields were taken from the JSON schema shipped with the Forge CLI (`@forge/manifest`, `manifest-schema.json`), which is what `forge lint` validates against. Action input types: `string`, `integer`, `number`, `boolean`; at most 10 inputs; description ≤ 255 characters; agent name ≤ 30; conversation starters ≤ 85 characters each. |
| 7 | Does the action refuse work items the calling user cannot see? | **Yes.** Since 4.0.0 the action asks Jira as the user (`asUser()`, `GET /rest/api/3/issue/{key}?fields=none`, scope `read:jira-work`) and answers only on 200. In one chat on PAYM-1: "Which Lessonlock checks are still open here?" → status 200, ATTESTED, "transition to Done is allowed"; "… open on PAYM-999?" → 404, refusal; "And on PAY-1?" (a key from another site) → 404, refusal. **Hidden work item:** a new company-managed space HIDE, work item HIDE-1 attested in the panel (row in Forge SQL). Asked from PAYM-1 while the user could still browse HIDE → 200, ATTESTED. Then HIDE got a copy of the default permission scheme where Browse Projects is granted only to the `atlassian-addons-project-access` role; Jira showed the user "We can't show this space". The same question in a new chat → 404, refusal, and the action stopped before reading Forge SQL. The logs show every call, so the refusals came from the action, not from the model. The key the user typed won over the PAYM-1 page context. The access call took 214–746 ms; a whole call with the SQL read 1.1–1.3 s. |
| 8 | What is `payload.context.userAccess`? | `{ enabled: false, hasAccess: true }` on all three calls. It belongs to user-based billing (EAP): `enabled` says whether the installation uses user-based billing, `hasAccess` whether the user has access to the app ("User-based billing (EAP)", developer.atlassian.com, read 2026-11-06). It says nothing about a single work item, so it cannot replace the Jira call. |
| 9 | What does the agent cost the customer in Rovo credits? | **About 11 credits per action call** (read 2026-11-07, spike 05 question 6). On 2026-11-06 the demo organisation used 120 credits, all under *Rovo Agents*; the development logs show 11 calls of Lessonlock actions from the agent that day (8 status reads, 3 drafting calls). The figure divides the agent's whole usage that day by the action calls; credits follow the conversation, not the action. The 16 agent calls of 2026-11-07 were not on the usage chart yet when it was read. The organisation's monthly allowance is 180 000 credits, extra usage is off: the demo uses a negligible share. **Corrected by a later reading of the credits meter (2026-11-09 18:12 UTC and 2026-11-10 08:45 UTC, Atlassian Administration → Meters → Rovo credits):** the agent costs about **10 credits per message a person sends it in chat**, whether or not that message calls a Lessonlock action — four messages on 2026-11-09, one of them calling no action, cost 40 credits, and Atlassian's own usage documentation says a chat message is the billable event. The figure above divided a whole day's agent usage by the action calls of that day, so it measured the wrong unit; the caveat recorded with it then — *credits follow the conversation, not the action* — was right, and the later reading is what it predicted. The zero cost of the MCP tool calls is not contradicted by that reading and still stands. |

## Side findings

- 3.3.0 needed no scopes: the action read only the app's own Forge SQL data. The access check added `read:jira-work`;
  a new scope made 4.0.0 a major version (`--approve MAJOR_VERSION_RULE` on deploy, `forge install --upgrade` per site).
- Jira answers 404 both for a missing work item and for one the user may not see ("Returned if the issue is not found
  or the user does not have permission to view it", Jira Cloud OpenAPI v3, read 2026-11-06). The action does not
  tell the two apart, which is what we want: it must not reveal that a hidden work item exists.
- The agent rephrased the refusal as "not be visible **to me**" although the action says "to you". Harmless here, but
  the product prompt should say that visibility is the user's.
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
  Narrowed later on 2026-11-06: the agent may *draft* lessons through `draft-lessons`, stored as proposals only;
  confirming, attesting and approving stay human (see "Not covered yet").
- Every action that returns data about a work item checks visibility with a Jira call `asUser()` first and fails
  closed (done for `get-lessonlock-checks` in 4.0.0). Keep `read:jira-work` in the scope set when scopes are frozen.
- `userAccess` is not an access check for work items. Drop its logging (`shapeOf`) from the product code; it matters
  only if the app ever adopts user-based billing.
- Prefer `payload.context.jira.issueKey` when it is present and treat the `issueKey` input as a fallback for chats
  outside a work item.
- The panel keeps working without Rovo; the button appears only when `rovo.isEnabled()` is true. The panel's
  "Rovo: enabled / not enabled" line is spike-only and goes away in the product UI.

## Not covered yet

- A second account without access (the hidden-item test used one admin account and a permission scheme instead), and
  issue security levels inside an otherwise visible space. Both should end in the same 404.
- The panel on a site without Rovo (expect "not enabled" and no button) — part of the judge's-view install test.
- Actions that write (`actionVerb: CREATE/UPDATE`). `draft-lessons` (CREATE) was implemented on 2026-11-06
  (`jira-app/src/rovo.js`, `jira-app/src/core/draft.js`; rules in `docs/design/core-loop.md`, "Drafting lessons with
  an AI client"): the agent stores what it drafted as PROPOSED lessons on the incident, a person confirms. Run live on the demo site
  the same day, on version 5.4.0 (the table *What was checked live* in
  [the design record](../design/core-loop.md#what-was-checked-live)): Rovo does ask the user to confirm a CREATE action
  before it runs (a "Please review" card with the inputs and *Confirm selected* / *Cancel*); the inputs arrive as
  `payload.issueKey`, `payload.lessons`, `payload.rationale` next to the same `context` as a GET action.
