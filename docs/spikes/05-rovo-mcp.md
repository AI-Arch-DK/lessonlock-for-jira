# Spike 05 — Lessonlock actions as MCP tools (`rovo:mcp`)

Status: in progress, 2026-11-06 (decision G). Code: the `rovo:mcp` module `lessonlock-mcp` in `jira-app/manifest.yml`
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
| 2 | Can the admin enable the tools on the demo site with Rovo? On a free site without Rovo? | |
| 3 | Does an MCP client (Claude Code, ChatGPT) connect to a **development** installation? | |
| 4 | Does the tool return the same evaluation as the panel? Does it refuse a work item the user cannot see (project with the hidden-item permission scheme)? | |
| 5 | What reaches the action: payload and context keys; can an MCP call be told apart from a Rovo chat call? (Decides how SEALED projects are answered.) | |
| 6 | Does a call consume Rovo credits (site admin's usage page before and after)? | |
| 7 | What does the judge have to do (admin steps, client steps) — for the README? | |
