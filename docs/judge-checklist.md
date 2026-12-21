# Checking that Lessonlock works: a checklist for judges and their AI assistants

You may use this list while you test Lessonlock, alone or with an AI assistant; you do not have to. It does not
replace the README: each part points to the README section with the full steps, and where the two differ the README
is the reference. What the list adds is the order, the time each part takes, what each part needs, and the sign that
it worked. Every sign below was seen on 2026-12-21, when we ran each part on our own sites: on the production version
4.5.0, and, for what version 4.6.0 changed the same day (sending back an expired approval, retiring a lesson), on the
4.6.0 code; the one exception is named in part 8.

An AI assistant helping you may read this list and the README to tell you what to press next, and, with Lessonlock's
MCP tools, check where you are (part 7). It does not press for you what is yours to press — installing, accepting a
consent screen or an agreement, adding the gate to a workflow, confirming a lesson, attesting, approving: the
boundary is in [the guide for AI assistants](guide-for-ai-assistants.md).

## What each part needs

| Part | Minutes | Needs |
|---|---|---|
| 1. Install and open the admin page | 5 | a Jira Cloud site where you are a Jira administrator |
| 2. The core loop | 15–25 | a company-managed project (part 2 creates one) |
| 3. What the administrator sees | 5 | part 2 |
| 4. Evidence, scope and sending back | 10 | part 2 |
| 5. Who may do what | 5, and 5 more with a second person | for the second half, a second Atlassian account that is a Jira user of your site |
| 6. With Rovo | 5 | a site with Rovo; each message to the agent uses Rovo credits of your site |
| 7. From an MCP client | 10 | an MCP client; a site administrator to switch the app's tools on |
| 8. The Bitbucket companion | 15 | a Bitbucket workspace where you are an administrator |
| 9. From a Confluence page | 5 | Confluence on the same site |

Parts 1–5 need no Rovo, no AI and no product other than Jira. Parts 6–9 are optional and independent of each other.

## 1. Install and open the admin page — README steps 1–2

- [ ] Open the installation link → **Get app** → your site → **Install**. **Sign:** *Installation successful*. The
  dialog may go on saying *Installing…* when the app is already there; after two minutes, go on.
- [ ] Open the admin page by its address (README step 2). **Sign:** six tabs — *Get started*, *Settings*,
  *Bitbucket*, *Audit log*, *AI usage*, *Lesson map*. *Lessonlock could not load* in the first minute after the
  install means the database is still being created: wait and reload.

Traps: the site picker lists only the sites where the account signed in to the installation page is an
administrator; if yours is missing, open the link in a private window with the account that administers your site.

## 2. The core loop — README steps 3–10

- [ ] **A company-managed space with a component** (step 3). On a site with only Jira Service Management, Jira first
  asks you to accept the Atlassian Customer Agreement to add Jira Software and sets up a team-managed first project
  for about two to three minutes; then create the company-managed space.
- [ ] **The gate on the transition to Done** (step 4). **Sign:** *Workflow updated*.
- [ ] **Testing alone:** the self-confirmation switch (step 5). **Sign:** *Self-confirmation and self-approval are
  allowed.*
- [ ] **Sample data** (step 6). **Sign:** an incident and a change labelled `lessonlock-sample`; the checklist step
  turns *Done*.
- [ ] **Two lessons** (step 7): panel on the incident → **Propose lessons from description** → **Confirm** both.
  **Sign:** *Lesson confirmed. Knowledge versions now: payments-db v2.* The panel's ⋯ menu now offers *Hide from all
  work items*.
- [ ] **The gate blocks, then clears** (step 8). Moving the change to Done is refused with
  *Lessonlock: CHECKS_OPEN …*; after the label and two attestations, **Approve**. **Sign:** *Ready: every check passes
  and the approval is current*, `CLEARED`, a stamp hash and the lozenge *Current*.
- [ ] **The approval expires** (step 9): confirm a third lesson on the incident, then reload the change. **Sign:**
  *Blocked: the approval expired — the team learned something new*, `KNOWLEDGE_CHANGED (payments-db v2 → v3, stamp …)`,
  the new lesson marked *New since approval*, and a comment on the change that names the same stamp. Attest the new
  check, **Approve again**, move to Done: allowed.
- [ ] **The audit log** (step 10): the whole chain, from *Sample data loaded* to the second *Work item approved*.

Traps: the refusal is a notice at the bottom left titled *Transition failed* on one site and *We couldn't move your
work item* on another, and before it the status may show *Done* for two or three seconds; read the status after the
notice. Type only into a field that is open for typing: with nothing focused, letters are Jira's keyboard shortcuts.

## 3. What the administrator sees — README step 10 and *More to try*

- [ ] *Get started* → **Where the gate has been seen**. **Sign:** your project reads *Gate seen*, with
  *Backlog → Done: … runs, last … (CLEARED, …)*.
- [ ] *Audit log* → **Export** → *Audit log as CSV*, then *Lessons as JSON*. **Sign:** *Exported … entries from the
  last 30 days, complete.* and *Exported 3 lessons, complete.*; people appear as roles (*a person*, *the app*), never
  as accounts.
- [ ] **Lesson map**. **Sign:** your component with 3 confirmed lessons at `v3`, the incident behind them and the
  approvals as they stand now. An approval that expired and was approved again counts as ended, not as expired; the
  page explains why.

## 4. Evidence, scope and sending back — README *More to try*

- [ ] **Evidence:** move the approved change out of Done, **Withdraw** an attestation and **Attest…** it again.
  **Sign:** *Blocked: the approval expired — evidence changed*, `EVIDENCE_CHANGED`, and Done is refused with it.
- [ ] **Send back:** while the approval is not current, **Send back…** with a reason of ten characters or more; the box
  *Propose this as a lesson …* is ticked by default. **Sign:** *Sent back. The reason is proposed as a lesson below.
  The expired approval has ended.*, and the approval line reads *Not approved yet.* Reject the proposal to keep the
  sample as it is, then **Approve** and move to Done.
- [ ] **Scope:** give the approved change a second component that has a confirmed lesson. **Sign:** *Blocked: the
  approval expired — the components changed*, `SCOPE_CHANGED`, and Done is refused. Removing the component brings
  back `CLEARED`, because the approval covered the first component.

## 5. Who may do what — README *With a second person*

- [ ] Assign the approved change to yourself and reload it. **Sign:** **Approve**, **Revoke approval** and
  **Send back…** disabled, with *You are the assignee, so another person revokes this approval.* Unassign it.
- [ ] **Retire needs a project administrator.** Before you make yourself one (README *With a second person*, step 1),
  look at a confirmed lesson on the incident. **Sign:** **Retire** disabled, with *Only a person who administers this
  project (Administer Projects) can retire a lesson. You can still propose a replacement with Replace.* On a new site
  the project's *Administrators* role is often empty, its lead and the site's administrator included. Do not retire
  the sample's lessons: the steps after this one use them.
- [ ] **Override** (needs *Administer projects* on the project; Settings → *Allow project admins to override a
  block*): **Revoke approval** → **Override this block…**; **Override once** stays disabled until the reason has ten
  characters. **Sign:** *Passes once: a project admin overrode the block*, `OVERRIDDEN`. The next move to Done passes;
  reloaded, the panel is back to `APPROVAL_MISSING`; the audit log has *Block overridden* and *Override used*.
- [ ] **With a second person:** on a lesson you proposed, their **Confirm** is enabled and yours reads *You proposed
  this lesson, so another person confirms it.* With *Who may approve and send back* set to *People with Administer
  projects on the work item*, their buttons are disabled with *On this site only people with the Jira permission
  Administer projects on the work item may approve it, send it back or revoke its approval (a Lessonlock admin
  setting).*
- [ ] Put the settings back as README step 9 of *With a second person* says.

## 6. With Rovo — README *With Rovo*

- [ ] **Ask Rovo**, then check the agent's name at the top of the chat: it should read *Lessonlock* (press it →
  *Switch to another agent* → *Lessonlock* if it does not).
- [ ] *"Why is … blocked, and what is left to do?"* with your change's key. **Sign:** the reason code and the open
  checks by name at `FILTERED` (the default); at `SEALED`, the code, the stamp and counts only.
- [ ] On the sample incident, *"Draft lessons from this incident"*, then yes, then **Confirm selected** on Rovo's
  *Please review* card. **Sign:** in the panel, *Proposed · not verified*, *drafted by the Lessonlock agent in Rovo,
  Atlassian-hosted model*, *Found in the postmortem: "…"*, and your **Confirm** disabled, because asking the agent
  makes you the proposer. A lesson already confirmed from another incident is proposed again here; reject it.
- [ ] As a Jira administrator, *"What is still missing in my Lessonlock setup?"*. **Sign:** an answer from the setup
  status (the gate per project, the switches, the privacy levels); nothing on the site changes.
- [ ] *Audit log*: one *AI client request* entry per answer, saying what was sent.

## 7. From an MCP client — README *From ChatGPT, Claude or another MCP client*

- [ ] Site administrator: the app's details → **Details** → *Tools: Expose tools to MCP-compatible apps* → **Enable
  tools**.
- [ ] In the client, add `https://mcp.atlassian.com/forge/ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6` and sign in. **Sign:**
  a consent screen that names *Lessonlock for Jira* and asks for *Read, Write, and Search*; choose your site, **Accept**.
  With `mcp-remote`, use the pinned command with the header from the README.
- [ ] List the tools and call `get-lessonlock-status` for your change. **Sign:** four tools; an answer with the reason
  code, the approval's status and stamp, and counts.
- [ ] Settings → switch off *AI assistants may use Lessonlock* and call again. **Sign:** *AI assistants are disabled by
  the Jira administrator.* *AI usage* counts one more request as denied. Switch it back on.

Traps: if `mcp-remote` says *Another instance is running the sign-in for this server*, an earlier `mcp-remote` still
holds its callback port; stop it, or give a free port after the URL (`… ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6 21499
--header …`).

For an AI assistant with these tools: `get-lessonlock-setup-status` (Jira administrators only) shows where the person
is in the *Get started* checklist, and `get-lessonlock-status` shows the code each sign in part 2 expects. Compare the
two with the signs above before saying a step worked.

## 8. The Bitbucket companion — README *With Bitbucket*

- [ ] Install the companion by its own link (step 1 there), then pair it by public key (step 2). **Sign:** both pages
  show the same fingerprint, and **Test connection** reads *connected: Jira accepted this companion's key.* (A new
  pairing was last run on 2026-12-09; on 2026-12-21 we tested an existing one.)
- [ ] **Dry run** on a repository with open pull requests. **Sign:** one row per pull request with what the check
  would say and the work item's reason code.
- [ ] Enable custom merge checks and add *Lessonlock clearance*; open a pull request whose title names your change.
  **Sign:** the check's message and the *Lessonlock* card carry the same code (`CLEARED`, or the block's code), and
  never a lesson or component name.
- [ ] **Merge with Lessonlock** in the pull request's ⋯ menu. **Sign:** for a blocked work item the button stays
  disabled; for a cleared one, *Merged (merge_commit). Reload the page.*, and the activity reads *Lessonlock for
  Bitbucket Merged the pull request*.

## 9. From a Confluence page — README *From a Confluence postmortem*

- [ ] Connect Confluence (the app's details → **Connections** → the row *Confluence* → **Connect**).
- [ ] On a postmortem page, select a sentence of ordinary text → ⋯ in the selection toolbar → **Propose as Lessonlock
  lesson** → the incident's key → **Find** → **Propose lesson**. **Sign:** *Proposed on …*.
- [ ] In Jira, on that incident. **Sign:** *Proposed · not verified*, *quoted from a Confluence page in space …*,
  *Open the page in Confluence*, and the sentence word for word.

## If a sign does not appear

The README's notes beside each step say which differences are expected (a menu that moved, a slower database on a new
installation), and the guide [Install Lessonlock for Jira](guides/install.md#if-something-is-wrong) has a table of
what you may see and what it means. A missing panel, and a transition refused with *Lessonlock cannot see … as an
app*, are explained in the two paragraphs after the README's *More to try*.
