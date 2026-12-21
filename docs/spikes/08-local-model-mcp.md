# Spike 08 — a local model drafts lessons through MCP (decision M, B1)

Date: 2026-11-07. Question: can a model that runs on the user's own machine draft Lessonlock lessons from an incident,
with nothing leaving Atlassian except through Atlassian's MCP server to the user's own client? This is the app's answer
to the market's ask for local or own models, without egress from the app and without a major version.

Status: **done.** Code and tests, then the live run the same day on development 5.15.0 (Results, below). The
grounding added after it (decision M, A7) was checked live with a local model on 2026-11-08 (the table *What was
checked live* in [the design record](../design/core-loop.md#what-was-checked-live)).

## What changed

- `rovo:mcp` exposes two more tools: `read-incident-postmortem` (GET) and `propose-lessons` (CREATE), the MCP
  counterparts of the agent's `get-incident-postmortem` and `draft-lessons`. They run the same code (`rovo.js`,
  `core/draft.js`) with the caller `mcp`: OPEN projects only, extractor `mcp`, every call an `AI_ACCESS` audit entry
  with client `mcp`. FILTERED projects refuse with a message that names the Rovo agent and the panel as the ways left.
- The panel shows *(drafted through an MCP client)* and, because MCP calls carry no account ID, names "an AI client
  outside Atlassian" as the proposer. The `EDIT_ISSUES` check still runs as the calling user.
- `skills/lessonlock/SKILL.md` and the README describe the flow for an MCP client.

## Live run (plan)

Environment: the development installation (tools carry the `_development` suffix) on a site where the incident's
project is OPEN; a local model served by Ollama on a CPU-only machine; an MCP client that supports Streamable HTTP
with OAuth 2.1 and dynamic client registration (spike 05 used a script on the official MCP SDK; candidates with a
local model: `ollmcp`, LibreChat, Goose, or the same SDK script with Ollama's tool calling).

1. Admin: *Expose tools to MCP-compatible apps* is on for the installation; the project of the incident is OPEN.
2. Client: connect to `https://mcp.atlassian.com/forge/<appId>`, accept the consent, list tools: expect
   `get-lessonlock-status`, `read-incident-postmortem`, `propose-lessons` (with the `_development` suffix).
3. Ask the model to draft lessons for the sample incident: it calls `read-incident-postmortem`; record the answer size,
   `secretsNote` if any, and the `next` text naming `propose-lessons`.
4. The model writes the lessons; on a yes it calls `propose-lessons`; record `proposed`, `alreadyThere`, the note.
5. Panel on the incident: the proposals as **Proposed · not verified**, *(drafted through an MCP client)*, proposer "an
   AI client outside Atlassian"; **Confirm** one as a person; the knowledge version grows.
6. Audit log: two `AI_ACCESS` entries with client `mcp`, purposes `postmortem` and `draft`, decision `SENT`;
   `LESSON_PROPOSED` with extractor `mcp`.
7. A FILTERED project: `read-incident-postmortem` refused, audit `DENIED`, the message names the agent and the panel.
8. Rovo credits on the organisation's usage page before and after (spike 05 saw 0 for Forge MCP calls).

## Client setup used for the run

A local model behind an off-the-shelf client, no code of ours on the client side. `mcp-remote` bridges stdio to
Atlassian's MCP server and runs the OAuth 2.1 flow (dynamic client registration, browser consent, tokens in
`~/.mcp-auth`); `ollmcp` is a terminal MCP client over Ollama with a confirmation prompt before every tool call.

```json
{ "mcpServers": { "lessonlock": { "command": "npx",
    "args": ["-y", "mcp-remote", "https://mcp.atlassian.com/forge/<appId>"] } } }
```

```bash
uvx ollmcp --servers-json servers.json --model qwen2.5:7b-instruct-q4_K_M
```

Prompts: "Read the postmortem of \<KEY\> with read-incident-postmortem and draft at most five one-sentence lessons; show
them and wait." then "Yes, store them with propose-lessons, one per line, with the root cause as the rationale." On a
development installation the tool names carry the `_development` suffix.

## Results (2026-11-07, development 5.15.0 on the developer site, a CPU-only machine)

Setup as above: `mcp-remote` 0.x via `npx`, `ollmcp` via `uvx`, Ollama with `qwen2.5:7b-instruct-q4_K_M` on a CPU
with 4 cores and 8 threads, without a GPU (a reply takes minutes; the tool calls themselves take under two seconds). The
OAuth consent was given in the browser (`mcp-remote` printed the URL; behind `ollmcp` its output is hidden,
so the consent was run once with `mcp-remote` alone and the tokens in `~/.mcp-auth` were reused). The consent screen
offered the sites where the tools are enabled; the developer site was chosen.

| # | Step | Result |
|---|---|---|
| 1 | Tools enabled, project OPEN | The incident's project started at FILTERED (see step 7) and was switched to OPEN on the admin page during the run. |
| 2 | Tool list | `ollmcp` showed exactly three tools: `get-lessonlock-status_development`, `read-incident-postmortem_development`, `propose-lessons_development`, "3/3 tools enabled", with a confirmation prompt before each call. |
| 3 | `read-incident-postmortem` | The model called it on its own after the user's request. Log: caller `mcp`, purpose `postmortem`, level OPEN, decision SENT, 1112 bytes, 0 comments, 0 secrets removed, 1.7 s. The client displayed the arguments and the JSON answer; `next` named `propose-lessons`. |
| 4 | `propose-lessons` | The model drafted five one-sentence lessons: the two from the postmortem's "What we will do differently" verbatim, plus three of its own (automated tests before migrations, review long-running transactions, a checklist for critical database operations); it showed them and waited for a yes. On the yes it called the tool: given 5, created 3, duplicates 2 (the two verbatim lessons already existed on the incident from earlier runs), blocked 0, 1.8 s. The model then reported the three stored lessons as proposals. |
| 5 | Panel on the incident | Three cards **Proposed · not verified**, source *PAY-4 (drafted through an MCP client)*, proposer "an AI client outside Atlassian (MCP calls name no user)", each with the model's rationale and Edit / Confirm / Reject; the two verbatim lessons were already there as confirmed lessons. The site admin then confirmed two of them and rejected the third in the panel: the audit log shows *Lesson confirmed, Knowledge version now payments-db v8*, then *v9*, then *Lesson rejected*, all by the admin. No expiry notice followed, because the change on that component had no current approval left (it had expired at v6 earlier in the day). |
| 6 | Audit log | In order: *AI client request, External AI client (MCP); incident text for drafting lessons; FILTERED; refused; 312 characters* (13:37 local), *Setting changed: Privacy level of project PAY set to OPEN* by the admin (13:41), *… OPEN; text sent; 0 comment(s); 1112 characters* (13:45), *… lessons drafted by an AI client; OPEN; proposals stored; 3 proposed, 2 already there* (13:47) and three *Lesson proposed: drafted through an MCP client* (13:47). The AI client rows say *not named by the client* in the Who column; the three Lesson proposed rows said *a former user*, since fixed to the same wording. |
| 7 | FILTERED refusal | Before the switch to OPEN, the same call on the same incident was refused: log level FILTERED, decision DENIED. The model relayed the refusal and named the two ways left, the Rovo agent and "Propose lessons from description" in the panel, and did not invent a lesson. |
| — | Invisible work items | With a key from another site, and with the example key `OPS-12` from the tool description that the model used when the user's prompt had no real key, the tool answered "not found or not visible" (log `visible: false`); the model asked for the right key. Once it tried `propose-lessons` on an invisible item; that was refused the same way, nothing stored. |
| 8 | Rovo credits | **None.** Read on 2026-11-07 at about 20:50 UTC: the developer site's organisation shows 0 credits in the last 7 days and an empty chart. The development logs show 16 MCP tool calls there over 2026-11-06 and 2026-11-07, including this spike's drafting calls (19:31–19:47 UTC). The chart did not show 2026-11-07 yet, so the firm evidence is 2026-11-06 (7 MCP calls, 0 credits) — see spike 05, question 6. |
