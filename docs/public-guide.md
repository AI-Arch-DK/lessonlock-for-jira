# Working on Lessonlock for Jira — a guide for contributors and AI assistants

This page is for a person, or an AI coding assistant, who opens this repository to read, build, test or change the
code. How to *use* the app is in the [README](../README.md); how an AI assistant helps someone install and set it up is
in [guide-for-ai-assistants.md](guide-for-ai-assistants.md). This page is about the code and the way it was built.

## What the app is

Lessonlock for Jira is an Atlassian Forge app, built for Atlassian Codegeist 2026 (category *Apps for Software
Teams*). Lessons from past incidents become required checks on the next Jira change. An approval expires when the
team learns something new, and you decide who may approve and what each AI may be told. In more detail:

1. A lesson is proposed from an incident (by rules from the postmortem's headings, by a person, from a sentence
   selected on a Confluence page, or drafted by an AI client), and **a person confirms it**. Nothing an AI drafts
   becomes a check on its own.
2. A confirmed lesson carries a check: an *attestation* (a person states it with evidence) or a *field rule* (a label
   is present, a field is not empty, a link of a given type exists), checked by the machine.
3. A reviewer approves a work item once its checks pass. The approval is stamped with each component's **knowledge
   version** and a short hash of the stamp.
4. A Jira workflow validator (*Lessonlock gate*) blocks the transition until the checks pass and the approval is
   current. Confirming a new lesson for a component raises its knowledge version and expires the earlier approvals:
   the transition is blocked again until a re-review. An expired approval is not deleted; it stays in the history as
   what the team knew then.

Those knowledge-versioned approvals are the first thing that sets the app apart. The second is **control over who may
do what, and over what AI may be told**, set by a Jira administrator and recorded in the audit log:

- **People.** The person who wrote a proposal as it stands (its last editor, or its proposer if nobody else edited
  it) does not confirm it and the assignee does not approve their own work item (one switch allows both on a
  single-user site, and marks each case in the audit log); retiring a lesson takes a project administrator; who may
  approve, send back and revoke is anyone who may edit the work item or the holders of one Jira permission; a project
  administrator's override of a block is off by default, needs a written reason and lasts one transition.
- **AI.** Every project has a **privacy level** (OPEN, FILTERED, SEALED), and an *AI access* table, adjustable per
  project, decides what each kind of AI client may be told at each level; a main switch and a daily limit sit above
  it, only a request signed by a gateway the administrator registered counts as a local model, and every AI call is in
  the audit log. No action the app gives an AI client can confirm, attest, approve or override.

The map, each rule with its setting and default, is the README's [Who may do what, and what AI may be
told](../README.md#who-may-do-what-and-what-ai-may-be-told).

A separate companion app, Lessonlock for Bitbucket, brings the same verdict to pull requests. The Jira app is complete
on its own.

## Layout

```
jira-app/                  the Forge app for Jira (manifest, source, tests); start with jira-app/README.md
  src/core/                pure logic without Forge imports, unit-tested: evaluation, extraction, drafting,
                           privacy and AI access, the secret scan, grounding, notices, audit, exports
  src/store/               Forge SQL: migrations (schema.js) and queries
  src/resolvers/           issue panel, admin page and Confluence resolvers
  src/frontend/            UI Kit: the issue panel, the status beside it, the admin page
  src/service.js           one evaluation for every surface; the gate, panel, Rovo, MCP and the companion use it
  src/gate.js              the workflow validator
  src/rovo.js              the actions behind the Rovo agent and the MCP tools
  src/companion.js         the static web trigger the Bitbucket companion asks for a reason code
  skills/                  agent skills (SKILL.md) shipped with the app
  test/                    node --test; *.adversarial.test.mjs files try to break a rule on purpose
bitbucket-app/             Lessonlock for Bitbucket: merge check, pull request card, "Merge with Lessonlock"
tools/lessonlock-gateway/  a local MCP proxy that signs a self-hosted model's calls with an Ed25519 key
docs/design/               design records; core-loop.md is the main one and ends with dated live checks
docs/spikes/               platform experiments, each with its question and its result
docs/guides/               install, set-up and day-to-day guides for administrators and teams
docs/automation/           optional Jira Automation rule templates
docs/SCOPE.md              what the judged build contains, what was deferred and why
docs/pitch/                what the app is worth (product-value.md) and how it works end to end (how-it-works.md)
PRIVACY.md, TERMS.md       the privacy policy and end-user terms
```

## Build and test

You need Node.js 24 (24.22.1 or later) and, to lint a manifest and deploy, the Forge CLI 16 or later (`npm install -g
@forge/cli`): CLI 15 rejects the `app.rovo` block of `jira-app/manifest.yml`. Each line from the repository root:

```
(cd jira-app && npm ci && npm test && npm run lint && forge lint)
(cd bitbucket-app && npm ci && npm test && npm run lint && forge lint)
(cd tools/lessonlock-gateway && npm test)
```

`npm test` runs `node --test` over `test/**/*.test.mjs`. A test marked `todo` is a known defect pinned on purpose;
it does not fail the run. CI (`.github/workflows/ci.yml`) runs the lint and the tests, not `forge lint` (run that

Many tests read the texts as well as the code: the README, the guides and the skills are checked against the labels
on the admin page, the controls in the panel and the reason codes. When you rename something on screen, the tests
tell you which text still uses the old name.

## Deploy your own copy

The `app.id` in each `manifest.yml` belongs to the authors' apps. To run your own:

1. `cd jira-app && forge register` — gives the app a new ID in your own Developer Space.
2. `forge deploy -e development`, then `forge install -e development --site <your-site>.atlassian.net --product jira`.
3. Add the *Lessonlock gate* to a workflow transition by hand in Jira's workflow editor (there is no API for it), and
   follow the README's walkthrough from there.
4. The admin page is not listed in Jira's menus: open it at `/jira/settings/apps/get-started/<appId>/<envId>` on your
   site, or from Atlassian Administration → Connected apps → the app → *View app details* → *Connections* → *Jira* →
   ⋯ → *Get Started*.
5. Optional: the companion (`bitbucket-app/`, the same steps with `--product bitbucket`), paired by public key on the
   admin page's *Bitbucket* tab; the local gateway (`tools/lessonlock-gateway/`), registered by public key the same
   way. Both are described in the README.

Things that cost money, and are off unless you turn them on: Forge LLM drafting (no free allowance, billed to the app's
developer); Rovo agent calls (Rovo credits of the site's organisation). The Forge free allowance counts every
environment and every installation of an app, and an unpaid Forge invoice eventually blocks every app of a Developer
Space.

## How changes are made

- **`main` is linear.** One branch per piece of work, a pull request, and `main` moves only by fast-forward
  (`git merge --ff-only <branch>`). No merge commits, no squash or rebase buttons on GitHub: they write the merging
  hooks refuse secrets (`scripts/hooks/secret-patterns.txt`, the same kinds as the app's own scanner) and identifiers
  commit rather than passing it, so a contributor creates one with identifiers of their own (a user name, a host
  name, an internal domain) before installing the hooks.
- **Contributions.** Issues and pull requests are welcome. Because the trunk check accepts only the project's
  identity on `main`, an accepted pull request is landed by a maintainer as commits under that identity, and the pull
  request says which commit carries it.
- **Migrations.** Never edit a migration that has been deployed (`jira-app/src/store/schema.js`); add a new one.
  Forge SQL has no transactions: one statement per call, idempotency through UNIQUE keys.
- **Versions.** Adding a scope, an egress permission or certain modules makes a **major** version that every site
  administrator must accept. `forge lint -e production --verbose` says before a deploy whether it will be major or
  minor; it is not a local check (it compares with the deployed version). The scopes are frozen at `read:jira-work`,
  `write:jira-work` and `report:personal-data` for the judged build.
- **Texts.** Everything a user sees, and every commit message, is in English. A fact about the platform is checked at
  the source (developer.atlassian.com) and dated where it is written down.

## Decisions

The design records cite decisions by letter. The working notes that held them were not published; this is what each
letter means. Dates are 2026.

| # | Decision |
|---|---|
| A | No local agent or tunnel in the judged build. |
| B | Bitbucket is a separate companion app (Jira and Bitbucket cannot share one Forge app). Its merge check is advisory on Free and Standard workspaces; the hard gate is a branch restriction where only the app may merge, plus *Merge with Lessonlock*. Pairing by an Ed25519 public key; the Jira app answers on a static web trigger with a reason code only. [Design](design/bitbucket-companion.md), [spike 06](spikes/06-companion-channel.md). |
| C | Analysis is rule-based: confirmed lessons become checks. A Rovo agent explains and may draft lessons as proposals; a person confirms. Optional drafting with Atlassian-hosted Claude through Forge LLM, off by default, never for SEALED projects. |
| D | Name *Lessonlock for Jira*; developed in a private repository and published at the submission. |
| E | Node 24 and the Forge CLI: 15 when decided, 16 or later since the manifest gained its `app.rovo` block on 2026-12-09. |
| F | No Marketplace listing before judging ends. |
| G | The Lessonlock actions are exposed as MCP tools (`rovo:mcp`) for ChatGPT, Claude and other clients. [Spike 05](spikes/05-rovo-mcp.md). |
| H | No outbound AI provider in the app: a team brings its own model through an MCP client or the signed gateway, and nothing the app asks for leaves Atlassian. The only model the app calls itself is Forge LLM, optional. [Decision material](design/ai-provider-decision.md), [Forge LLM](design/forge-llm.md). |
| I | License Apache-2.0. |
| J | Lessons have provenance and history: the source quoted verbatim, "confirmed by N incidents", *Replace* that links the new lesson to the retired one (the old one keeps applying until the replacement is confirmed), and a scan for secrets and personal data before a lesson is stored. Retiring a lesson does not expire approvals. |
| K | One Devpost submission: the Jira app; the companion is linked from the README. Jira Automation templates are an optional, no-code complement ([docs/automation](automation/README.md)). |
| L | A stamp hash on every approval; a spike on team-managed projects ([spike 07](spikes/07-team-managed.md)); a Rovo skill; the README section on what the gate checks and what it does not; drafting from incident comments for OPEN and FILTERED projects. |
| M | AI controls: drafting through MCP for OPEN projects, a site-wide AI switch, a daily cap on AI requests, the *AI usage* view, grounding of drafted lessons in the postmortem, exports of the audit log and lessons, a default privacy level. The separate switches for the Rovo agent and for MCP clients that this decision first had were replaced by the AI access table of decision P. |
| N | An MCP call may declare its model and route; Lessonlock cannot verify them, so they are shown as *declared, not verified*, and a declaration widens nothing by itself. |
| O | The person who proposed a lesson cannot confirm it, and an assignee cannot approve their own work item, unless an admin switch allows it (for a single-person site). Since 2026-12-21: the person who wrote a proposal as it stands — its last editor, or its proposer if nobody else edited it — does not confirm it, and only a project administrator retires a lesson. |
| P | AI access by privacy level, adjustable per project: what the Rovo agent, external clients, models inside the organisation and models on the user's machine may each receive. |
| Q | A signed local gateway: only a call signed by a gateway the admin registered (by its Ed25519 public key) counts as a local or internal model. It proves the call passed through that gateway, not where the hardware is. |
| R | *Propose as Lessonlock lesson* from selected text on a Confluence page; the page body is never read. [Spike 09](spikes/09-confluence.md). |
| S | Fitting into an existing Jira: a clear message when the app cannot read a work item; where lessons apply (site or project); who may approve; sub-tasks; observed gate coverage; an optional detector of transitions that bypassed the gate. [Review](design/fit-into-existing-setups.md). |
| T | A project administrator may override one gated transition with a written reason, when an admin switch allows it; never for `CHECKS_UNVERIFIABLE`. The Bitbucket companion treats an override as a block. |

The rules behind each decision, and every live check made of it, are in
[docs/design/core-loop.md](design/core-loop.md).

## Reading the history

  published; the decisions they recorded are summarised above under the same letters.
- Commit hashes cited in the documents (for example "main 1a2b3c4" in a *Verified* record) and pull request numbers
  entries of the authors' own task list; the comment beside each one says what it is about.
- "The owner" in the documents is the project's maintainer. "Development site", "demo site" and "judge's site" are
  the authors' test sites; a *Verified* record says what was checked there and when.

## Platform facts worth knowing before you change something

Checked at the source in November and December 2026; check again before relying on them.

- `jira:workflowValidator` is added to a workflow by hand. If the app is uninstalled, the rule stays in the workflow
  and every transition through it fails; reinstalling the same environment revives it.
- Uninstalling an app erases its Forge SQL database: lessons, approvals, settings and the audit log.
- Forge SQL reports a duplicate key as `error.context.debug.code === 'ER_DUP_ENTRY'`.
- Forge KVS keys may not contain braces; strip them from Bitbucket UUIDs.
- Function timeouts: 25 s for UI resolvers, 55 s for web triggers and Rovo actions, up to 900 s for async consumers.
- Rovo is not available on free developer sites; `forge site provision` gives a demo site with Rovo.
- A static web trigger keeps an app eligible for *Runs on Atlassian*; a dynamic one is egress and a major version.
- An MCP call carries no account and no client identity in its context; the tools act with the signed-in user's
  permissions.
- An app that stores account IDs must report them with `privacy.reportPersonalData` at least once every seven days
  ([docs/personal-data.md](personal-data.md)), and must never log them.
