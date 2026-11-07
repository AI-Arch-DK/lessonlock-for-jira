# Spike 08 — a local model drafts lessons through MCP (decision M, B1)

Date: 2026-11-07. Question: can a model that runs on the user's own machine draft Lessonlock lessons from an incident,
with nothing leaving Atlassian except through Atlassian's MCP server to the user's own client? This is the app's answer
to the market's ask for local or own models, without egress from the app and without a major version.

Status: **code and tests done on the branch; live run pending** (needs a development deploy and the owner's local
model).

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

Prompts: "Read the postmortem of <KEY> with read-incident-postmortem and draft at most five one-sentence lessons; show
them and wait." then "Yes, store them with propose-lessons, one per line, with the root cause as the rationale." On a
development installation the tool names carry the `_development` suffix.

## Results

Pending.
