# Lessonlock for Jira — how it works

How the app works; every claim is backed by the code or a dated live check. Mechanics only. Sources: [the design
record](../design/core-loop.md), [Fitting into an existing Jira](../design/fit-into-existing-setups.md), [the
Bitbucket companion](../design/bitbucket-companion.md), the spikes, the [README](../../README.md), the manifest and
the unit tests. Where the record says "unit tests only", so does this document.

---

## The four objects

| Object | What it is |
|---|---|
| **Lesson** | A statement learned from an incident, scoped to one or more Jira **components**. States: `PROPOSED → CONFIRMED → RETIRED`, or `PROPOSED → REJECTED`. Carries provenance: the work item it came from, the field, who proposed it, how (rules, by hand, the Rovo agent, an MCP client, a Confluence selection) and — where it could be located in the incident's text — the sentence it came from, word for word. |
| **Check** | A condition a confirmed lesson puts on every work item sharing one of its components. Two kinds: an **attestation** (a person states it is done and types evidence) and a **field rule** (a label is present, a field is not empty, or a link of a given type and direction to a work item of a given type exists), read live from Jira on every evaluation. |
| **Knowledge version** | Per component: the number of lessons ever confirmed for it, shown as `payments-db v3`. It only grows — retiring a lesson does not lower it. |
| **Clearance (approval)** | A reviewer's approval of one work item, stamped with the components and their knowledge versions, the IDs of the lessons that applied and the IDs of the active attestations. Approvals are never deleted: a new one supersedes the one in force, a revocation ends it, and both stay in the
history. |

Components are matched by **name**, normalised (trim, single spaces, lower case), because an incident and the change
it teaches usually live in different projects and every project has its own component IDs. One consequence, stated in
the README: a lesson for `backend` applies to every `backend` work item on the site, and renaming a component in Jira
detaches it from its lessons. An administrator can narrow this to *only in the project of the incident a lesson came
from*.

## The loop, step by step

### 1. An incident produces proposals

Jira shows an app's issue panel only where someone added it, so the first step on a work item is to add the Lessonlock
panel from the apps icon under the title; a Jira administrator can give it to a whole project at once from the panel's
own ⋯ menu (*Show for all work items*, which we measured reaching work items that already existed in that project).
This is Jira's behaviour, not ours, and the walkthrough says so.

On a work item that looks like an incident (by default its type or a label contains *incident*, *postmortem*,
*post-mortem* or *post-incident*; an administrator may instead list the site's own incident types and labels), the
panel reads the description as the calling user and looks for postmortem sections: *Lessons learned*, *What we will
do differently*, *Action items*, *Follow-ups*, *Prevention* become one proposed lesson per list item, and *Root
cause* / *Contributing factors* become the rationale of each. A section is a real heading or a paragraph whose whole
text is one of those names, and a paragraph such as *Lessons: always set lock_timeout* counts too — one marker line
is the whole requirement, and a description without one is answered with *No lesson sections found in the
description*, nothing stored. Each proposal gets an attestation check with the lesson's own statement, plus a label
rule when the statement names a label. The incident's components become the proposed scope.

Further paths can propose a lesson, and all of them land in the same `PROPOSED` state:

- a person writing one by hand in the panel;
- the **Lessonlock agent in Rovo**, which reads the incident's description and comments through the app and hands
  back the lessons it wrote (its prompt asks for at most five one-sentence lessons; the app stores at most ten per
  call, of at most 2000 characters each);
- an **MCP client** — ChatGPT, Claude, or a model on the user's own machine — through the same two steps and the same
  limits;
- a reviewer's **Send back…** reason, offered as a proposal for the work item's components when the reviewer may edit
  the work item, and **Replace…**,
  which proposes new wording for a confirmed lesson;
- a sentence **selected on a Confluence page** (optional app connection): the selection becomes the lesson's quote
  and the page its source. No AI is involved on this path, and the page body is never read — only the selection, the
  content ID, type and space key, which the module gives the server directly. (Note on the record: the spike for this
  path ran on a separate throwaway Forge app; the module inside Lessonlock itself ran live on the development site on
  2026-11-21 — a selection proposed on an incident and audited, a selection too short and one of invisible characters
  refused — and a selection was proposed on an incident on the production build on 2026-12-16. Also, while Confluence is connected, Atlassian's external
  MCP endpoint may refuse the app's tools until they are switched off and on again — an Atlassian-side issue the
  README documents.)

Before anything is stored, the text is scanned by rules of our own — 23 for secrets and 5 for personal data: a
key, token, private key block, JWT,
bearer token, license key, password-in-URL, assigned password or payment card number **refuses** the save and is
audited as `LESSON_BLOCKED` without the value; personal data (email addresses outside the documentation domains,
phone numbers, account IDs, SSNs, IBANs) does not block but is flagged on the lesson for the person who confirms it.
The same scan runs on attestation evidence, on a send-back reason and on an override reason, because all of those are
shown and kept. Every rule has a unit test with a value it must find and one it must leave alone, and every rule runs
in time linear in the text, so 80 KB of adversarial input scans in milliseconds rather than seconds. It is a guard
against the common accident — a key pasted into a postmortem — not a data-loss-prevention system.

### 2. A person confirms — and only then is there a check

Nothing becomes a check while a lesson is `PROPOSED`, whatever proposed it. Confirmation needs at least one component
and at least one check, and the person who wrote the proposal as it stands cannot confirm it — the one who edited it
last or, if nobody else edited it, the one who proposed it — as an assignee does not approve their own work item.
After B edits A's proposal, A may confirm it and B may not, so two people have read the text that is confirmed. Who
edited last is read from the audit log; an edit whose audit entry could not be written leaves the proposal
unconfirmable until it is edited again. A confirmation names the revision of the proposal the panel showed, and an
edit saved since is refused rather than confirmed with it. A single admin switch (off by default) lets one person
confirm their own proposal and approve their own work item on a single-user site, and every self-confirmation is
marked in the audit log. A proposal with no known proposer (an MCP call names no user) may be confirmed by anyone who
may edit the incident except the person who edited it last. Retiring a lesson takes *Administer Projects* on the
project of its incident, asked of Jira as the person; anyone else proposes a replacement, which another person
confirms.

Confirming raises the component's knowledge version and makes the lesson immutable. To change it, **Replace…**
proposes new wording linked to the old lesson; the old one keeps applying until the replacement is confirmed, and
confirming the replacement retires it in the second statement — and if that statement fails, both lessons apply,
which is stricter, never looser. The panel then shows *Previously: "…", retired \<date\>*.

On a work item that is not an incident, proposals for its components appear as a **hint** only — *2 proposed lessons
for payments-db await confirmation* — with the note that they are not checks and do not block. The gate, the reason
codes, the stamp, the expiry job and the answers to AI clients never read proposals; a unit test guards that.

### 3. The checks appear on every change that shares a component

Checks that apply to a work item are the checks of confirmed lessons sharing a component with it, **except** lessons
learned from that very work item: the incident a lesson came from is not blocked by it. An incident that a person
later linked to the same lesson is checked against it, which is what linking it means. With no applicable checks the
gate
passes with `NO_LESSONS` — unrelated work is never blocked.

Attestations are done by any person who may edit the work item, not only the assignee, with evidence they type; an
attestation can be withdrawn the same way, and who did it and when is recorded both times. Field and link rules are
read live from Jira on every evaluation, so nothing is cached into being true. One asymmetry is worth knowing: the
gate reads links as the app and sees them all, while the panel reads as the person and Jira hides links to work items
they cannot see, so the panel may show a link check open that the gate counts as done.

### 4. The gate on the transition

A `jira:workflowValidator` named *Lessonlock gate* — an Atlassian **Preview** module, enabled for company-managed
projects by default — is added by a Jira administrator to the transition that ships a change. It re-evaluates
everything live, as the app (a transition carries no user), and reads the work item **as the transition will leave
it**: a field, label, component or link set on the transition screen counts. Jira does not pass every screen field to
a validator: by Atlassian's documentation of the event, Summary, Due date and Environment, and JSM's Affected
services and Approver groups, are not in it, and there the stored value counts — we have not tried those fields live,
and the one thing we did find live is that Jira sends the changed fields at the top of the event rather than inside
`transition` as the documentation says. The gate, the panel, the Rovo agent, the MCP tool, the Bitbucket companion
and the expiry job all call the same `evaluateItem`, so there is one rule and they cannot differ in their logic.
They can still see different data: each reads as whoever asked, and Jira shows a person only what that person may
see. Links are where this shows — the gate reads as the app and sees them all, so the panel can report a link check
open that the gate counts as done.

First match wins:

| Order | Condition | Result | Code |
|---|---|---|---|
| 1 | No applicable checks (or a sub-task the admin left ungated) | allowed | `NO_LESSONS` |
| 2 | A lesson applies that is not in the approval's stamp, on a component already stamped | blocked | `KNOWLEDGE_CHANGED` |
| 3 | The same, but the lesson's components were all added after the approval | blocked | `SCOPE_CHANGED` |
| 4 | An applicable check is not done | blocked | `CHECKS_OPEN` |
| 5 | No approval | blocked | `APPROVAL_MISSING` |
| 6 | An active attestation is not in the stamp (re-attested after the approval) | blocked | `EVIDENCE_CHANGED` |
| 7 | Otherwise | allowed | `CLEARED` |
| 8 | A block from 2–6 with a standing project-admin override | allowed once | `OVERRIDDEN` |
| — | The data could not be read, or Jira refused the app's own read | blocked | `CHECKS_UNVERIFIABLE` |

Expiry (2–3) is reported before open checks because it is the cause: the new lesson's check is open *because* the
lesson is new. Expiry compares lesson IDs, not version numbers, so the panel can list exactly which checks are new
since the approval; the versions in the stamp are for people to read. `CHECKS_UNVERIFIABLE` is the fail-closed
answer, and the same discipline runs deeper: an unknown check kind or an unknown rule type blocks rather than
passing silently. Where the gate's own tables are missing — a fresh installation while its database is still being
created — it blocks too; tables added by later migrations are read behind a schema check and deliberately never stop
the gate, which is why a minor deploy does not interrupt it.

### 5. The approval and its stamp

A reviewer approves once every applicable check passes. Who may approve is an admin setting: anyone who may edit the
work item (the default), or only people holding one chosen Jira permission on it — *Resolve issues*, *Close issues*,
*Transition issues* or *Administer projects*, checked as that person through `mypermissions`; a stored choice that
cannot be read falls back to *Administer projects*, the narrower option. The assignee does not approve their own work
item unless self-approval is allowed. The same rule decides who may revoke an approval.

The stamp is hashed: SHA-256 of its canonical JSON (keys sorted at every level, arrays in stored order, no
whitespace), first 12 hex digits. It is not a stored field of the approval: it is computed when needed, and it
appears only in the texts that quote it — the panel, the gate message, the expiry comment, the audit log and the
answers to AI clients — so a reader can match any of them to one stored approval and recompute the hash from it.
Two approvals of an unchanged set of components, lessons and attestations give the same hash — seen
live: an approval revoked and given again at 21:00:57 UTC on 2026-11-08 carried the same stamp `8d6e9d478496`.

A reviewer who would rather not approve presses **Send back…** with a reason of 10–2000 characters. The reason stays
in the panel until the next approval, is posted as that reviewer's own comment (internal in a service project), and —
unless they untick it, or may not edit the work item — becomes a proposed lesson for the work item's components,
which another person confirms. A send-back on a work item whose approval has expired ends that approval, so retiring
the lesson that expired it cannot make it current again; a current approval is revoked first. The gate does not read
send-backs.

### 6. The approval expires because the team learned something

Confirming a lesson pushes a job onto a queue; the panel answers at once. The job:

1. loads the lesson and stops unless it is still `CONFIRMED`;
2. selects active approvals whose stamp names one of the lesson's components, newest first, at most 500;
3. evaluates each work item with the same `evaluateItem` the gate uses, and comments only when the work item is not
   done, that approval is still the active one, its status is `EXPIRED` with `KNOWLEDGE_CHANGED`, and the confirmed
   lesson is among the lessons new since the approval;
4. claims the notice (primary key = approval ID, so one comment per approval), comments as the app, and writes
   `CLEARANCE_EXPIRED` to the audit log with no actor.

The comment repeats the gate's message, names the expired approval by its stamp hash and lists the new lessons with
their checks; it names no incident and no person. Where the privacy level of the answer about the work item is
`SEALED`, or cannot be read, it names no lesson and no check either: only the component with its version change and
the stamp, and the panel to look in. A second lesson confirmed before the re-review does not comment
again — the panel already lists every new lesson.

The notice is for people. The gate never reads it: a lost or late comment changes nothing at the gate, and an
approval past its knowledge version is blocked whether or not the comment arrived. One confirmation can expire many
approvals at once. An optional Jira Automation rule (no code, one import) reacts to that comment by labelling the
work item and mentioning the assignee; a unit test keeps the rule's trigger text and the gate's message in step, so
changing the message fails the tests rather than silently breaking the rule.

Retiring a lesson **does not** expire approvals: it removes a check, and an approval given under the stricter rule is
still sound. A wrong lesson is not retired but replaced, and the replacement's confirmation expires approvals by
itself.

### 7. Re-review, and the history

The panel shows the approval as **Expired** with its stamp and the reason, marks each lesson **New since approval**,
and the work item is blocked again until the new checks are satisfied and someone approves again. The old approval is
not deleted: it remains in the history as what the team knew then. The panel shows the approval that stands: once
someone approves again it shows the new one, and the earlier one stays in the comment the expiry posted, in the audit
log and in the Lesson map's counts (seen on a demo site on 2026-12-15).

## The override, for the cases a gate cannot foresee

With the admin switch *Overrides by project admins* on (off by default), a person with *Administer Projects* on the
work item's project may let one work item through **one** gated transition with a written reason (10–2000 characters,
scanned for secrets). It covers the five blocks that stand when it is granted, never `CHECKS_UNVERIFIABLE`. It lasts
24 hours, is used up by the
gate on the first transition it lets through (one conditional update, so a race lets exactly one through — covered by
unit tests against the store's contract, not exercised live). It is used up when the gate lets the transition
through, so if another validator or a condition then refuses the same transition, the override is spent and a new one
is needed. It is **void as soon as a lesson is confirmed** for one
of the work item's components: an override expires for the same reason an approval does. The reason is posted as the
administrator's own comment and kept verbatim in the audit log (`OVERRIDE_GRANTED`, `OVERRIDE_USED`,
`OVERRIDE_REVOKED`). It marks no check done, and the Bitbucket companion treats an overridden block as a block: the
override covers the Jira transition only.

## Where AI sits, and where it does not

Nothing the app asks for leaves Atlassian: its manifest declares three Jira scopes (`read:jira-work`,
`write:jira-work`, `report:personal-data`) and no external permissions. AI mostly enters as a client the customer
already has. The one model the app calls itself runs on Atlassian's own platform: **Draft with Forge LLM**
(off by default, OPEN and FILTERED projects only, never SEALED) asks Atlassian-hosted Claude Haiku 4.5 — Sonnet 4.6
only when the platform says Haiku is unavailable — for drafts that arrive as proposals like any other, with secrets
replaced before the text leaves the app, each call against both daily limits and in the audit log with its tokens,
and the bill to this app's developer. It is the `llm` module that makes the version carrying it a major one.

Seven actions exist, and none of them confirms, attests, approves or edits a lesson:

| Action | Reached by | Returns |
|---|---|---|
| `get-lessonlock-checks` | the Rovo agent | the evaluation of a work item |
| `get-lessonlock-status` | MCP clients | the evaluation of a work item |
| `get-incident-postmortem` | the Rovo agent | the incident's description and comments as text, for drafting |
| `draft-lessons` | the Rovo agent | the lessons it wrote, stored as proposals |
| `read-incident-postmortem` | MCP clients | the incident's text, for drafting |
| `propose-lessons` | MCP clients | the lessons the client wrote, stored as proposals |
| `get-lessonlock-setup-status` | the Rovo agent, a skill and MCP clients | what the site is set up with and what is missing, to a **Jira administrator** only — read-only, no account IDs and no work item or lesson text; anyone else gets `NOT_ADMIN`. The app cannot tell the agent from an MCP client, so it needs both rows of the AI access table on, and it takes a slot of the daily limit |

- The incident text an AI client receives has every secret **the scan recognises** replaced before it leaves the
  app (a password with no word marking it as one is not found, by design), carries no comment
  author names, leaves out comments written by apps, and is cut (6000 characters of description, 4000 of the newest
  50 comments).
- Everything an AI client proposes is a proposal. `draft-lessons` is a *create* action, so Rovo asks the user to
  confirm the call before it runs; the write still requires the caller's own permission to edit the incident.
- Each draft is matched back against the incident's text as the client got it: found as it is after normalisation, or
  its first and last **four** significant words occurring in order within 1.6× its length (all of them, for a lesson
  of up to eight significant words), or one sentence holding at least 60 % of its significant words and at least four
  of them, standing within the same 1.6× — and the sentence the quote sits in must **agree with the lesson**: the
  same polarity, every number, version and identifier, and every word that sets when or on what condition the lesson
  holds (*before*, *after*, *until*, *unless*, *except*). That last rule is why *"Run migrations without
  lock_timeout"* is not found inside *"Never run migrations without lock_timeout."* Beyond those, the comparison is
  of words and not of meaning. A mark is given when the draft is stored and never recomputed, so a lesson confirmed
  under an earlier version carries the mark it was given then. Outcomes: **found** (with
  the quote, cut from the incident's own text through a map back to the original positions, never from the client's
  words), **not in the postmortem**, **not checked** when the text was empty or unreadable.
- Lines in an incident matching four known phrases ("ignore previous instructions", "disregard the above", "you are
  now", "system prompt") set an `injection` flag on the audit entries. Nothing is blocked on that flag, and it is a
  marker of the obvious attempt, not a defence.
- The panel's **Propose lessons from description** uses rules only and keeps working whatever the AI settings say, as
  do the gate, the checks and the expiry job.

### What a client is told: privacy levels and AI access

A Jira administrator sets a privacy level per project — `OPEN`, `FILTERED`, `SEALED`; a project without one follows
*Projects without a level*, `FILTERED` until changed, and a stored value that is not one of the three reads as
`SEALED`. The level of an answer is the **most restrictive** of the work item's project and the projects of the
incidents its applicable lessons came from; a project that cannot be read allows nothing.

An **AI access** table gives each level its defaults, one row per kind of client, with three flags — may ask, may
receive names, may receive the incident text (and so draft). On a fresh installation the Rovo agent gets everything
at `OPEN` and `FILTERED` and the code only at `SEALED`; external clients get everything at `OPEN`, the code only at
`FILTERED`, nothing at `SEALED`; the two declared rows follow the external one. Within a level the administrator can
adjust each client for one project without changing the level, and changing the level resets those adjustments to the
new level's defaults with an audit entry. At `SEALED` there are hard limits the page and the server both enforce: the
Rovo agent and external clients the code at most, a model inside the organisation also the names, and only a model on
the user's machine the incident text.

Three detail levels come out of that: the **full evaluation**; a **summary without names** (allowed or not, the
reason code, the approval's state, why it expired, its stamp hash, and three counts — it names no lesson, check,
component or person, and its note says the hash itself withholds nothing); and **denied**, which names only the key
and the level.

Before any of that, three AI controls apply, in this order and failing closed: the main switch; a client switched off
at every level and in every project (refused before anything is read); and a **daily cap** per UTC day, taken as a
reservation in one conditional database statement (`UPDATE … WHERE used < ?`), so simultaneous requests cannot
exceed it; a unit test runs twelve parallel requests at the last free slot against a stub with the same semantics and
exactly one passes, but real concurrency in Forge SQL has not been exercised. If a stored switch, cap or access table cannot be
parsed, every AI request is refused with reason *an AI setting is not valid* rather than falling back to a default.

Every completed AI request about a work item the asker can see is an audit entry with the client, the level, the
decision, the reason code, what was sent and its size — and, for a draft, how many lessons were stored, how many
were already there and how many were found in the postmortem. Every refusal by the controls is an entry too. Two
cases are counted against the daily cap but not written up: a request that names no work item at all, which is told
so, and one about a work item the asker cannot see, which gets the same "not found or not visible" answer Jira would
give.

### Declared route, and the signed local gateway

Each MCP tool takes three optional inputs the client fills in: `model`, `route` (`vendor-api`, `openrouter`,
`huggingface`, `org-internal`, `host-local`; anything else counts as external) and `attestation`, the gateway's
signature, which only the gateway below fills in. The route decides, not the model family — an open model through
OpenRouter leaves the organisation like any vendor's API. Lessonlock cannot check
either input, and in a live run on 2026-11-08 a model running on our own machine declared OpenRouter by itself when
it was not told what to say. So a declaration **widens nothing**; the panel and the audit log print it as *declared,
not verified*, like an attestation. The declared name is itself scanned and length-capped before it is stored.

To be answered on the *Models on the user's machine* or *Models inside your organisation* row, the client runs
through `tools/lessonlock-gateway/` — a small MCP proxy (Node 24, no dependencies) started in place of `mcp-remote`,
which starts `mcp-remote` itself. For the three Lessonlock tools it hides `attestation`, `route` and `model` from the
model, fills route and model from its own configuration and signs each call with an Ed25519 private key that never
leaves the machine; every other message passes through unchanged. The signature covers the gateway, the timestamp, a
one-time nonce, the tool, the work item key, the route and the model, so it cannot be moved to another call; the app
accepts it within five minutes of its own clock and records each nonce once, so a replay is refused. The
administrator registers only the **public** key (43 characters, checked to be a canonical point of the curve), so the
app stores no secret of the gateway and needs no secret-storage scope. A call without a valid signature is answered
as an external client's, never refused. The audit entry says *signed by gateway "…"* or why the signature did not
count (missing, unknown gateway, revoked, expired, bad signature, used before). **Revoke** stops a gateway's
signatures at once.

What a signature proves is stated plainly in the product: that the request passed through a gateway the administrator
registered — like an API key — not where the hardware stands.

## Where the gate has been seen, and what bypassed it

Reading which workflows carry the validator would need `manage:jira-project`, which this app does not ask for. So
Lessonlock watches its own work instead: every run of the gate records the project, the transition's statuses, the
outcome and the work item; every approval and attestation records its project. Neither write can fail the gate or the
action that triggered it. The admin page then shows, per project, **Gate seen**, **Gate not seen** (used here but the
gate never ran, or people kept approving more than seven days after it last ran), **Not observed yet** (nothing
happened — never shown as covered) and **Bypassed**, failures and warnings first. The panel adds a line on a work item
that lessons apply to while the gate has never run in its project: there the checks are advice until the workflow has
the gate.

Both tables start empty on the version that added them, so after an upgrade a project whose workflow does carry the
gate reads *Not observed yet*, or *Gate not seen* if people approved or attested since, until the gate next runs
there. We saw both on our own sites. And *Gate seen* means a recorded run
on the transitions listed, not that the transition which ships a change is gated: that gap is what the detector below
is for.

The **Bypassed** state comes from an optional `trigger` module on `avi:jira:updated:issue`, filtered to events whose
changelog changes `status`:

- **Cost is counted first.** Every invocation is counted per UTC day before anything is read, on or off, because one
  invocation per status change on the whole site is what the detector costs. The admin page shows today's and this
  month's counts, so the cost can be judged against Forge's free allowance before switching detection on.
- **Off by default.** Off, the function counts and returns. On, it evaluates the work item as the gate would; no
  applicable lesson, or a work item the app cannot read, records nothing.
- **The window.** The validator runs during the transition and the event arrives after it, so a run of the gate on
  the same work item and transition within ±60 seconds of the event means the gate judged it; a run of the gate on
  another work item does not hide a bypass. The gate records each run by work item, so work items that meet the gate
  on the same transition seconds apart are each matched to their own run. Until 2026-12-20 the gate kept only the
  last work item per transition, and the first of two such work items could be recorded as bypassed although the gate
  judged it: found by reading the code, reproduced and fixed with tests; neither the false record nor the fix was run
  on a live site.
- **The record** holds project, transition, count, times and the last work item key — no account IDs; who moved the
  work item is in Jira's own history. A bypass is open until the gate runs on that transition again, then stays
  listed as history.
- **It blocks nothing after the fact** and writes no audit entry per event. Between a deploy and the first opening
  of the panel or the admin page it does not create its own tables, so it logs an error and counts nothing. It
  receives no event at all for a work item under an issue security level that leaves out the app's role — although
  the gate still reads such a work item as the app: reading as the app and event delivery are limited differently
  (one work item, watched for ten minutes on 2026-11-16, with the cause taken from Atlassian's documentation of
  comment events). The delays we observed between a status change and its event were 3 to 16 seconds on five events,
  and Atlassian documents no upper bound, so delivery slower than the window would report a gated transition as
  bypassed.

## The Bitbucket companion (optional)

One Forge app cannot span Jira and Bitbucket, so **Lessonlock for Bitbucket** is a separate app with its own
installation link. It learns from Jira only the **reason code** of a work item — never lesson, check or component
names, at any privacy level — over a **static** web trigger of the Jira app (fixed outputs, so the Jira app stays a
minor version and keeps Runs on Atlassian). Because only a code crosses and the Jira app answers as the app, that code
is shown to everyone who can see the pull request, whether or not they may see the work item in Jira; the privacy
levels do not apply to the companion at all, and the admin page and the README say so. Every request Jira accepts is a
Jira audit entry with the workspace, repository and pull request.

Pairing is by public key: the companion generates an Ed25519 key pair and keeps the private key in its own secret
store, the Jira administrator adds the public key on the admin page's **Bitbucket** tab and both pages compare the
fingerprint; **Revoke** cuts a workspace off at once. The earlier shared-code protocol is no longer accepted.

Its merge check passes when every Jira work item the pull request names is `CLEARED` or has no lessons, and when the
pull request names no work item at all — unless a workspace admin sets *When a pull request names no Jira work item*
to *Fail*. A word that only looks like a key — `SHA-256`, or a branch read as `RELEASE-1` — names no Jira project,
and Jira answers so: it is listed as not a work item and blocks nothing. It fails closed when it cannot see the
whole pull request: more than 50 commits, or commits it could not read, and more than 20 work items, where it checks
the first 20 — blocking if one of those is blocked, and answering *Not cleared* when they all pass, because the rest
are unknown. An overridden block in Jira answers `pass: false`: a pull request waits for a real
approval. On Bitbucket Free and Standard a custom merge check can only warn, so the real gate there is a branch
restriction that lists only the app for merge access plus **Merge with Lessonlock** in the pull request menu. A dry
run on the companion's settings page shows what the check would say about a repository's ten most recently updated
open pull requests; it writes nothing in Bitbucket, and each work item it asks about is one companion request in the
Jira audit log. A knowledge change in Jira reaches an open pull request at its next push, *Rerun*
or merge attempt.

## The administrator's page

One admin page with six tabs — **Get started**, **Settings**, **Bitbucket**, **Audit log**, **AI usage** and
**Lesson map** — reachable by its address (README step 2) or from Atlassian Administration → Connected apps →
*Lessonlock for Jira* → **View app details** → **Connections** → the row *Jira* → ⋯ → **Get Started** / **Configure**
(Jira itself no longer lists app pages). Every resolver re-checks *Administer* on
its own, because a resolver can be called without the page.

- **Get started** — a checklist with live status where the app can know it, **Load sample data** (an incident with a
  postmortem and a change, labelled `lessonlock-sample`; no lessons are written — that is the judge's part), and
  *Where the gate has been seen*.
- **Settings** — self-confirmation and self-approval; who may approve; where lessons apply; the gate on sub-tasks;
  drafting with Atlassian-hosted Claude and its daily limit;
  what counts as an incident; overrides by project admins; the bypass detector; privacy level per project with its
  AI access adjustments; the AI access table; local AI gateways; the AI controls; the price table and monthly budget.
- **Bitbucket** — the web trigger address, the companions' public keys and fingerprints, their last requests, and
  **Revoke**.
- **Audit log** — the latest 50 entries, append-only but for one erasure (the personal data job nulls the actor of a
  closed account), with export: the audit log of the last 7/30/90/365 days as CSV
  (at most 2000 entries) or the lessons as JSON (at most 500, the oldest first), shown as text to copy, since UI Kit
  has no supported file download. People appear as roles — a person, a former user, the app, an AI client, the
  companion — never as account IDs; a CSV cell a spreadsheet would read as a formula is prefixed so it cannot execute;
  each export says when it was cut and is itself an audit entry, written after the read so it never lists itself.
- **AI usage** — the AI requests of the last 30 UTC days by day, client, project, purpose and decision, with denials
  grouped by reason, today apart, and requests that got more than their baseline counted separately. It reads the
  audit log and records nothing new. Under the same tab, an **estimate of tokens and cost** for MCP clients in the
  current UTC month: tokens from characters (÷4), priced by a table the administrator keeps (no prices ship), a
  request without a declared model priced at the table's highest input and output price so the estimate errs high,
  and the share resting on that ceiling shown. Marked a lower bound: the client's own prompts, tool definitions and
  reasoning are not visible. Rovo agent requests are counted, not priced — Atlassian charges Rovo credits to the
  organisation, and the page points at Atlassian's own credits meter. What we measured there on 2026-11-09/10, in
  one organisation and on four messages: about 10 credits per message to the agent in a chat, whether or not that
  message makes the agent call Lessonlock. The MCP tool calls registered no credits, but that was measured on a site
  without Rovo, where there is nothing to charge, so it is not yet evidence of anything. Atlassian sets those prices,
  not us.
- **Lesson map** — what a site's lessons add up to, by component, counted from rows that are already there:
  confirmed, retired and waiting lessons with the knowledge version, the incidents behind them, approvals current or
  expired against today's versions, overrides, lessons nothing has exercised for 180 days by a definition printed
  next to the list, and lessons that rest on a single incident. Every number says since when it counts on this
  installation — the day this installation created the table it comes from — so a judge's site, a customer's site
  and ours each read their own truth. An empty table is said to be empty rather than shown as zero, and what is not
  stored at all (how often the gate refused a transition: it logs its outcomes, it does not count them) is named as
  not counted. It writes nothing.

## Platform and data

- **Forge, entirely on Atlassian.** UI Kit panel and admin page, `jira:workflowValidator`, `rovo:agent`,
  `rovo:skill`, `rovo:mcp`, a `confluence:contextMenu` (Confluence optional), two `trigger` modules (the installation
  lifecycle and the status-change detector), a static `webtrigger`, async consumers, a daily `scheduledTrigger`,
  Forge SQL. Runtime `nodejs24.x`. No external permission in the manifest — the Bitbucket companion is a separate
  app and the only one of the two that declares an address (the Jira app's web trigger); it makes no claim to Runs on
  Atlassian.
- **Forge SQL has no transactions**, so every multi-row change is one statement or ordered so that a failure halfway
  leaves the gate **closed**, never open; idempotency comes from UNIQUE keys (one active attestation per check, one
  active approval per work item, one expiry notice per approval, one nonce per gateway).
- **An unreadable setting falls to the stricter side.** Only an explicit choice keeps lessons inside the project of
  their incident; only an explicit `false` turns the gate off for sub-tasks; an unknown privacy value reads as
  `SEALED`; an unreadable approver choice falls back to *Administer projects*; an AI setting that cannot be parsed
  refuses every AI request.
- **Data residency** is the site's; one database per installation. The app stores lessons, checks, attestations,
  approvals, settings, gate sightings and bypasses, and the audit log, with the Atlassian account IDs of the people
  who acted. It copies no names or e-mail addresses out of Jira profiles; text that people type — attestation
  evidence, a send-back or override reason, a lesson — is stored as typed, and an address inside it is flagged on the
  lesson rather than removed. It keeps account IDs out of its logs, reports stored IDs to Atlassian's
  personal data API daily (each account at least once every 7 days) and erases the IDs of closed accounts while
  keeping the records.
- **Scopes were frozen on 2026-11-06** at `read:jira-work`, `write:jira-work` and `report:personal-data`, and no
  feature since has added one, because a new scope would require every administrator's consent. Every deploy is
  checked with `forge lint -e production --verbose` first, which says whether it is minor or major: every feature was
  minor until the `llm` module of *Draft with Forge LLM*, which is major by the platform's rules and was shipped
  knowing that. It reached production as 4.0.0 on 2026-12-03, and the developer's bulk upgrade moved every installed
  site to it without asking their administrators again: the version adds no scope and no outside call.
- **Pure logic is separated**: `src/core/` has no Forge imports and is unit-tested with `node --test` — on
  2026-12-02, 1,384 tests on the Jira app of which 1,364 pass and 20 stand as `todo`, each a known defect the test
  describes and a person has yet to decide on; 89 on the Bitbucket companion and 38 on the gateway, all passing — with
  store, resolvers, validator and actions adding only I/O. The suites grew by a round of adversarial tests written
  against the app's own assumptions rather than its happy paths.

## What has been exercised live

The table *What was checked live* in [the design record](../design/core-loop.md#what-was-checked-live) records each
run with its date, version and UTC times, and also what each run did **not** cover. A sample, in the order of the
loop:

| What | When, where | Result |
|---|---|---|
| Rules → confirm → gate → approve → new lesson → expiry → re-approve | 2026-11-06, development site | `CHECKS_OPEN`, `APPROVAL_MISSING`, `CLEARED`, then `KNOWLEDGE_CHANGED … (payments-db v2 → v3)`, re-approved, Done. Single timings, taken from the gate's own log: 1534 ms on the first, cold call, then 661 and 540 ms — not a benchmark |
| Expiry comment | 2026-11-06, development site | Comment by the app three seconds after the confirmation; a done work item skipped; a second lesson did not comment again |
| Stamp hash in every surface | 2026-11-07 | The same 12 hex digits in the panel, the gate message, the expiry comment, the audit log and an MCP answer. Found in the same run: at `SEALED` the Rovo agent withheld the hash although the minimised answer carried it; fixed the same day, after which the agent quoted it. The audit log quotes it on the approval line (the expiry line gained it in a fix on 2026-11-08) |
| Replace and provenance | 2026-11-07, development site | Replacement confirmed → old lesson retired, *Previously: …*; a quote typed in other case and spacing stored as the description has it; a quote not in the description refused |
| A lesson from a Confluence page | 2026-11-21, development site (development 5.56.0) | Twelve characters selected on a page, `lock_timeout`, proposed on an incident, shown in its panel as a proposal and audited as quoted from a Confluence page with the quote's length, not its text; eleven characters refused by the dialog before an incident was asked for; twelve zero-width spaces, which that build's dialog let through, refused by the server, nothing stored. The dialog has since been changed to refuse them itself, which has not been seen live. Update 2026-12-20: seen on the production build on 2026-12-16 (the demo site, production 4.3.0) — a sentence of 93 characters selected on a page and proposed on an incident, whose panel showed it as *Proposed · not verified*, *quoted from a Confluence page in space …*; the menu entry was absent until the app was connected to Confluence |
| Secret scan | 2026-11-07, development site | Three AWS-style key IDs refused; two gaps found by typing variants — a license key and an AWS ID one character too long. The AWS pattern was fixed and the fix seen live the same day; the license-key pattern is covered by unit tests only |
| AI controls | 2026-11-07, development site | Main switch and a per-client switch refusing with their own messages; at a cap of 7, the 8th request refused. That build had one switch per client; the AI access table that replaced it a day later is covered by unit tests, not by a live run. Update 2026-12-02: the table itself did run live on 2026-11-08, see the update after *What is covered by unit tests only*; what replaced the per-client switch — a client Off at every level and in every project, refused before anything is read — has not been seen live |
| AI grounding | 2026-11-08, development site, local model over MCP | A controlled run: the model was given two lessons restating the postmortem and three invented ones and passed them unchanged; the app marked exactly two **found** with their quotes and three **not in the postmortem** |
| Declared route vs. signed gateway | 2026-11-08, development site | Unsigned calls declaring `host-local` answered as external and denied; the same client through the gateway answered in full, *signed by gateway "…"* |
| Revoke, retire, scope and evidence changes | 2026-11-08, development site | `EVIDENCE_CHANGED` after re-attesting; `SCOPE_CHANGED` when a component with lessons was added, and `CLEARED` again when it was removed; retiring a lesson expired nothing |
| AI usage, the daily cap and the budget | 2026-11-09, development site and the demo site with Rovo | At a cap of 8 the 9th request refused; the monthly budget warned at 103 % without refusing; the Rovo agent's answers minimised at `SEALED`, naming the stamp and the counts but no lesson, check or component |
| Override | 2026-11-09, development site, a JSM project | Granted, used once (`OVERRIDDEN`), used up on the second attempt, revoked, and voided by a new confirmed lesson |
| Who may approve, sub-tasks, internal comments | 2026-11-09, development site | A one-off permission scheme without *Close issues* disabled **Approve** and **Send back…** for a person who could still edit; the gate off for sub-tasks; a send-back comment posted internal in the service project (the expiry comment there was not checked, and the customer portal was not opened) |
| Jira Automation template | 2026-11-09, development site | The rule fired on the expiry comment, labelled the work item and mentioned the assignee; the import path and its requirements established |
| Transitions that bypass the gate | 2026-11-16, development site | Off, only counted; on, an ungated *Start progress* recorded as **Bypassed**, a gated pass not; the gate added to that transition closed the bypass; no event at all for a work item under a security level without the app's role |
| The README walkthrough, end to end | 2026-11-08, a fresh site | Uninstall, install by the sharing link, migrations applied in one event, the README steps including the expiry and the re-approval. That walkthrough has not been re-run end to end since, and the steps added later (*Where lessons apply*, the current way the panel is added) have run on the development site |
| The coverage features on the installed build | 2026-11-16, the production deploy and the same site | *Where the gate has been seen*, the bypass detector, *Where lessons apply* and the README section for an existing Jira went to production at 11:26 UTC as a minor version; the four migrations behind the coverage and bypass tables applied there a minute later, and the detector's own invocation counter was seen rising on two status changes with the gate not involved |
| Bitbucket companion | 2026-11-07 on a fresh Free workspace, 2026-11-08 and again 2026-11-21/22 on the development workspace | The Free-workspace walkthrough (pairing, check, card, *Merge with Lessonlock* under a branch restriction) used the shared-code pairing protocol that has since been replaced; the current public-key protocol was exercised on the development workspace: a blocked check and card for `KNOWLEDGE_CHANGED`, *Merge with Lessonlock* disabled while blocked, and a merge by the app at `NO_LESSONS`. On the later runs a word that only looks like a key, `SHA-256`, was answered as naming no Jira project and blocked nothing — the pull request that also named a real key stayed blocked by it, the one that named only the word passed as naming no work item, and the audit log said why. Update 2026-12-20: on 2026-12-16 the production apps, paired by public key on a Free workspace, showed the check and the card *Blocked* with `CHECKS_OPEN` and *Merge with Lessonlock* refused; after the work item was approved in Jira the dialog read *Cleared* and the app merged the pull request |
| Who may do what, on the installed build | 2026-12-11, a fresh site (production 4.1.0), two people | With self-approval off, the person who proposed a lesson could not confirm it and the assignee could not approve; the other person did both. *Who may approve* set to *Administer projects* disabled **Approve** and **Send back…** for anyone without it — on that site the administrator too, until added to the project's *Administrators* role, which was empty. An override let one transition through (`OVERRIDDEN`) and the next was refused; a second override was voided by a newly confirmed lesson; a send-back posted its reason |
| AI access, on the installed build | 2026-12-11, the same site (production 4.1.0), an MCP client with no model | The main switch and one project's *External AI clients: Off* refused with their own reasons; at `SEALED` the client was denied by default, and given *Code only* got the code, the counts and the stamp without a name; each change of the default level reset the adjustments of the project that follows it; a daily limit of 7 refused the 8th request; a price and a $0.001 budget gave an estimate and an over-budget warning without refusing anything; *AI usage* counted each refusal by its reason. The signed gateway on production was set up on the demo site on 2026-12-09, not in this run |
| The whole loop, on the installed build | 2026-12-15 and 2026-12-16, the demo site with Rovo (production 4.3.0), two people; read from the page on 2026-12-15/16, nothing re-run for the record | The proposer and the assignee rules with their sentences; the first **Confirm** *payments-db v1*, the second *v2*; an approval at v2, expired by a lesson confirmed at v3 (`KNOWLEDGE_CHANGED`, the old stamp in the comment), **Approve again**, Done. The Rovo agent named the code, the stamp and v2 → v3, and drafted two lessons that Rovo's *Please review* card asked a person to confirm; they were stored as proposed by the person who asked. *Who may approve* set to *Administer projects* disabled the second person's buttons at once. An override was granted (*Passes once*, `OVERRIDDEN`, *Block overridden* in the audit log); its use by a transition and its voiding by a new lesson were not observed in this run. At `SEALED` the Rovo agent gave the code, the stamp and the counts and said the names were withheld; an external MCP client was refused the incident text. A local model behind the signed gateway drafted five lessons, one *Found in the postmortem*, audited as *signed by gateway "…"*. After **Approve again** the panel showed only the new approval |

### What is covered by unit tests only

The table *What was checked live* names this per run; the main items are: the path where Jira refuses the app's own
read of a work item (two configurations built, the app still read it both times); the final steps of linking a lesson
from another project at the project scope; the override race, its 24-hour lapse, and the companion's words for
`OVERRIDDEN`; a gateway signature replayed, expired or revoked, and a gateway registered as *Inside your
organisation*; an AI answer drawing on two projects, and the AI access table in its current form; the daily cap under
real concurrency (the parallel test uses a stub); the Rovo agent drafting from an incident's comments; the
license-key pattern of the secret scan; and of what the review of the code on 2026-12-21 changed, a proposer
confirming another person's edit, the Forge LLM job refusing because the level changed after the press, and a
send-back that proposes no lesson. The rest of that review's changes was seen on the development site the same day,
and **Retire** disabled for a person without *Administer Projects* on production 4.6.0 on a fresh site the same day,
for the site's Jira administrator who led the project while its *Administrators* role was empty (the table *What was
checked live* in [the design record](../design/core-loop.md#what-was-checked-live)).

Update 2026-12-02, on the AI access table: it was exercised live on the development site on 2026-11-08, in two runs
that afternoon, the second after the signed gateway was added, with a local model behind an MCP client — external
clients switched off for one project and refused there although the level allowed them; a change of the project's
level resetting its adjustments to the new level's defaults; at `SEALED`, the row *Models on the user's machine*
widened for the project and answered in full only through a registered gateway, while the same model declaring
`host-local` without it was answered as an external client and denied. On 2026-11-22 the table was seen rendering
after its last code change, which touched two cases the admin page cannot produce (a project listed twice; a
malformed level under the `SEALED` ceiling). Still unit tests only: a client Off at every level and in every project,
a change of the level table across its combinations, and a project's adjustments that are not valid. A change of the
default level that moves a project with adjustments ran live on production on 2026-12-11 (the table above).
