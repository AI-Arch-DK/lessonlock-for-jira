# Spike 05 — Lessonlock actions as MCP tools (`rovo:mcp`)

Status: done on a site without Rovo, 2026-11-06 (decision G); question 4 re-run the same day with the privacy levels (below). Rovo credits read on 2026-11-07 (question 6). Code: the `rovo:mcp` module `lessonlock-mcp` in `jira-app/manifest.yml`
exposes the existing action `get-lessonlock-checks`; `jira-app/src/rovo.js` logs the payload and context key names
(never values) of every call.

## What the documentation says (checked 2026-11-06)

- [`rovo:mcp`](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/) is Preview (page
  updated 2026-10-29). Properties: `key`, `name` (≤ 30 characters), `tools` (action keys, ≤ 50). One module per app.
- Endpoint: `https://mcp.atlassian.com/forge/<appId>`. The client opens an OAuth 2.1 consent screen: the user picks a
  site (only sites where the app is installed and exposure is enabled), reviews scopes and tools, approves. Tools run
  with the user's permissions.
- An admin enables the tools per site: Atlassian Administration → Apps → Sites → *site* → Connected apps → the app →
  app details → activate the tools.
- Not documented: whether adding the module is a major version, whether Rovo must be enabled on the site, whether
  calls consume Rovo credits, whether development installations are reachable.

## Questions

| # | Question | Result |
|---|---|---|
| 1 | Does the deploy with the module need a major version or `forge install --upgrade`? | **No.** Deployed to development as 4.1.0 (minor) on 2026-11-06, still eligible for Runs on Atlassian. |
| 2 | Can the admin enable the tools on the demo site with Rovo? On a free site without Rovo? | **Yes on the developer site without Rovo** (`rovo.isEnabled()` is false there). Atlassian Administration → Apps → Sites → *site* → Connected apps → Lessonlock for Jira → TOOLS → *Expose tools to MCP-compatible apps* → **Enable tools** → confirm. One switch for all tools, no per-tool choice. Demo site with Rovo not tried. |
| 3 | Does an MCP client (Claude Code, ChatGPT) connect to a **development** installation? | **Yes.** The tool is listed as `get-lessonlock-checks_development` (the environment is a suffix). Client: a script on the official MCP SDK 1.32.2; dynamic client registration and PKCE worked; the consent screen offers only sites where the tools are enabled. |
| 4 | Does the tool return the same evaluation as the panel? Does it refuse a work item the user cannot see (project with the hidden-item permission scheme)? | **Same evaluation**: the change → `CLEARED` with `payments-db v3` and three done checks (2579 ms end to end on a cold start, 1536 ms in the function), the incident → `NO_LESSONS` (714 ms). A key that does not exist → "not found or is not visible to you" (525 ms): the `asUser` read works through MCP. The hidden-item project lives on the demo site; not tried. **Re-run 2026-11-06 with the MCP-only tool `get-lessonlock-status_development` (version 5.2.0)**, PAY-5 at each privacy level of its project: SEALED → the denied text (3.5 s cold); FILTERED → `KNOWLEDGE_CHANGED`, counts, and the note that names are withheld (1.1 s); OPEN → the full evaluation. Each call is an `AI_ACCESS` audit entry without an actor. |
| 5 | What reaches the action: payload and context keys; can an MCP call be told apart from a Rovo chat call? (Decides how SEALED projects are answered.) | Payload `issueKey`, `context`, `contextToken`; context `cloudId`, `moduleKey`, `userAccess`. A Rovo chat call (spike 02) also had `orgId`, `context.jira`, `context.agentId`, `context.accountId`. So an MCP call can be told apart by the missing `agentId` — observed, not documented. |
| 6 | Does a call consume Rovo credits (site admin's usage page before and after)? | **No for MCP; yes for the Rovo agent.** Read on 2026-11-07 at about 20:50 UTC, counted against the development logs. The developer site's organisation: 0 credits in the last 7 days and an empty chart, while it received 16 MCP tool calls (7 on 2026-11-06, 9 on 2026-11-07, six of them drafting calls). The demo organisation: 120 credits in the last 7 days, all on 2026-11-06, all under the feature *Rovo Agents*, on a day with 11 Lessonlock action calls from the agent. The chart did not show 2026-11-07 yet for either organisation (the demo's 16 agent calls of that day are missing too), so the evidence is 2026-11-06: 7 MCP calls cost 0 on the same day the agent's 120 credits were charged. |
| 7 | What does the judge have to do (admin steps, client steps) — for the README? | Admin: the switch from row 2. Client: add `https://mcp.atlassian.com/forge/<appId>` as an MCP server, accept the consent. The consent asks for **Read, Write, and Search**: the server requires its whole `scopes_supported` list, and a request for a subset (read only) is accepted on screen but fails after **Accept** with `invalid_request` (tried twice, with and without `state`). |

## Consequences

- `rovo:mcp` works without Rovo, costs nothing to add (minor version) and costs the customer no Rovo credits per call
  (question 6). It was kept: "the same Lessonlock actions in Rovo chat, ChatGPT and Claude".
- The judges' instructions must say that the MCP consent screen asks for read and write access, set by Atlassian's MCP
  server, while the Lessonlock tools only read. Keep every exposed action read-only or proposal-only.
- An MCP call carries no `agentId` and no `accountId` in the context. The design does not rely on that observation
  (2026-11-06): the Rovo agent and the MCP tools get separate actions, and the privacy level decides how much each one
  returns (SEALED: minimized for Rovo, denied for MCP) — `docs/design/core-loop.md`, "AI clients and privacy levels".
  The MCP tool is now `get-lessonlock-status`; question 4 was re-run with it (table above). On the demo site with Rovo
  the agent, asked about a work item of a SEALED project, gave the reason code and the counts, said that names are
  withheld and sent the user to the panel (2026-11-06, versions 5.0.0–5.2.0; the table *What was checked live* in
  [the design record](../design/core-loop.md#what-was-checked-live)).
