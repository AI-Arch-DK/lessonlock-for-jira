# Core loop — data model and rules

Status: the design record of the judged build, started 2026-11-06 and updated with each feature since; the dated
*Verified …* sections at the end are the log of live checks, the newest last. Implements SCOPE items 1–7
(incident intake, lesson review, checks, knowledge version, clearance, enforcement, expiry notice). The admin page and
the Rovo agent's actions (SCOPE item 8) build on the same tables.

## Words

| Term | Meaning |
|---|---|
| Component | A Jira component **name**, compared after normalisation (trim, single spaces, lower case). Names, not IDs, because incidents and changes usually live in different projects, and every project has its own component IDs. Renaming a component in Jira detaches it from its lessons. |
| Lesson | A statement learned from an incident, scoped to one or more components. States: `PROPOSED → CONFIRMED → RETIRED`, or `PROPOSED → REJECTED`. |
| Check | A concrete condition that a confirmed lesson puts on every work item with one of its components. `ATTESTATION`: a person states it is done and gives evidence — any person who may edit the work item (`EDIT_ISSUES`, checked as that person), not only its assignee; the attestation records who did it and when (`attested_by`, `attested_at`), and a withdrawal records who and when too. `FIELD_RULE`: a label is present, a field is not empty, or a link of a given type to a work item of a given type exists (`core/linkrule.js`, see "Link rules") — read live from Jira (`core/fieldrule.js`: what counts as empty per field type; a field the work item does not have, by its absence from the work item or from its edit metadata, is `FIELD_UNAVAILABLE`, still `CHECKS_OPEN`, with its own message). The gate reads the work item as the transition leaves it: the event's `modifiedFields` over the stored fields, labels and components (`modifiedFieldsOf`, `applyTransition`; Jira sends them at the top of the event, while the module's documentation puts them inside `transition`, so both are read); a field set on the transition screen counts as available, and a lesson that applies only through a component set there says so in the gate message. |
| Knowledge version | Per component: the number of lessons ever confirmed for it. Shown as `payments-db v3`. It only grows. |

## Rules

1. Only a person confirms a lesson. Nothing becomes a check while a lesson is `PROPOSED`, whatever proposed it
   pressed **Propose**, **Write a lesson** or **Propose replacement**, or asked the Rovo agent to draft it — just as an
   assignee does not approve their own work item (`confirmationDecision`, checked in `decideLesson` before the state
   code):* the person who does not confirm is the one who wrote the proposal as it stands — the one who edited it last
   or, if nobody else edited it, the one who proposed it (`confirmDecision`, `core/lessondecision.js`). After B edits
   A's proposal, A may confirm it and B may not, so two people have read the text that is confirmed. Who edited last
   is the actor of the `LESSON_EDITED` entry with the highest revision (the entry records the revision it saved since
   this change), so there is no new column; a proposal whose revision moved past every recorded edit is confirmed by
   nobody until it is edited again (`EDIT_NOT_RECORDED`, fail closed). The self-approval switch allows both on
   single-user sites, and a self-confirmation is marked in its `LESSON_CONFIRMED` entry (with `editedLast` when it was
   the last editor's, not the proposer's). A proposal with no known proposer (an MCP draft, whose call names no user,
   or an erased account) may be confirmed by anyone who may edit the incident except the person who edited it last.
   Rejecting one's own proposal is always allowed: it is a withdrawal.
2. A confirmed lesson is immutable: title, statement, components and checks are frozen at confirmation. To change it,
   **Replace** it: the new wording is proposed and linked to it, and confirming the replacement retires it. This is
   what makes a stamp meaningful. Only its provenance may grow: further incidents that confirm it are added, each with
   a quote from its description, which changes neither its checks nor the knowledge version (below).
3. Confirmation needs at least one component and at least one check.
   *Added 2026-11-22:* a proposal carries a revision (`lessons.revision`, v030), and an edit names the revision it was
   made on. The edit claims the proposal with one conditional UPDATE that moves the revision on by one; an edit made on
   an older revision writes nothing and is refused (`EDITED_MEANWHILE`: someone edited it meanwhile), and an edit
   without a revision is refused too. Only the edit that claimed the proposal rewrites its components and checks, each
   statement guarded by the claimed revision, so two people saving at once never leave a mix of both edits. A failure
   between the claim and the last part leaves the new wording with the old parts, none or some of the new ones; the
   editor is told it failed, and the next edit rewrites all of it.
   *Added 2026-12-21:* a confirmation names the revision of the proposal the panel showed. A missing or malformed one
   is refused (`INVALID_INPUT`), and the confirming UPDATE also requires `revision = ?`, so an edit saved after the
   panel loaded is refused as `EDITED_MEANWHILE` (*Someone edited this proposal after the panel showed it to you, so it
   was not confirmed. …*) and the panel shows the new version.
4. Checks that apply to a work item = checks of `CONFIRMED` lessons that share a component with the item, except
   lessons learned from that very item (the incident is not a change to be checked against its own lessons).
   No applicable checks → the gate passes (`NO_LESSONS`): unrelated work is never blocked.
5. A clearance needs every applicable check to pass. The reviewer must not be the assignee, unless an admin allows
   self-approval; an unassigned item can be approved by anyone. Every self-approval is marked in the clearance and
   the audit log.
6. The stamp records: the item's components with their knowledge versions, the IDs of the lessons that applied,
   and the IDs of the active attestations. Clearances are never deleted: a new approval supersedes the one in force,
   a revocation ends it, both stay in history. Every stamp has a **stamp hash**: SHA-256 of its canonical JSON (keys
   sorted at every level, arrays in stored order, no whitespace), first 12 hex digits. The panel, the gate message,
   the expiry comment, the audit log and the answers to AI clients all quote it, so a reader can match any of them to
   the stored approval and recompute it from `stamp_json`. It is not a column of its own: it is computed when needed,
   and it exists outside that computation only in the texts that quote it.
7. Retiring a lesson does **not** expire clearances: it removes a check, so an approval given under the stricter
   *Added 2026-12-21:* retiring is a project administrator's act: *Administer Projects* on the project of the
   lesson's incident, asked of Jira as the person, as for an override (`retireDecision`, `RETIRE_NOT_PROJECT_ADMIN`;
   the panel disables **Retire** with the reason). The self-approval switch does not open it. Anyone else who may
   edit the incident proposes a replacement, and confirming it retires the old lesson, as before.

## The gate decision

Evaluated live on every transition by the workflow validator, and the same function drives the panel and the
Rovo action, so the rule behind the codes is one and they cannot differ in their logic. What each of them sees can
differ, because each reads as whoever asked: the panel reads as the person and Jira hides links to work items they
cannot see, while the gate reads as the app and sees them all (see "Link rules"). First match wins:

| Order | Condition | Result | Code |
|---|---|---|---|
| 1 | No applicable checks (or a sub-task the admin left ungated, see below) | pass | `NO_LESSONS` |
| 2 | A clearance exists, and an applicable lesson is not in its stamp, and that lesson shares a component that was already stamped | block | `KNOWLEDGE_CHANGED` |
| 3 | A clearance exists, and an applicable lesson is not in its stamp, and the lesson's components were all added to the item after the approval | block | `SCOPE_CHANGED` |
| 4 | An applicable check does not pass | block | `CHECKS_OPEN` |
| 5 | No clearance | block | `APPROVAL_MISSING` |
| 6 | An active attestation is not in the stamp (re-attested after the approval) | block | `EVIDENCE_CHANGED` |
| 7 | Otherwise | pass | `CLEARED` |
| 8 | A block from 2–6, and a standing override (`core/override.js`) | pass once | `OVERRIDDEN` |

Sub-tasks (decision S4, `core/subtask.js`): by default a sub-task is gated like any work item. When a Jira admin turns
*Apply the gate to sub-tasks* off, a work item whose type Jira marks as a sub-task (`issuetype.subtask`) gets no
applicable lessons, whatever its components: it passes at order 1 with the message *No Lessonlock lessons apply to
PAY-50: it is a sub-task, and on this site the gate does not apply to sub-tasks*, an approval it had neither blocks nor
expires, and the expiry job leaves it alone. Only an explicit `false` turns it off; nothing stored, or a value that
cannot be read, keeps the gate on. `evaluateItem` decides it once, so the gate, the panel, the AI answers, the
Bitbucket companion and the expiry job agree, and it reads the setting only for a sub-task.

Where lessons apply (decision S2, `core/scope.js`): by default across the site, as component names are shared
between projects (see *Component*). When a Jira admin chooses *only in the project of the incident they came from*,
`evaluateItem` keeps a lesson only for work items of its source project (`source_project_id`) and of the projects of
further incidents a person linked to it (`lesson_sources.source_project_id`); a lesson or a work item whose project is
not known still applies, and so does every lesson when the further incidents cannot be read (fail closed). A lesson
that does not apply in a project is not new knowledge there, so confirming it expires no approval in another project,
and the expiry job, which evaluates every candidate through `evaluateItem`, comments nowhere else. The knowledge
version stays per component across the site, so a stamp may show a version jump from lessons of another project. The
panel's hint of proposals waiting for a person shows only proposals of the work item's project under that scope. On an
incident, *Link an existing lesson* then also offers the lessons learned in another project whose incident the person
can see (`linkableElsewhere`); linked, such a lesson applies in the incident's project from then on, and an approval
there that did not cover it expires at its next evaluation (`KNOWLEDGE_CHANGED`, without an expiry comment: no lesson
was confirmed). Only an explicit `project` narrows; nothing stored, or anything else, is the site.

Expiry (2–3) is reported before open checks because it is the cause: the new lesson's check is open *because* the
lesson is new. Expiry compares lesson IDs, not version numbers, so the panel can show exactly which checks are new
since the approval; the versions in the stamp are for people (`approved at payments-db v2, now v3`).

Any error while reading the data blocks the transition with `CHECKS_UNVERIFIABLE` (fail closed). When Jira answers
403 or 404 to the app itself (decision S1, 2026-11-09, `core/appaccess.js`: a permission scheme without *Browse
projects* for the project role `atlassian-addons-project-access`, or a security level without that role, is what to
check, though neither hid a work item from the app in the live checks; an organization's data security policy that
blocks apps in the project is not this case since the measurement of 2026-12-09, because Jira then refuses the gated
transition itself before the gate is asked, `companion-key-false-positives.md`), the same code comes with a message
that names what to check instead of "try again in a minute", since waiting would not help; the panel warns editors
before they try
(`appCanRead`, one read as the app) with the same words — the title and the body come from `core/appaccess.js`
(`UNREADABLE_TITLE`, `unreadableWarning`), so the gate and the panel cannot drift apart — and lets them send the request for access to the
project administrators (mentioned, when the app can read the role *Administrators*), the Jira administrators (addressed
by role: looking them up would need `read:jira-user`) or both, as a comment of their own (`requestAppAccess`, audited
as `APP_ACCESS_REQUESTED` with the recipients and the number of mentions, never the account IDs).

## Expiry notice

Confirming a lesson pushes `{ lessonId }` to the queue `lessonlock-expiry`; the panel answers at once. The consumer
(900 s timeout):

1. Loads the lesson; does nothing unless it is still `CONFIRMED`.
2. Selects active clearances whose stamp names one of the lesson's components, newest first, at most 500. The stamp is
   stored as JSON, so SQL prefilters with `INSTR(stamp_json, '"<component>":')` (no LIKE wildcards to escape) and the
   parsed stamp decides.
3. For each one, evaluates the work item as the app — the same `evaluateItem` as the validator — and comments only
   when the work item is not done, the active clearance is still the one found, its status is `EXPIRED` with
   `KNOWLEDGE_CHANGED`, and the confirmed lesson is among the lessons new since the approval. The incident a lesson
   came from is excluded by rule 4, and a scope change is not a knowledge change, so neither gets a comment.
4. Claims the notice in `expiry_notices` (primary key = clearance ID), comments as the app, marks it sent and writes
   `CLEARANCE_EXPIRED` to the audit log without an actor. A failed comment releases the claim; the job asks the queue
   to retry (up to 3 times, 1, 2, 3 minutes later) and every retry skips notices already sent. A claim left pending for
   10 minutes (a job that died between claiming and commenting) can be taken over.

One comment per approval: a second lesson confirmed before the re-review does not comment again, because the panel
and the first comment already point to the re-review, and the panel lists every new lesson. The comment repeats the
validator's message, then lists the new lessons with their checks; it names no incident and no person.
*Changed 2026-12-21:* where the level of the answer about the work item (`answerLevel`, `src/answerlevel.js`: the
strictest of the work item's project and the projects of the incidents its lessons came from) is `SEALED`, or cannot
be read, the comment names no lesson and no check: its first paragraph says that a new lesson was confirmed for the
component, with its version change and the stamp, and another paragraph sends the reader to the panel. `OPEN` and
`FILTERED` comments are unchanged word for word; comments posted earlier keep their text.

The notice is for people. The validator never reads `expiry_notices`; a lost or late comment changes nothing at the
gate.

The comment's first paragraph begins with `Lessonlock: KNOWLEDGE_CHANGED.`, and the optional Jira Automation template
(`docs/automation/`, decision K) reacts to exactly that text in a comment whose author's display name contains
*Lessonlock* (the app posts as *Lessonlock for Jira*; `{{comment.author.accountType}}` is empty in a rule): it adds the
label `lessonlock-expired` and mentions the assignee. A unit test (`test/core/automation.test.mjs`) keeps the message and the
template in step, so a change to the gate message's first words fails the tests rather than silently stopping the rule.

## Admin page

`jira:adminPage` "Lessonlock" (UI Kit), also the app's *Get started* and *Configure* page in Manage apps. Jira shows
it only to administrators, and every resolver checks `ADMINISTER` again, because a resolver can be called without the
page. Six tabs (the Bitbucket tab is described in `docs/design/bitbucket-companion.md`; the Lesson map below):

- **Get started**: what the app does, the steps a judge follows (component, the validator — a manual step Jira does
  not let an app do, self-approval, sample data, propose and confirm, the blocked transition, the expiry), each with a
  live status where the app can know it (counts of confirmed lessons, approvals and notices; sample work items found
  by the label `lessonlock-sample`).
- **Settings**: self-confirmation and self-approval (one switch, D1); AI controls (below); privacy level per project (`settings` rows `privacy.project.<projectId>`,
  the most restrictive level wins where projects meet). Projects without a row follow the setting
  `defaultPrivacyLevel` (decision M, A3, added 2026-11-07; resolver `setDefaultPrivacyLevel`, audited as
  `SETTING_CHANGED`), `FILTERED` while none is stored; an unknown stored value reads as `SEALED`, like a project's. The page says that
  Lessonlock itself calls no external AI provider; the level decides what the Rovo agent and MCP clients
  receive (below). 2026-11-22: the one model the app may call, Atlassian-hosted Claude through Forge LLM (off by
  default, OPEN and FILTERED only), has a switch and a daily cap of its own on the same tab; see
  `docs/design/forge-llm.md`.
- **Audit log**: the latest 50 entries, keys looked up as the admin. An entry without an actor is Lessonlock's own
  (expiries) or belongs to a closed account erased by the personal data job.
  **Export** (added 2026-11-07, decision M, A6; `core/export.js`, resolver `exportData`): the audit log of the last
  7, 30, 90 or 365 days as CSV (`time_utc, who, action, event, work_item, details`; the details are the same lines
  the table shows) or every lesson as JSON (state, statement, rationale, components, checks, source and further
  incidents with their excerpts, replacements, the dates of each decision, the knowledge version of every component;
  `grounded` is true or false for a lesson an AI client drafted since v015, null for the rest; since K1 also
  `groundingStatus`: `found`, `not-found`, `not-checked` or null, and `grounded` is null for *not checked*).
  UI Kit has no supported file download (checked 2026-11-07: Atlassian staff point to a browser `<a download>`
  trick in a community thread, no API), so the page shows the text in a code block to copy. No account IDs: a row
  names a role (a person, a former user, the app, the Bitbucket companion, an AI client). A CSV cell that a
  spreadsheet would read as a formula gets a leading apostrophe. At most 2000 entries (the newest of the period) or
  500 lessons (the oldest), read with one row more to tell a cut, which the page states. Each export is an `EXPORT`
  audit entry with the kind, the period and the row count, written after the read so it never lists itself.
- **AI usage** (added 2026-11-07, A5; `core/aiusage.js`, resolver `getAiUsage`): the `AI_ACCESS` entries of the last
  30 UTC days (a rolling window, worded as such: on 2026-11-22 a site installed that day read "since 2026-10-24", the window start, as if the app had counted since then), counted on the server by day, client, project (from the work item key), purpose (status, incident text,
  drafted lessons) and decision (`SENT`, `MINIMIZED`, `DENIED`), with the characters sent and today apart; denials by
  reason (the privacy level when the entry names none); and requests that got more than their baseline counted
  apart, by kind — a gateway's row beyond an external client, or a project's adjustments beyond the level's defaults
  (decision P; `admin.jsx` WIDENED_WORDS). Two kinds are history and labelled as such, since nothing writes them any
  more: drafting at SEALED by a declared `host-local` model, and a declared internal or local model answered as the
  Rovo agent — both from before the AI access table. Read only, at most 2000 entries (newest first, with a note
  when more exist), never the actor. Nothing new is recorded.
- **Estimated tokens and cost** (added 2026-11-08, N3; `core/aicost.js`, the same resolver): the `AI_ACCESS` entries of
  MCP clients in the current UTC month (the resolver reads back to the 1st when that is older than 30 days). Per
  request: tokens in = `bytes` ÷ 4, tokens out = `received` ÷ 4 (the characters of the drafted lessons and the
  rationale as the client handed them over, recorded by `draft-lessons`/`propose-lessons` together with the answer's
  `bytes`), token basis `chars_estimate` — a lower bound, since the client's prompts, tool definitions and reasoning
  are not seen. Cost basis on a ladder: `admin_price` (the declared `detail.model` is in the table, without letter
  case) → `max_price` (no model, or not in the table: the highest input and the highest output price in the table, each
  on its own — an estimate from above, so the total never drifts down unnoticed) → `unpriced` (empty table). Priced at
  the table as it is now; a price change re-prices the month. The tab shows the month's requests, tokens and dollars,
  how much rests on `max_price`, a table by declared model (a request without one reads *model not declared*, as on the
  panel and in the audit log), and the Rovo agent's requests as a count only (Rovo credits). Settings rows `aiPrices`
  (`{ key: { model, input, output } }`, at most 50 models, dollars per 1M tokens from 0 to 10000) and
  `aiMonthlyBudget` (0 = none; a warning from 80 %, never a refusal); every change is a `SETTING_CHANGED` entry.

**Load sample data** creates, as the admin, an incident (type named like an incident, else a bug) with a postmortem
in the description, and a change (a task, else a story), both with the chosen component and the label
`lessonlock-sample`. It writes no lessons: the judge proposes them from the incident. If sample work items already
exist in the project, it returns them instead of creating more.

### Where the gate has been seen (decision S7, 2026-11-09)

The app cannot read which workflows carry the *Lessonlock gate*: `GET /rest/api/3/workflow/search` with the rules
needs *Administer Jira* and the scope `manage:jira-project`, which is not among the frozen scopes. So Lessonlock judges
by the traces of its own work (`core/sightings.js`, `store/sightings.js`): every run of the gate records, in one
`INSERT … ON DUPLICATE KEY UPDATE`, the project (from the work item, or from its key when the app could not read it),
the transition's status IDs, the outcome and the work item (`gate_sightings`, v026); every approval and attestation in
the panel records the project it happened in (`project_activity`, v027). Neither write can fail the gate or the action.
Since 2026-12-20 the gate also writes, in parallel with the sighting, its run on that work item (`gate_runs`, v031),
which only the detector of the next section reads.
The admin page's **Get started** tab ends with *Where the gate has been seen*: per project (the admin's list, plus any
project the sightings or the activity name), the transitions the gate ran on with their status names (`GET
/rest/api/3/status`, as the admin), the runs, the last outcome and the last work item; three states, warnings first:
**Gate seen**; **Gate not seen**, when Lessonlock is used in the project (approvals or attestations) but the gate never
ran there, or when people approved or attested more than `STALE_DAYS` (7) after the gate last ran; **Not observed yet**,
`docs/pitch/`) the block also says that both tables start empty on the version that added them, so a project the gate
ran in before that upgrade appears only after its next gated transition: an installation from scratch never meets the
case, a customer who upgrades does, and until then the honest explanation lived in these records rather than in the
product. It reaches production with the deploy before the tag. The panel adds one line on a work item that lessons
apply to while the gate has never run in its project: the checks are advice until the workflow has the gate. The
method, taken
from the owner's other tooling: do not read the configuration, watch the work; a comforting "OK" is never printed from
zero observations. Reading the workflows themselves stays a major version for after the judging.

### Transitions that bypass the gate (decision S8, 2026-11-09)

A transition whose workflow has no gate leaves no sighting, so S7 can only say "not seen", never "went through
without the gate". Jira tells the app about every change of a work item through the event `avi:jira:updated:issue`
(scope `read:jira-work`, already frozen in), so a `trigger` module (`lessonlock-issue-updated`, function
`detect-bypass`, `detector.js`, pure logic in `core/bypass.js`) compares the two: a status change of a work item that
confirmed lessons apply to, with no run of the gate on that transition in that project around the same time, went
through without the gate. The module's filter keeps only events whose changelog has an item for the field `status`
(`filter.expression`, a Jira expression over `event`; `ignoreSelf` on; `onError: RECEIVE_AND_LOG`, so an expression
that fails delivers the event and the function decides). The new module is a minor version: no new scope.

- **Cost first.** Every invocation is counted before anything else is read (`trigger_usage`, v028: one row per UTC
  day and trigger key, raised in one statement), whether the detector is on or off, because one function invocation
  per status change on the whole site is what the detector costs. The admin page shows the count for today and for
  the month (*Where the gate has been seen* and *Settings* → *Transitions that bypass the gate*), so an admin reads
  the cost before switching detection on. Forge bills functions by GB-seconds, with 200,000 GB-seconds free per app
  and month (pricing page, read 2026-11-09); whether an event the filter drops counts at all is not documented, so the
  measurement is of the invocations that reached the function: status changes.
- **The switch** *Detect transitions that bypass the gate* (`settings.detectBypasses`) is **off by default**; off, the
  function counts and returns (`counted`). On, it reads the work item as the gate would (`evaluateItem` as the app).
  No work item or no applicable lesson: nothing recorded (`no-lessons`; the gate would have passed with
  `NO_LESSONS`). A work item the app cannot read (S1): nothing recorded either (`item-unreadable`), since whether
  lessons apply is unknown and the panel already warns there.
- **The window.** The validator runs during the transition and the event arrives after it, so a run of the gate on
  the same work item and transition within **±60 s** (`BYPASS_WINDOW_MS`) of the event means the gate judged it
  (`gate-seen`); both sides, because the database clock and the function clock can differ. The gate leaves two traces
  of a run, written in parallel, one statement each: the sighting of the project and transition (`gate_sightings`, by
  status IDs, S7) and the run on that work item (`gate_runs`, v031: the work item key, the status IDs and the time of
  the last run). The detector reads the run on the event's work item (`lastRunOf`) and the sightings, and `gateJudged`
  (`core/bypass.js`) says the gate judged the change when that run lies within the window, or when the sighting of the
  transition lies within it and names the same work item or none (`gateRanOn`, the rule of 2026-11-21, kept so that a
  run whose own row could not be written still counts). A run of the gate on another work item on that transition does
  not hide a bypass. **Corrected 2026-12-20.** Until then the sighting was the only trace, and it keeps only the last
  work item per project and transition: when a second work item met the gate on the same transition before the first
  one's event arrived, the first was not matched and was recorded as bypassed although the gate judged it. Found by
  reading the code (`store/sightings.js`, `core/bypass.js`), reproduced by a test and fixed with `gate_runs`; the
  false record was never seen on a live site, the fix was run on the development site on 2026-12-20 ("Verified on the
  development site: the gate's run by work item" below), and the detector is off by default. A run older than the
  window says nothing about this change, so an event delivered later than the window is still recorded as bypassed.
  Neither write can fail the gate: a run that cannot be written is logged (`gate-run-write-failed`). When the runs
  cannot be read (after an upgrade, until v031 is applied) the detector logs `detector-error` and records nothing
  rather than guess. Rows of `gate_runs` older than `GATE_RUN_KEEP_HOURS` (24) are removed once a day by the daily job
  (`personal.js`, `pruneRuns`, after its schema check); a removal that fails is logged and does not stop that job.
- **The record** (`gate_bypasses`, v029): one row per project and transition, like a sighting, with first and last
  time, a count and the last work item key; no account ID, since who moved the work item is in Jira's own history.
  The admin page shows it as the fourth state **Bypassed** (a failure, sorted before the warnings) with the column
  *Without the gate*. A bypass is **open** while the gate has not run on that transition since; a run of the gate on
  the same transition after the last bypass closes it (the workflow has the gate now), the row is *Gate seen* again
  and the bypass stays listed as history.
- **What it does not do.** It blocks nothing after the fact and changes no work item; it writes no audit entry per
  event (the switch itself is a `SETTING_CHANGED` entry); it does not call `ensureSchema`, so between a deploy and the
  first opening of the panel or the admin page the function logs `detector-error` and counts nothing. Logs carry the
  work item key, the status IDs, the outcome and the timing, never an account ID.
- **What it cannot see** (checked live 2026-11-16, `docs/design/fit-into-existing-setups.md`): Jira delivers no
  `avi:jira:updated:issue` for a work item under a security level that leaves out the app's role, even though the gate
  reads such a work item as the app. A status change there is neither counted nor judged: a missed bypass, never a
  false one. The events page (updated 2026-11-13) states the rule for comment events: no events "for issues it can't
  browse".

Platform facts, read 2026-11-09: trigger module reference (updated 2026-10-09: `filter.ignoreSelf`, `filter.expression`,
`filter.onError`, the example `event.issue.fields?.issueType.name == 'Bug'`); Atlassian app events (updated 2026-08-06:
the expression is a subset of Jira expressions over `event`, at most 10,000 characters and 50,000 steps, must return a
Boolean); Jira events reference (updated 2026-11-09: the payload of `avi:jira:updated:issue` has `eventType`,
`selfGenerated`, `issue`, `atlassianId`, `changelog.items[]` with `field`, `fieldId`, `from`, `to`, `fromString`,
`toString`, `associatedUsers`, `associatedStatuses`; no event timestamp, so the function's own clock is the time of the
change); Forge platform pricing (updated 2026-08-12).

### Lesson map (admin page, 2026-11-17)

A sixth tab, **Lesson map** (`core/lessonmap.js`, `store/lessonmap.js`, resolver `getLessonMap`), adds up what the
lessons of a site amount to, by component, from the tables as they are. It writes nothing and selects no column that
holds an account ID. Three rules shape it, learned from the coverage tables: **every number says since when it
counts**, and the date is this installation's own: the day it applied the migration that created the table
(`listMigrations`, `migratedAt`), so a judge's site and a customer's site each read their own truth; **an empty table
is said to be empty** ("no data yet", "no table yet"), never shown as a zero; and **what is not stored is named as not
counted**: the gate writes each outcome to the log and keeps no count of its refusals, so "how often did lessons block a
change" is stated as not counted on the page itself, instead of a surrogate that would be quoted (a counter of gate
outcomes per project, code and day is a candidate for after the judging: one more write on the gate's path and a
migration, about an hour).

- **By component**: confirmed, retired and waiting lessons and the knowledge version (`lessons`, `lesson_components`,
  since v002); the distinct **incidents behind the lessons** (`lessons.source_issue_id` plus `lesson_sources`, since
  v013 for the further ones), worded so, because an incident without a lesson is never seen; approvals whose stamp
  names the component, classified against today's versions as current, expired (a component moved on) or ended
  (superseded by a newer approval, whether or not it had expired by then, or revoked; `clearances`, since v006), named
  *as they stand now* on the page. "Expired" is knowledge only: an approval the gate blocks with `EVIDENCE_CHANGED` or
  `SCOPE_CHANGED` is judged live on the work item, nothing is written to `clearances` for it, so the map counts it as
  current until a new approval ends it as superseded (the page says so; a rehearsal on 2026-11-22 read the superseded
  count after such a re-approval as a misfiled expiry). `approvalState` also files an end reason of
  `KNOWLEDGE_CHANGED`, `SCOPE_CHANGED` or `EVIDENCE_CHANGED` under expired, should a writer ever add one.
  **expiry notices sent**,
  the times an approval on the component expired because a lesson was confirmed (`expiry_notices`, since v010), named
  as events, since an approval given again after it expired still counts there while it no longer counts as expired
  now (a judge's site showed *0 expired* next to *1* under the old names, both right and read as a contradiction,
  2026-11-17); overrides granted while the component had lessons (`review_overrides.versions_json`, since v025).
- **Not exercised for 180 days** (`STALE_DAYS`): a confirmed lesson is never edited (it is replaced or retired), so
  "old" is defined by use and the definition is printed next to the list: confirmed at least 180 days ago, none of
  its checks attested in 180 days (`attestations` joined through `checks`, withdrawn ones included), no approval in
  180 days whose stamp lists it. While the oldest confirmed lesson is younger than the window the page says that no
  lesson can qualify before a named date, so an empty list on a young site is not read as a clean bill.
- **Confirmed by one incident only**: confirmed lessons without a further incident.
- **Overrides**: granted, used, revoked, lapsed, standing, since v025.
- **Limits, named on the page**: approvals are read newest first, `CLEARANCE_READ_LIMIT` (500) at most, because each
  stamp is JSON to open; when the limit is reached the page says how many of how many were read, and that a lesson
  covered only by an older approval may appear as not exercised.

## AI clients and privacy levels

Two actions run the same evaluation for AI assistants, so the caller is known from the manifest, not guessed from the
request (spike 05 could tell them apart only by a missing `context.agentId`, which is not documented). Two more pairs
let an AI client draft lessons from an incident (below): the Rovo agent at OPEN and FILTERED, an MCP client at OPEN
only (decision M, 2026-11-07), or more where the admin trusts a declared internal model (decision N, below):

| Action | Reached by | Caller | Returns |
|---|---|---|---|
| `get-lessonlock-checks` | the `rovo:agent` only | `rovo` — AI on Atlassian | the evaluation of a work item |
| `get-lessonlock-status` | the `rovo:mcp` tools only | `mcp` — ChatGPT, Claude and other clients outside Atlassian | the evaluation of a work item |
| `get-incident-postmortem` | the `rovo:agent` only | `rovo` | the incident's description and comments as text, for drafting |
| `draft-lessons` | the `rovo:agent` only | `rovo` | the titles stored as `PROPOSED` lessons, and how many were already there |
| `read-incident-postmortem` | the `rovo:mcp` tools only | `mcp` | the incident's description and comments as text, for drafting; OPEN projects only, unless widened (decision N) |
| `propose-lessons` | the `rovo:mcp` tools only | `mcp` | the titles stored as `PROPOSED` lessons with extractor `mcp`; OPEN projects only, unless widened (decision N) |
| `get-lessonlock-setup-status` | the `rovo:agent` **and** the `rovo:mcp` tools | not known: both rows must be on (below) | the setup as the admin page shows it, for a Jira administrator only (*Setup status for administrators*, below) |

The level of an answer is the most restrictive of the work item's project and the source projects of the lessons that
apply (`lessons.source_project_id`, v012; lessons stored earlier get it from their source work item, read as the app,
the first time an AI client asks; an unreadable source counts as SEALED, a work item without a project too).

| Level | `rovo` | `mcp` |
|---|---|---|
| OPEN | SENT | SENT |
| FILTERED | SENT | MINIMIZED |
| SEALED | MINIMIZED | DENIED |

SENT is the full evaluation (lessons, checks, components, versions, approval). MINIMIZED is whether the transition is
allowed, the reason code, a status sentence without names, the approval status with its expiry reason and stamp hash
and three counts;
its `withheld` note says that the hash is not withheld, because it names nothing. DENIED names only the
key and the level. Every answer to a visible work item is an `AI_ACCESS` entry in the audit log (client, level,
decision, reason code, size; the actor when the platform names one — MCP calls carry no account ID). Requests about a
work item the user cannot see get the same "not found or not visible" answer as before and are only logged.

The gate path reads `source_project_id` too, so between an upgrade and migration v012 the validator fails closed
(`CHECKS_UNVERIFIABLE`) for the seconds the migration takes.

**AI access by level, adjustable per project** (decision P, revised 2026-11-08; `core/access.js`): what each kind of
client gets is decided by a level table and by adjustments per project, set by an admin; they replace the two
`rovo`/`mcp` rows above and the per-project trust switches of N2.

- **Clients.** `rovo` (by the action), and for an MCP request the kind of the local AI gateway that signed it validly
  (decision Q, below) — `local` or `internal` — else `external`, whatever route it declares. Until decision Q the
  declared route decided (`routeClass(route)` of N1: `org-internal` → `internal`, `host-local` → `local`).
- **Flags.** `allowed` (the client may ask; the reason code and counts), `names` (the names of lessons, checks and
  components: the full status), `text` (the incident text and drafting); `names` and `text` need `allowed`, which
  leaves five combinations: OFF, CODE, NAMES, TEXT, ALL. Status: no `allowed` → DENIED, `allowed` → MINIMIZED,
  `allowed` + `names` → SENT; `get-incident-postmortem` / `read-incident-postmortem` and the two draft actions only with
  `allowed` + `text`.
- **Level table** (`settings` row `aiAccessLevels`): client × level → flags. Defaults: `rovo` ALL/ALL/CODE and
  `external` ALL/CODE/OFF — the two old rows level for level, pinned by a test for every route — and the declared rows
  `null`, which follow `external`.
- **Adjustments per project** (`settings` row `aiAccess.project.<projectId>` = `{ level, projectKey, clients }`): flags
  for some clients of one project; a client not listed follows the level table. `level` is the level the set was made
  at: a set whose level is not the project's level now is not in force (the level table decides), which also covers a
  change of the default level that a reset missed. `setPrivacyLevel` and `setDefaultPrivacyLevel` remove the sets of
  every project whose level they moved, and every valid set left at another level, each with a `SETTING_CHANGED`
  entry *AI access of PAY reset to the SEALED defaults: …* (`adjustmentsToReset`, unit-tested). A set that is not valid
  stays while its project's level stays and keeps refusing that project's requests until **Back to the level's
  defaults**.
- **Limits** at SEALED, in the level table and in every adjustment, offered by the page and checked both when saved
  (refused with the reason, `ACCESS_NOT_ALLOWED`) and when read: `rovo` and `external` CODE at most, `internal` NAMES
  at most, `local` all. A level table that is not valid refuses every AI request (`SETTING_INVALID`, K3); a project
  set that is not valid makes that project allow nothing (reason `PROJECT_SETTING_INVALID`), other projects untouched.
- **Several projects.** For a status answer the projects are the work item's and those of the incidents its applicable
  lessons came from; for drafting only the incident's. Each project gives its adjustment for the client, else the
  level table at its level; the answer gets the AND of every flag. A project that cannot be read (no project, a source
  item the app cannot read) gives no flag at all — stricter than before, when it counted as SEALED (the Rovo agent got
  the code then; now it is denied, reason `SOURCE_UNKNOWN`). The level named in the answer and the audit log is still
  the most restrictive of the projects involved.
- **Order.** For an MCP request the gateway signature first (it decides the client) → main switch → a client Off at
  every level of the table and in every project's adjustments is switched off (refused before the limit and before any
  read, no slot taken) → daily limit → the work item is read → the flags of its projects. A refusal by an adjustment carries reason `PROJECT_OFF` (no `allowed`) or `PROJECT_NO_TEXT` (no
  `text`); one by the level table carries none (counted as *privacy level*).
- **Audit.** An `AI_ACCESS` entry carries `row`, `flags` (the ones on), `source` (`adjusted` when any project's
  adjustments were used, else `level`), `projects` (`{ id, level, source }`, the first ten) and `widened` when the
  client got more than its baseline — the declared row (`internal`, `local`) when the level table gave a declared
  client more than `external` would, `adjusted` when a project's adjustments gave more than the level table; the
  baseline of `rovo` is its own row. Each change of the table or of a project is a `SETTING_CHANGED` entry with the
  combination before and after and the flags that changed (`aiAccessLevels`, `projectAiAccess`).
- **Upgrade, no migration.** While `aiAccessLevels` is missing the level table is read from the first table of decision
  P (`aiAccess`, cells OFF/CODE/FULL/DRAFTS → OFF/CODE/NAMES/ALL; its limits were the same, so a valid table stays
  valid), and while that is missing too from the defaults with the A2 switches translated (`aiRovoEnabled` false →
  `rovo` Off, `aiMcpEnabled` false → `external` Off, so the declared rows too). A replaced key is validated only until
  its replacement is stored; the first change stores the whole level table. The N2 rows `trust.internal.project.<id>`
  and `trust.hostlocal.project.<id>` are no longer read or written and may stay, unused.

Drafting refusals name the level, never a route to declare or the project's adjustments; the status texts say the
details are withheld, or nothing is shared, "by the AI access settings for the work item's data (privacy level L)".


An administrator's AI assistant can read how Lessonlock is set up instead of guessing: the action
`get-lessonlock-setup-status` (function `rovo-get-setup-status`, handler `src/setup.js`, the answer built by the pure
`core/setupstatus.js`) is `GET`, takes **no input** and writes nothing but its audit entry and a slot of the daily limit.
It is listed as an action of the Lessonlock agent and as an MCP tool, and it is the one tool the admin skill
(`lessonlock-admin-skill`, `skills/lessonlock-admin/SKILL.md`) depends on, so the general Rovo chat reaches it
through that skill. The agent's prompt tells it to use the tool for
setup questions, to send the administrator to the admin page for any change, and never to call a project covered where
the answer says the gate was not observed.

- **Order, fail closed.** (1) The AI controls, before anything is read: an invalid stored AI setting →
  `SETTING_INVALID`; the site switch, then the client → `DISABLED`; then a slot of the daily limit → `CAP`. One action
  serves both clients and Lessonlock cannot tell them apart (spike 05: only an undocumented missing `context.agentId`),
  so the request needs **both** the `rovo` row and the `external` row on (`decideSetupRequest`); it is never answered as
  a gateway, since it has no `attestation` input and the gateway proxy leaves it alone. (2) The caller must be a Jira
  administrator: `userIsJiraAdmin`, the admin page's own check (`GET /rest/api/3/mypermissions?permissions=ADMINISTER`
  as the user); anyone else gets exactly `{"code":"NOT_ADMIN"}`, a permission check Jira does not answer counts as no.
  (3) A database still being set up → `SCHEMA_PENDING`; any failure while reading → `UNAVAILABLE` with the admin page's
  path, never a partial status.
- **Audit.** Every request is an `AI_ACCESS` entry with `purpose: 'setup'`, `decision` `SENT` or `DENIED`, the `reason`
  of a refusal (`DISABLED` with the `row`, `CAP`, `SETTING_INVALID` with the settings, `NOT_ADMIN`) and the size of the
  answer; `client` is `rovo` when the request carries an agent ID, else `mcp` — a label, it decides nothing. The actor
  column as for every AI request; no account ID in the detail. The audit log reads *setup status for an administrator;
  setup status sent* or *refused; not a Jira administrator*; the *AI usage* tab counts it under the purpose *Setup
  status for an administrator*.
- **The answer** (`code: 'OK'`), every number from the store function the admin page reads (`getAdmin`,
  `getLessonMap`): `readOnly` (where changes are made), `asOf`; `installed.checklist`, the seven steps of *Get started*
  with `done` true or false where the page shows a Done mark, and **null** where Lessonlock cannot observe the step (a
  project's component until a lesson names one, the gate in a workflow until it has run), with `lessonsConfirmed`,
  `componentsSeen` (components lessons or approvals name, from the lesson map) and `gateSeen`; `notObserved`, the
  page's own paragraph on what Lessonlock cannot know (`COVERAGE_EXPLAINED` in `core/sightings.js`, which the page now
  renders too); `gateCoverage`, per project the key, the name, the state `GATE_SEEN` / `GATE_NOT_SEEN` /
  `NOT_OBSERVED` / `BYPASSED`, the page's note, the transitions the gate ran on (status names, runs, last seen, last
  code; no work item key), the bypassed transitions and the activity; `moreProjects`; `settings` (`selfConfirmation`,
  `whoMayApprove`, `lessonsApply`, `gateForSubtasks`, `overridesByProjectAdmins`, `defaultPrivacyLevel`, `aiEnabled`,
  `rovoEnabled`, `mcpEnabled` — a row Off at every level and in every project — `aiDailyCap`, `aiRequestsToday`,
  `aiSettingsInvalid`, `bypassDetector`, `forgeLlmEnabled`, `forgeLlmDailyCap`, `forgeLlmSettingsInvalid`); `projects`
  (key, name, privacy level, whether it follows the default, whether its AI access is adjusted); `gateways` (active,
  revoked, active by kind; no key, ID or name); `companion` (paired, active keys; no fingerprint, workspace or
  repository); `lessons` (confirmed, proposed, retired); `approvals` as they stand now (current, expired, ended, how
  many were read of how many, truncated). No account ID, no work item or lesson text, no stamp hash.
- **Tests.** `test/core/setup-status.test.mjs` drives the real handler with Forge faked (administrator, not an
  administrator, a permission check that fails, the site switch, each row off, the cap, an invalid setting, the schema,
  a failing store, the whole answer, nothing private in the answer, the audit or the logs);
  `mcp-tools-contract.adversarial.test.mjs` section 6b pins the manifest entry, the prompt, the stores read, the shape
  and the refusal codes.
- **`forge lint`, 2026-11-23** (`forge lint -e development --verbose`, Forge CLI 15.0.0, on this change with the admin
  skill's dependency):
  `MAJOR_VERSION_RULE`: "This deployment triggers a minor version upgrade in the default environment." (changes listed:
  `extensions` removed `core:compatibility`, the known false alarm; `requiresLicense`); `SYSTEM_USER_CHANGE_RULE`: "No
  system user changes detected"; `MANIFEST_INVALID_RULE`: "Manifest is valid"; "No issues found." A minor version, no
  new scope. Not deployed; not yet seen on a site.

### Local AI gateways (decision Q)

Added 2026-11-08 (`core/gateway.js`, `store/gateways.js`, `rovo.js`, admin page; the gateway itself is
`tools/lessonlock-gateway/`). A route a client declares (N1) widens nothing any more: the rows `local` and `internal` of
the AI access table answer only requests signed by a gateway an admin registered on the admin page (**Settings** →
**Local AI gateways**: name, kind *On the user's machine* / *Inside your organisation* and the gateway's Ed25519
**Public key**; **Add gateway** answers with the gateway's ID for its configuration, `{"gatewayId"}`; **Revoke**).

- **Why Ed25519.** A shared HMAC key would have to be stored by the app, and Atlassian's security requirements for
  cloud apps want Forge secrets in encrypted environment variables or `storage.setSecret`, which needs the scope
  `storage:app` (a major version; scopes are frozen). The gateway makes its own key pair and keeps the private key;
  the app stores only the public key, which is not a secret. The HMAC format v1 never shipped and is refused.
- **Input.** The three MCP tools take an optional `attestation` = `v2.<gatewayId>.<ts>.<nonce>.<sig>`: gatewayId
  `[A-Za-z0-9_-]{1,64}` (the admin page makes 32 hex digits), ts unix seconds (no leading zero), nonce 16 random bytes
  base64url (22 characters), sig = base64url of the 64-byte Ed25519 signature (86 characters) of the UTF-8 bytes of
  `v2|<gatewayId>|<ts>|<nonce>|<tool>|<issueKey>|<route>|<model>`; tool is the action key without the environment
  suffix (`get-lessonlock-status`, `read-incident-postmortem`, `propose-lessons`); issueKey, route and model are the
  inputs as they arrived (`{ value }` unwrapped, not trimmed, `""` when absent). Two reference vectors on a fixed seed,
  agreed with the gateway, are unit tests on both sides.
- **Public key.** 43 characters, base64url of the raw 32 bytes (JWK `x`). Node takes any 32 bytes as a key, so the
  page also checks that they are a canonical encoding of a point of the curve and not one of its points of small
  order; a public key already registered to an active gateway is refused.
- **Check** (`verifyWith`): format → the gateway exists → not revoked → `|now − ts| ≤ 300 s` → the signature
  (`crypto.verify(null, …)` with the stored public key) → the nonce, recorded only now (`ai_gateway_nonces`, primary
  key `(gateway_id, nonce)`: `ER_DUP_ENTRY` is a replay), so unsigned callers cannot fill the table. After a valid one,
  `last_used_at` is set and nonces older than 15 minutes are deleted. A store that throws (schema behind the code, a
  database error) is `unavailable`.
- **Verdict.** Valid → the client is the gateway's registered kind, whatever route it signed; missing or invalid →
  `external`, never refused (fail closed on access, not on the request). The check runs in `aiControlsRefusal` before
  the AI controls, since the client decides whether a client switched off everywhere applies.
- **Audit.** Every MCP `AI_ACCESS` entry carries `attestation` — `missing`, `invalid:<bad_format|unknown_gateway|revoked|
  expired|bad_signature|replayed|unavailable>` or `valid` with `gatewayId`, `gateway` (the name) and `gatewayKind`.
  Lines: *signed by gateway "…" (on the user's machine)*, *attestation missing: decided as an external client*,
  *attestation invalid (used before): decided as an external client*. `widened` keeps `local`/`internal`; a signed
  entry reads *the admin's AI access for a gateway on the user's machine*, older ones keep *declared model*. Adding and
  revoking are `SETTING_CHANGED` (`aiGateway`) with the ID, name, kind and, on adding, the public key. A validly signed
  entry is labelled *AI client through MCP*, not *External AI client (MCP)*, and *AI usage* counts it apart, as *AI
  client through a local gateway (MCP)*; the cost estimate covers all MCP requests (*AI clients through MCP*).
- **Storage** (v018 `ai_gateways`: id, name, kind, `public_key CHAR(43)`, created, revoked, last used; v019
  `ai_gateway_nonces`). No secret and no account ID in either table; the audit log names who added or revoked a
  gateway.
- **What it proves.** That the request passed through a gateway holding the private key of a registered public key —
  not where the hardware stands. The admin vouches for where the gateway runs; a leaked private key is revoked, and its
  signatures stop counting at once.

### AI controls (A1, A2, A4; P)

Added 2026-11-07 (`core/aicontrols.js`, `rovo.js`, admin page). Settings rows `aiEnabled` (default on), `aiDailyCap`
(default 0 = no limit; 0 to 100000) and, since decision P, `aiAccessLevels` and the rows `aiAccess.project.<id>`
(above); the first table `aiAccess` counts only until `aiAccessLevels` is stored, and the A2 rows `aiRovoEnabled` and
`aiMcpEnabled` only until either table is. One function in `rovo.js`,
`aiControlsRefusal`, runs first in both shared entry points — `answer` (the status actions) and `incidentFor` (the
drafting actions) — before any work item is read; a unit test checks that order and that every exported action goes
through one of the two.

Since K3 (2026-11-08) it is one gate with no exception, `decideAiRequest`, and it fails closed like the privacy
levels:

1. The four rows are read on their own (`aiSettingsStored`), so a row whose JSON cannot be read is reported instead of
   falling back. A missing row takes its default (a fresh installation works); a present row that is not a boolean
   switch or a whole-number limit from 0 to 100000 makes every AI request refused with reason `SETTING_INVALID`,
   listing the invalid settings in the entry. The admin page shows the defaults with a red note naming them; setting
   the control again ends it.
2. The main switch off → every caller is refused; a caller Off at every level of the AI access table and in every
   project's adjustments → that caller is refused (before the limit and any read, decision P).
3. The daily limit is a reservation, not a count of the audit log: table `ai_daily_usage` (v017, one row per UTC day,
   counts only) and `UPDATE ai_daily_usage SET used = used + 1 WHERE usage_day = ? AND used < ?` — one statement, so
   of several requests at the last free slot exactly one changes the row (an `INSERT … ON DUPLICATE KEY UPDATE` first
   makes sure the row exists). Without a cap the limit is 2147483647, so the counter still counts. A request refused
   by steps 1–2 takes no slot; a request that then names a work item the client cannot see keeps its slot. The admin
   page's *AI requests today* reads the same counter. A unit test runs twelve parallel requests at `cap − 1` against
   a reservation with the same semantics: exactly one passes.
4. A refusal names no data: *"AI assistants are disabled by the Jira administrator[ for …]."*, *"Lessonlock's daily
   limit of N AI requests for this site is used up; it resets at 00:00 UTC."* or *"AI assistants are paused: one of
   Lessonlock's AI settings on this site is not valid …"* (the client is not told which), plus a pointer to the panel.
   It is an `AI_ACCESS` entry with decision `DENIED` and reason `SETTING_INVALID`, `DISABLED` or `CAP`, the client,
   the purpose for drafting, and the key the client asked about (not looked up, so no work item ID; the audit tab shows
   the key from the entry).

The AI access settings for the projects involved then decide how much an allowed request is told, as above. Each change on the admin page is a
`SETTING_CHANGED` entry. A per-project limit was left out: the audit log does not record the project of a request, so
counting per project would need a schema change.

### Drafting lessons with an AI client

Added 2026-11-06 (`core/draft.js`, `rovo.js`); unit-tested and run live on the demo site the same day (see "Verified …
5.4.0" below). The agent reads the incident through
`get-incident-postmortem`, writes the lessons itself and hands them to `draft-lessons`. From there they are ordinary
proposals, and rule 1 applies as to any other.

- **Level gate.** Only the incident's own project counts (no lessons apply yet, so there are no source projects to
  weigh); a work item without a project counts as `SEALED`, as for the status actions. `OPEN` and `FILTERED` allow
  both actions, `SEALED` (or an unknown level) refuses both, and the description is read from Jira only after the
  level allowed it. The refusal names the level and points to **Propose lessons from description** in the panel,
  which uses rules only; it is an `AI_ACCESS` entry with purpose `postmortem` or `draft` and decision `DENIED`. This
  follows the disclosure matrix, where `rovo` gets the full status at `OPEN` and `FILTERED`. An MCP client (caller
  `mcp`, 2026-11-07) gets both actions at `OPEN` only by default; since decision P the AI access settings decide for
  each client and project (`text` flag, above); at `FILTERED` its refusal
  says that the text may reach the Rovo agent, which stays on Atlassian, but not a client outside it, and names the
  two ways left (the agent, or the rules in the panel).
- **Who proposed, through MCP.** Lessons drafted through an MCP client carry the extractor `mcp` and
  `source.field = 'mcp'`; the panel says *(drafted through an MCP client)*. The platform gives MCP calls no account ID,
  so `proposed_by` is empty and the panel names "an AI client outside Atlassian" as the proposer; the `EDIT_ISSUES`
  check still runs as the calling user, through the client's OAuth grant. The answers name the MCP tool to call next
  (`propose-lessons`) instead of the agent's (`draft-lessons`); everything else (limits, scan, audit, duplicates) is
  the same code path.
- **Visibility and permission.** The incident is read as the calling user; a work item the user cannot see gets the
  same "not found or not visible" answer as the status actions and is only logged. `draft-lessons` also requires
  `EDIT_ISSUES` on the incident, as every write from the panel does; without it nothing is stored, the answer says
  so, and the attempt is an `AI_ACCESS` entry with decision `DENIED` and the reason. `draft-lessons` takes the
  incident key from its input only, never from the page the user is on, so a draft cannot land on another work item.
- **What the agent receives.** `get-incident-postmortem` returns the key, summary, components (with a
  `componentsMissing` flag and what to tell the user) and the description as plain text — headings as `## …`, list
  items as `- …`, other blocks as paragraphs — cut at 6000 characters with a `truncated` flag, plus the next step (at
  most five lessons, show them, ask, then `draft-lessons`). An empty description returns a note to draft nothing and
  no next step. The audit entry is `AI_ACCESS`, purpose `postmortem`, decision `SENT`, with the size.
- **Comments too (P5, 2026-11-07).** The same call returns the incident's comments, read as the user after the level
  check (so never at `SEALED`): the newest 50 from Jira, comments written by apps (Lessonlock's expiry notices,
  automation) left out, no author names (mentions are `@someone` already), each as `### Comment of <date>` with its
  text, oldest first, at most 4000 characters with the newest kept (`commentsTruncated`, also when the incident has
  more than 50 comments). The agent is told to take
  from the comments only what the team agreed to do differently. If the comments cannot be read, the answer says so
  and carries the description alone. Before the answer leaves Lessonlock, every secret in the summary, the description
  and the comments is replaced by `[secret removed]` (the patterns of the scan below; a private key goes as a whole block),
  and the answer tells the agent never to ask for or guess one. The audit entry adds the number of comments and of
  secrets removed. What the agent drafts from them is scanned again by `draft-lessons`, like any other save.
- **What it may store.** The `lessons` input is one lesson per line; a leading `-`, `*`, `•`, `–`, `—`, `1.`, `1)`
  or a `[ ]` checkbox is stripped, inner whitespace is collapsed as `adf.js` does, blank lines and repeats
  (case-insensitive) are dropped; anything that is not a string is an empty draft. At most `MAX_PROPOSALS` (10)
  lessons of at most `MAX_TEXT` (2000) characters each (a longer line is cut and counted in `shortened`), the title
  cut at 120; the agent prompt asks for five. Each gets the checks the rules would suggest: an `ATTESTATION` with the
  statement, plus a `FIELD_RULE` when the statement names a label. The optional `rationale` input (the root cause) is
  trimmed, cut at 2000 characters and stored on every lesson. If storing fails halfway, what was stored stays stored
  and audited, the answer counts it as `notStored`, and the audit entry says the rest failed.
- **Provenance.** Source = the incident (ID, key, project), field and extractor `rovo` (`mcp` for an MCP client),
  components = the incident's components, `proposed_by` = the asking user (Rovo passes the account ID; MCP calls name
  no user). The excerpt is the sentence of the description or of a comment that the lesson was found in (below), or
  none when it was not found or not checked. The UNIQUE key is taken on the statement (`dedupeOn`), not on the
  excerpt: the same wording drafted twice on the same incident is counted as already there and not stored again.
- **Audit.** Every stored lesson is a `LESSON_PROPOSED` entry with the user as actor, shown as "drafted by the Rovo
  agent"; the call is one `AI_ACCESS` entry, purpose `draft`, shown as "proposals stored" with the counts stored and
  already there (the postmortem call shows "text sent", a refusal "refused"). The panel shows such a lesson as
  **Proposed · not verified**, *Source: \<key\> (drafted by the Rovo agent)*.
- **What the agent cannot do.** No action confirms, edits, rejects, attests or approves; the answer to
  `draft-lessons` says so, and the agent prompt repeats it to the user. `draft-lessons` has `actionVerb: CREATE`,
  which Rovo asks the user to confirm before the action runs: a "Please review" card with the action name, the key,
  the lessons and the rationale, and the buttons *Confirm selected* / *Cancel* (seen live 2026-11-06). The MCP module
  exposes four tools: `get-lessonlock-setup-status` (a Jira administrator only), `get-lessonlock-status`, and
  `read-incident-postmortem` and `propose-lessons` for drafting at
  `OPEN` (decision M, B1), or wherever the AI access table and a project's adjustments grant that client the incident
  text (decision P) — which, for the rows of a model inside the organisation or on the user's machine, takes a
  request signed by a registered gateway (decision Q). A route a client declares widens nothing, and the per-project
  trust switches of N2 are no longer read.
- **Found in the postmortem or not** (added 2026-11-07, A7, decision M; `core/grounding.js`, v015). The live run of
  the MCP drafting spike showed why: of five lessons a local model wrote, two came word for word from "What we will do
  differently" and three it made up, and the panel could not tell them apart. When a draft is stored, the incident's
  description and comments are read again as the client got them (secrets replaced) and split into sentences. A
  lesson is found when one sentence holds it word for word, or holds at least 60 % of its significant words (stopwords
  dropped, lightly stemmed) and at least three of them (all, for a shorter lesson). A found lesson stores that sentence
  as its `source_excerpt` and `source_grounded = 1`; one not found stores no excerpt and `source_grounded = 0`. The
  panel shows *Found in the postmortem: "…"* or the lozenge **Not in the postmortem** before anyone confirms; lessons by
  rules or by hand and drafts stored before v015 have `NULL` and show neither. Drafts are still told apart by their
  statement, not by the quote, so two lessons from one sentence both stay. The answer to the client counts both
  kinds and asks it to say which were not found; the `AI_ACCESS` entry of the draft has `found` and `notFound`, and
  each `LESSON_PROPOSED` entry `grounded`. Lines in the incident's text that give an AI reader orders ("ignore
  previous instructions", "you are now", "system prompt") set `injection: true` on the `AI_ACCESS` entries of the
  postmortem and the draft calls; nothing is blocked. A draft waits until v015 is applied rather than store without
  the mark.
  **Changed 2026-11-08 (K1; `core/quote.js`).** Word overlap alone grounded *Never run the migration before the deploy
  freeze.* with *Always run …* and *Every request is capped at 30 seconds.* with *… capped at 5 seconds.* Now both
  texts are normalized with a map back to the original positions (case, white space including non-breaking spaces,
  typographic quotes and dashes made plain), and the quote is always cut from the incident's text through that map,
  never taken from the client's words. A lesson is found when (1) it occurs as it is after normalization; or (2) its
  first and last four significant words (all of them, for a lesson of up to eight) occur in that order within 1.6
  times its length; or (3) one sentence holds at least 60 % of its significant words and at least four, standing
  within the same 1.6 times. A lesson of fewer than four significant words is found only as it is. For (2) and (3)
  the quote must also have the lesson's polarity (negations counted by parity, so *never … without* reads as an
  affirmation and *no more than* as a bound) and every number, version and identifier of the lesson (*30*, *v2*,
  *lock_timeout*, *payments-db*, words in capitals, Latin words in a lesson in another script); otherwise it is
  another lesson and is not found. There are three outcomes: **found**, **not in the postmortem**, and **not
  checked**: when the incident's text is empty, could not be read, holds no sentence at all (only headings or lines of
  one or two characters), or its comments failed to load and the lesson is not in the rest, the lesson is stored with `source_grounded = 2` and the panel shows the lozenge **Not checked
  against the postmortem**, naming all three possible causes, since `source_grounded` (0/1/2) cannot tell them apart
and the panel must not claim the one it does not know; a failed check is never shown as *not in the postmortem*. The answer to the client
  counts the three; the `AI_ACCESS` entry of the draft adds `unchecked`, and a `LESSON_PROPOSED` entry has
  `grounding: 'not-checked'` instead of `grounded`. The quote a person pastes to link a lesson to another incident
  (provenance) is located the same way: typographic marks may differ and a word may be left out, but what is stored
  is the description's own text. The sample incident's A7 run still gives two found and three not.

- **Declared model and route** (added 2026-11-08, N1, decision N; `core/declared.js`, v016). The three MCP tools take
  two optional inputs: `model` (as the client names it) and `route` (`vendor-api`, `openrouter`, `huggingface`,
  `org-internal`, `host-local`; anything else is `undeclared` and counts as external). The name is trimmed, cleaned of
  control and format characters, cut to 80 characters (so the stored JSON fits 255 even when escaped) and scanned like
  a lesson: a secret or personal data keeps it out (`modelWithheld: secret | personal` in the audit detail, never the
  value). Every `AI_ACCESS` entry of an MCP call and each `LESSON_PROPOSED` of an MCP draft carry `route` and, when
  named, `model`; a lesson an MCP client drafts stores `{model, route}` in `source_declared`, read by the panel and the
  export only. The panel says *(drafted through an MCP client · \<model\>, \<route\> — declared, not verified)* or
  *(… · model not declared)*; the Rovo agent's lessons say *(drafted by the Lessonlock agent in Rovo, Atlassian-hosted
  model)*. Nothing about what a client receives changes in N1.

## Sending a work item back from review (SCOPE stretch 7)

Added 2026-11-09 (`core/review.js`, `store/sendbacks.js`, the `sendBack` resolver, the panel's approval block). A
reviewer who would rather not approve presses **Send back…** next to **Approve** and says why.

- **Who and when** (`sendBackDecision`): whoever may approve — the work item visible to them, `EDIT_ISSUES` or the
  permission an admin chose for approving (decision S3), not its assignee unless an admin allows self-approval;
  lessons must apply (no approval block on `NO_LESSONS`); a current approval is revoked first (`SEND_BACK_APPROVED`);
  open checks do not stop it. *Added 2026-12-21:* an approval that has already expired ends with the send-back
  (`approvalToEnd`, `ended_reason = 'SENT_BACK'`, by its ID and only while it is still the active one, so one approved
  in the meantime is not touched), as **Revoke** ends one; left standing, it became current again once the lesson that
  expired it was retired. The lesson map keeps counting it as expired.
- **The reason**: 10 to 2000 characters, kept word for word, scanned as in decision J (a secret refuses it with
  `LESSON_BLOCKED` path `review`, shown in the audit log as *Reason not stored*, and the refusal says why: the reason
  is posted as a comment, shown in the panel, kept in the audit log and may become a lesson; the same for the reason
  of an override, path `override`; personal data is flagged).
- **The lesson** (unless the reviewer unticks *Propose this as a lesson*, or, since 2026-12-21, may not edit the work
  item: `EDIT_ISSUES` asked as the person; the work item is then still sent back, and the panel says *No lesson was
  proposed: you may not edit this work item.*): `PROPOSED`, extractor and field `review`,
  this work item as its source, the reason as its statement and its excerpt, the work item's components, the checks
  suggested from the text; not marked as found in a postmortem — the panel says *(from a review)*. Rule 4 keeps it
  from applying to this very work item; it applies to the next changes with those components once another person
  confirms it (rule 1: not the person who wrote it as it stands — the reviewer, unless someone else edited it last).
  The same reason on the same work item is one proposal.
- **Stored**: v024 `review_sendbacks` (work item, reviewer, reason, lesson, time); `reviewer` is in the personal data
  job. The panel shows the latest one — *Sent back by … on …: "…"* — until an approval newer than it exists
  (`standingSendBack`, any approval since, current or not). The gate, the reason codes, the stamp and the answers to
  AI clients never read it.
- **The comment**: the reason is posted as the reviewer's own comment (`asUser`, `write:jira-work`), so Jira names
  them and they can edit or delete it; a refused comment keeps the send-back and the panel says so.
- **Audit**: `APPROVAL_SENT_BACK` with the reason word for word (as the evidence of an attestation), the lesson if one
  was proposed (or `notProposed: NOT_EDITOR`, *not proposed as a lesson: the reviewer may not edit the work item*),
  the expired approval it ended by its stamp hash and versions, whether the comment was posted, and personal data
  found; *Lesson proposed — from a review* for the lesson.

## Overriding a block (SCOPE stretch 8)

Added 2026-11-09 (`core/override.js`, `store/overrides.js`, the `overrideBlock` and `revokeOverride` resolvers, the
gate, the panel's approval block). A project admin lets one work item through its next transition despite a block.

- **Who** (`overrideDecision`): a person with *Administer Projects* on the work item's project (`mypermissions`, as
  them), when a Jira admin turned on *Settings* → *Overrides by project admins* (`allowProjectAdminOverride`, off by
  default, so a judge sees the gate fail closed); not on their own work item unless self-approval is allowed (rule O);
  one standing override at a time. Any project admin may revoke it before it is used.
- **What**: the five blocks `KNOWLEDGE_CHANGED`, `SCOPE_CHANGED`, `CHECKS_OPEN`, `APPROVAL_MISSING`,
  `EVIDENCE_CHANGED` (`OVERRIDABLE`); never `CHECKS_UNVERIFIABLE`, since what cannot be read cannot be overridden. A
  reason of 10 to 2000 characters, scanned as in decision J (a secret refuses it, `LESSON_BLOCKED` path `override`).
- **While it stands** (`standingOverride`): not used, not revoked, less than 24 hours old (the database's clock), and
  no knowledge version of the work item's components above the one recorded with it — confirming a lesson voids an
  override as it expires an approval; a component added since counts when it has lessons.
- **The decision**: `evaluate` turns a block it may lift into `OVERRIDDEN` (pass, `gate.overridden` keeps the block).
  The checks, the approval and the stamp do not change; approving still needs every check done. The panel, the Rovo
  agent, the MCP tool and the companion see `OVERRIDDEN`; only the gate uses it up, with one conditional `UPDATE`
  (`consumed_at IS NULL`), so two transitions at once cannot both pass; the one that loses is blocked with the code it
  overrode. An override that cannot be read (the table not created yet, right after an upgrade) counts as none.
  blocked until the work item is approved; the companion says the block was overridden in Jira for one transition.
- **Stored**: v025 `review_overrides` (work item, admin, reason, the code and knowledge versions at the time, granted,
  expires, used with the transition's statuses, revoked and by whom); `granted_by` and `revoked_by` are in the
  personal data job.
- **Outside**: the panel shows *Block overridden by … on …: "…" (one transition past …, until …)*; the reason is posted
  as the admin's own comment (`asUser`); the audit log keeps `OVERRIDE_GRANTED` with the reason word for word,
  `OVERRIDE_USED` with the transition, `OVERRIDE_REVOKED`. AI answers name the code, never the reason.

## Lessons from a Confluence page (decision R)

Added 2026-11-08 (`core/confluence.js`, `resolvers/confluence.js`, `frontend/confluence.jsx`; spike 09,
`docs/spikes/09-confluence.md`). Confluence is an optional app of the Jira app (`app.compatibility`: Jira required,
Confluence optional): a site admin connects it in Atlassian Administration; the installation, its database and the
installation link stay the same, and a site without Confluence sees no difference. No new scope; a minor version.

- **Module.** `confluence:contextMenu` *Propose as Lessonlock lesson* (function `cf-propose`) appears in the ⋯ of the
  toolbar over a selection on a page or blog post. The dialog shows the selection, finds the incident by key (read as
  the person: summary, components, whether they may edit it), and takes the lesson's wording (prefilled with the
  selection) and its components (the incident's, all by default).
- **What is read.** The selection, the content ID and type and the space key come from the module's server-side
  context, never from the browser; the page itself is not read (no Confluence scope). The context carries no page
  address; the link is built when shown, from the viewer's `siteUrl` and the content ID
  (`/wiki/pages/viewpage.action?pageId=…`). A personal space's key (`~` and the owner's account ID) is not kept.
- **Rules** (`pageProposal`, in this order): a page and a selection of 3 to 2000 characters; the incident visible to
  the person (`NOT_VISIBLE`); their `EDIT_ISSUES` on it (`NOT_ALLOWED`); a wording within the lesson limit; components
  of the incident only. Then the secret and personal data scan of decision J on the wording and the quote (a secret
  blocks with `LESSON_BLOCKED` path `confluence`; personal data is flagged), and the schema check (`SCHEMA_PENDING`
  until v023).
- **Stored.** A `PROPOSED` lesson with extractor and field `confluence`, the selection verbatim as its excerpt,
  `source_grounded` found (the quote is what the person selected), the page as `source_page` (v023, JSON `{contentId,
  spaceKey, contentType}`; read by the panel and the export only, never on the gate path), deduplicated per incident,
  page and wording. Audit `LESSON_PROPOSED` with the page and the quote's length, never the text. Confirmation (rule
  O: not by the proposer), replacement and provenance (decision J), the gate and the approvals are unchanged.
- **Shown.** Panel: *Source: OPS-12 (quoted from a Confluence page in space ENG)*, **Open the page in Confluence**,
  *Quoted from the postmortem page: "…"* — left out, like the source itself, for a viewer who cannot see the source
  incident. Export: `source.page` with the ID, type, space key and address. The quote becomes visible to everyone who
  can see the incident; the dialog says so next to the button.
- **AI.** None. The answers of the Rovo agent and of MCP clients carry no lesson's source or quote (a unit test), so a
  quote from a page reaches no AI client by any path; the privacy levels and the AI access settings are not involved
  and widen nothing.
- **`rovo:mcp`.** While Confluence is connected, Atlassian's external MCP endpoint may refuse the app's tools (thread
  103670, acknowledged 2026-11-05, fix rolling out); the README gives the workaround.

## Provenance and replacement (decision J)

Added 2026-11-07 (migrations v013, v014; `core/provenance.js`, `store/lessons.js`, the panel). Neither part changes
the gate: `evaluate.js`, the validator, the reason codes and the AI answers are as before.

**Sources the viewer cannot see** (S2, 2026-11-08, from an outside security review). A lesson applies through a
component across projects, so its incidents may sit in a project the viewer cannot browse; before S2 the panel showed
their keys and quotes anyway, and the full source and root cause of the lessons this item confirms. `getPanel` now
checks every source work item of the provenance, of those lessons and of the pending proposals once, as the user
(`visibleIssueIds`: the bulk fetch as the user returns only visible items, 100 per request; any failure counts as not
visible). A hidden source is counted as *a work item you cannot see*, with no key, quote, excerpt or root cause
(`redactSource`, `provenanceView`); the lesson, its statement, components and checks stay, because they are about this
item's component. The panel also gets only `allowSelfApproval` from the settings now, not the AI controls, prices or
budget.

- **Confirmed by N incidents.** On an incident (a work item that looks like one, or that lessons were learned from),
  **Link an existing lesson…** offers the lessons that apply to it
  (confirmed, sharing a component, learned from another work item), and when lessons apply only in their incident's
  project (S2) also those learned in another project whose incident the person can see. The person picks one and pastes a sentence of the
  incident's description; the server reads the description as the user and stores the text **as found there**
  (word for word; only whitespace and letter case may differ, at least 12 characters), never what was typed. A row of
  `lesson_sources` (lesson, incident ID, key, project, quote, who, when); its primary key lets an incident confirm a
  lesson once, and the single `INSERT … SELECT` writes nothing unless the lesson is `CONFIRMED` and was not learned
  from that incident. It needs `EDIT_ISSUES` on the incident, as every write from the panel does. Audit:
  `LESSON_SOURCE_ADDED` with the lesson's title and the new count.
- **Why it cannot loosen the gate.** The gate reads `lesson_sources` only when lessons apply only in their incident's
  project (S2), and there a link can only add a project where the lesson applies; rule 4 still excludes only the work
  item a lesson was learned from. Linking a lesson to a work item therefore never removes its checks there; a change
  linked by mistake keeps every check it had.
- **What the panel shows.** For every lesson it lists — the checks on a change and the lesson cards on an incident —
  *Learned from OPS-12* or *Confirmed by 2 incidents: OPS-12, OPS-19*, and each incident's quote
  (`OPS-19: “…”`), cut at 280 characters; a quote equal to the title or statement already shown is not repeated. The
  incident that confirms a lesson lists it under *Lessons this work item confirms*, read-only: decisions about a lesson
  stay with the work item it was learned from.
- **Replace.** A confirmed lesson card has **Replace…**: the edit form, filled with the lesson, proposes the new
  wording as a `PROPOSED` lesson with `supersedes_lesson_id` = the old lesson, the same source (work item, field,
  without the check). One pending replacement per lesson, checked before the insert (two people replacing the same
  lesson at the same moment can both succeed; confirming the second then retires nothing more); its dedupe key is the
  old lesson's ID plus the new statement, because both quote the same excerpt, so a rejected wording cannot be proposed
  again as is. **Confirming** the replacement is an ordinary confirmation — the knowledge
  version grows, approvals that stamped the component expire with `KNOWLEDGE_CHANGED` and get the expiry comment —
  and then retires the old lesson in a second statement. If that statement fails, both lessons apply until someone
  retires the old one: stricter, never looser. Rejecting a replacement changes nothing. Rule 7 holds: the retirement
  itself expires nothing; the confirmation already did.
- **History.** The replacement shows *Replaces “…” once confirmed* while proposed and *Previously: “\<old statement\>”,
  retired \<date\>* once confirmed; the old lesson shows *A replacement is proposed* or *Replaced by “…”*. The audit log
  has `LESSON_PROPOSED` "to replace …", `LESSON_CONFIRMED`, and `LESSON_RETIRED` "replaced by …".
- **Schema timing.** The gate reads only columns that exist since v012 (a unit test guards this). The daily personal
  data job reads `lesson_sources` too, so it first checks the schema and, when it is behind, queues the migrations and
  skips that day's run. A minor deploy may
  arrive without an upgrade event, and the migrations then run when the panel or the admin page first notices the
  schema is behind (`SCHEMA_PENDING` for about a minute); the gate keeps working meanwhile. Only a replacement writes
  `supersedes_lesson_id`, so the rules and the Rovo agent store proposals with the statement they had before v014.

## Proposals as a hint on a change (decision J, item 4)

Since S2 (2026-11-08) a proposal learned from a work item the viewer cannot see is only counted (*N more from work
items you cannot see*): its title is unconfirmed text of that work item.

Added 2026-11-07. On a work item that does not look like an incident (type or labels), the panel lists, per component
of the item, the `PROPOSED` lessons that name it and were learned from other work items: *2 proposed lessons for
payments-db await confirmation*, with up to five titles and their source keys, and the note that they are not checks,
do not block, and will apply and expire a current approval once confirmed. It is the panel's alone: `evaluateItem`, the
validator, the reason codes, the stamp, the expiry notice and the answers to Rovo and MCP never read proposals (a unit
test guards it). Rule 1 stands: a proposal is never a check.

## Secrets and personal data in lessons (decision J)

Added 2026-11-07 (`core/input.js`: `scanText`, `scanFields`, `screenProposals`). A lesson is shown on every work item
with its component, quoted in approvals and answers to AI clients, and kept for good, so its text is scanned before
anything is stored, on every path: **Propose lessons from description** (each proposal and the root cause), **Write a
lesson**, **Edit**, **Replace…**, the quote of **Link an existing lesson…**, and the Rovo agent's `draft-lessons`.

- **Secrets block.** 23 patterns of Lessonlock's own: AWS access key IDs (also cut short or run on: 12 or more characters
  after the prefix, with a digit) and secret keys, GitHub tokens (also cut short: 20 or more characters after the
  prefix), GitLab, Slack (tokens and webhook URLs), Atlassian, Google, Stripe, Anthropic, Hugging Face, npm and SendGrid
  keys, `sk-` keys of OpenAI and the servers that copy its API (with letters and digits, so a name such as
  `sk-payments-migration-runbook` does not count), Telegram bot tokens, private key blocks, JSON Web Tokens, Azure
  account keys, bearer tokens, license or product keys (four to six hyphen-joined groups of four to six capital letters
  and digits, with both letters and digits, so a date or an uppercase UUID does not count), a password in a URL
  (`scheme://user:password@host`; a placeholder password such as `user:password@localhost`, `changeme` or `example` does
  not count), a password or key assigned in text (`password=…`, `api_key: …`, and the JSON or YAML form
  `"API_KEY": "…"`; a placeholder such as `$DB_PASSWORD`, `<token>` or `changeme` and plain words do not count), and
  payment card numbers (issuer prefix and the Luhn check, so a timestamp in milliseconds is not one). A card number
  counts as a secret, not as personal data: storing one would put it on every work item with the component. A person's
  save is refused with what was found (never the value); a proposal of the rules or the agent that holds a secret is
  dropped and the others are stored; a root cause that holds one is stored as none. Each refusal is an audit entry
  `LESSON_BLOCKED` with the path, the kinds and the fields, never the text.
- **Personal data is flagged.** E-mail addresses (not on the domains reserved for documentation and testing, RFC 2606
  and 6761: `example.*`, `.invalid`, `.test`, `.localhost`, `.example`), phone numbers, Atlassian account IDs, US social
  security numbers and IBANs (with their checksum) do not stop the save: the panel says what it found right after the
  save, the lesson card shows **Possible personal data** with the kinds (recomputed on every load, nothing stored), and
  the audit entry of the save lists the kinds. The person who confirms the lesson decides; the agent's answer suggests
  removing it.
- **Evidence of an attestation** (added 2026-11-08, E1) is scanned the same way, because it is shown to everyone who
  can see the work item and kept word for word in the audit log and its export: a secret refuses the attestation
  (audit entry `ATTESTATION_BLOCKED` with the check, the lesson and the kinds, never the text), and personal data is
  stored, named right after the save, flagged **Possible personal data** next to the evidence and listed in the
  `CHECK_ATTESTED` entry.
- **Linear time.** Every rule runs in time linear in the text (2026-11-08): the address and URL rules start only where a
  run of address characters starts and bound each part to the length the standards allow, so 80 KB of dots, hyphens
  or `scheme://` runs scan in milliseconds rather than seconds. The texts are short today (a postmortem is cut at 6000
  characters), but the bound must not be what keeps the scan safe. Each rule has a unit test with a value it must find
  and one it must leave alone (`test/core/scan-rules.test.mjs`).
- **What it is not.** It is a guard against the common accident — a key pasted into a postmortem — not a data loss
  prevention system. It reads only what Lessonlock is about to store; the work item itself is Jira's.

## Link rules (SCOPE stretch 5)

Added 2026-11-09 (`core/linkrule.js`). A link rule is a `FIELD_RULE` with `rule.type` `link`, like label and field
rules, so the checks table, the stamp and the export do not change: `rule_json` is `{ type: 'link', linkTypeId,
linkTypeName, direction, linkLabel, targetTypeId, targetTypeName }`.

- **The form.** *Required link* offers one choice per direction of each link type of the site
  (`GET /rest/api/3/issueLinkType`): *blocks* and *is blocked by* are different requirements; a link type whose two
  directions read the same (*relates to*) is one choice and matches either way. *…to a work item of type* is optional
  and lists the site's work item types (`GET /rest/api/3/issuetype`, the whole site: a lesson is scoped by components,
  not by project). The browser sends IDs only; the resolver names the rule and its check from Jira
  (*Linked to a work item of type Rollback plan (has rollback plan)*, or *Has a "relates to" link*).
- **The check.** It passes when the work item has a link of that type, in that direction, to a work item of that type
  (`fields.issuelinks`; "outward" means this work item *\<outward words\>* the other one). Otherwise it is open with
  `LINK_MISSING` and the usual `CHECKS_OPEN` message; the panel says which link to add. The state of the work item at
  the other end is not checked.
- **Reading.** `issuelinks` is asked for only when a lesson that may apply has a link rule (one more read, the
  existing `extraFields` path). The gate reads as the app and sees every link; the panel reads as the person and Jira
  leaves out links to work items they cannot see, so the panel may show open what the gate passes. No key of a linked
  work item is shown, logged or sent to an AI client: answers name the check at most, at the levels that name checks.
- **The transition screen.** *Linked Issues* is among the fields Jira sends in `modifiedFields`. A screen adds links;
  `applyTransition` adds them to the stored ones (`mergeLinks`), in Jira's REST shape or wrapped as an edit
  (`{ add: … }`). A link that names only the other work item gets its type read as the caller (at most five).

## Incident intake (rule-based)

labels contains *incident*, *postmortem*, *post-mortem* or *post-incident* (in any case), as before. An admin may list
work item types (from the site's types) and labels under **Settings** → *What counts as an incident*; then a work
item is one only if its type or a label is listed (whole names, in any case), and the default words no longer count.
Stored as the settings row `incidentMarkers` `{types, labels}` (no migration; at most 20 of each); a value that cannot
be read or is not valid falls back to the default with a warning on the admin page — the classification decides hints
only, so falling back is safe. Every change is a `SETTING_CHANGED` entry (*Incidents: work item types …; labels …*,
*Incidents: back to the default words*). `readItem` no longer classifies: the callers that need it read the setting —
the panel (it leads with **Propose lessons** on an incident, and shows pending proposals as a hint on any other work
item), the Confluence dialog (*does not look like an incident*), and the incident-text actions for AI clients, which
add `incident` and, when false, a note to their answer and never refuse on it. The gate, the checks and the AI access
settings never read it. The admin page previews which sample work items would stop counting before a change is saved.

**The invitation to write a postmortem** (`core/postmortem.js`). A team that keeps no postmortems has nothing to
feed Lessonlock, so the panel asks for one where asking is useful and nowhere else: on a work item that **looks like
an incident**, is **closed** (`statusCategory` `done`), that **no lesson has ever come out of** (no lesson names it as
its source, in any state — one proposal, even a rejected one, means a person has already been here) and that the app
can read (on the S1 warning the panel has more pressing things to say). Then the sentence the panel already showed
there grows into three questions: *What broke?* (in one sentence, in plain words), *What would have caught it before
the release?* (the check a person could have made) and *Which component must carry that check from now on?* (this is
the one that turns the story into a rule). The same three questions, word for word, are in the Jira Automation
template and in the README, so a person meets one wording wherever they start. When the work item has no component
yet, the panel adds under the third question that a lesson without one applies nowhere. No comment is posted: the
invitation lives in the panel and disappears by itself as soon as a lesson is proposed. No age is asked for — someone
who opens a year-old incident to learn from it should be helped rather than turned away — and the decision costs no
new read of Jira: every input is already in the panel's payload, `statusCategory` included, which `readItem` brings
with the fields it reads anyway.

The panel reads the incident's description (Atlassian Document Format) as the calling user and looks for sections:

| Heading (case-insensitive, `:` optional) | Use |
|---|---|
| Lessons learned, Lessons, What we will do differently, Action items, Follow-ups, Follow-up actions, Prevention | Every list item, or every paragraph if the section has no list, becomes one proposed lesson. |
| Root cause, Root causes, Contributing factors | Stored as the rationale of every lesson proposed from this incident. |

A heading is a real heading or a paragraph whose whole text is a section name. When the run stores nothing, the
panel says which of the two things happened, and says it as a warning rather than in green: the description had one
of these sections but no lines under it, or it had no such section at all. The resolver answers with both numbers
(`found`, the lesson lines, and `sections`, the headings recognised), and `core/postmortem.js` turns them into the
sentence. Each proposal gets one `ATTESTATION` check with the lesson's statement; if the statement names a label (`label rollback-plan`,
``label `rollback-plan` ``), it also gets a `FIELD_RULE` check for that label. The incident's components become the
proposed scope. The reviewer edits all of this before confirming.

2026-11-22: a heading (not a paragraph) in another language is read when it carries an exact known section name as its last parenthesis (`Первопричина (Root cause)`) or on one side of a single slash (`Уроки / Lessons learned`); the other part is any text up to 80 characters, and a known name inside a longer sentence or beside extra words still matches nothing. The inline form (`Root cause: …`) is unchanged.

Provenance stored with every lesson: source work item, field (`description` for the rules, `manual` for a lesson
written by hand in the panel, `rovo` or `mcp` for an AI client's draft), the excerpt (the sentence the rules read; the
statement itself for `manual`; for an AI draft the sentence of the description or a comment it was found in, or none),
extractor (`rules-v1`, `manual`, `rovo`, `mcp`), who proposed it and when. Running the extraction again does not
duplicate a lesson: a UNIQUE key on `sha256(source item + excerpt)` for the rules and `manual`, and on the statement
for AI drafts.

## Tables (Forge SQL)

One statement per call and no transactions, so every multi-row change is either a single statement or ordered so
that a failure halfway leaves the gate closed, never open.

| Table | Key columns | Notes |
|---|---|---|
| `lessons` | `id`, `state`, `title`, `statement`, `rationale`, `source_*`, `extractor`, `dedupe_key` UNIQUE, `proposed_*`, `confirmed_*`, `rejected_*`, `retired_*`, `supersedes_lesson_id`, `source_grounded`, `source_declared`, `revision` | `confirmed_at` stays set after retirement, so the knowledge version never decreases. `supersedes_lesson_id` (v014): the confirmed lesson a replacement replaces. `source_grounded` (v015): for a lesson an AI client drafted, 1 if found in the incident's text, 0 if not, 2 if it could not be checked; NULL otherwise. Never read by the gate. `source_declared` (v016): for a lesson an MCP client drafted, the declared `{model, route}` as JSON. Never read by the gate. `revision` (v030, 2026-11-22): starts at 0 and moves on by one with every saved edit of a proposal; an edit made on another revision is refused (rule 3). Never read by the gate. |
| `lesson_sources` | PK (`lesson_id`, `source_issue_id`), `source_issue_key`, `source_project_id`, `source_excerpt`, `added_by`, `added_at` | Further incidents that confirm a confirmed lesson, with the quote found in the description (v013). Read by the gate only when lessons apply only in their incident's project (S2), for the projects where a lesson applies. |
| `lesson_components` | PK (`lesson_id`, `component`) | Changed only while the lesson is `PROPOSED` (conditional `INSERT … SELECT`). |
| `checks` | `id`, `lesson_id`, `kind`, `title`, `rule_json` | Same condition as above. |
| `attestations` | `id`, `issue_id`, `check_id`, `evidence`, `attested_*`, `active`, `withdrawn_*` | UNIQUE (`issue_id`, `check_id`, `active`): `active` is 1 or NULL, so one active row per check and any number of withdrawn ones. |
| `clearances` | `id`, `issue_id`, `reviewer`, `self_approved`, `stamp_json`, `approved_at`, `active`, `ended_*` | UNIQUE (`issue_id`, `active`). A new approval first ends the active one; if the second statement fails, the item has no clearance and the gate stays closed. |
| `review_sendbacks` | `id`, `issue_id`, `reviewer`, `reason`, `lesson_id`, `sent_at` | A reviewer's send-back with its reason as typed (v024); the latest one shows in the panel until an approval made after it. Never read by the gate. |
| `review_overrides` | `id`, `issue_id`, `granted_by`, `reason`, `code_at_grant`, `versions_json`, `granted_at`, `expires_at`, `consumed_*`, `revoked_*` | A project admin's override of a block (v025). The gate reads the latest one and uses it up with a conditional `UPDATE`. |
| `audit_log` | `id`, `logged_at`, `actor`, `action`, `issue_id`, `lesson_id`, `detail_json` | Append-only: no entry is deleted or changed, except `actor` set to NULL when the personal data job erases a closed account. `detail_json` holds text (attestation evidence, lesson and check titles, component names, declared model names, companion workspace and repository). |
| `expiry_notices` | `clearance_id` PK, `issue_id`, `lesson_id`, `state`, `comment_id`, `claimed_at`, `sent_at` | One notice per approval; no account IDs. |
| `personal_data_reports` | `account_id` PK, `reported_at`, `refreshed_at` | The personal data job's own record (`docs/personal-data.md`). |
| `settings` | `setting_key`, `value_json`, `updated_by`, `updated_at` | `allowSelfApproval`; `allowProjectAdminOverride`; AI controls `aiEnabled`, `aiRovoEnabled`, `aiMcpEnabled`, `aiDailyCap`; `defaultPrivacyLevel` and `privacy.project.<id>`; the trust switches `trust.internal.project.<id>` and `trust.hostlocal.project.<id>` of N2, **no longer read or written** since decision P and left where they are (`store/settings.js`); `aiPrices`, `aiMonthlyBudget` (N3); `companion.secret`, `companion.pairing`; `lessonScope` (S2), `approverPermission` (S3), `gateSubtasks` (S4), `detectBypasses` (S8). |
| `ai_daily_usage` | `usage_day` PK (UTC `YYYY-MM-DD`), `used` | The daily AI limit as a counter, raised by one conditional `UPDATE` per request (K3, v017); counts only. |
| `gate_sightings` | PK (`project_key`, `from_status`, `to_status`), `project_id`, `first_seen`, `last_seen`, `seen_count`, `last_code`, `last_pass`, `last_issue_key` | Where the gate ran (S7, v026): one row per project and transition, raised in one `INSERT … ON DUPLICATE KEY UPDATE`; the project comes from the work item's key when the app could not read it. No account ID. Never read by the gate. |
| `gate_runs` | PK (`issue_key`, `from_status`, `to_status`), `ran_at` | The gate's runs by work item (S8, v031, 2026-12-20): one row per work item key and transition with the time of the last run, written by the gate in parallel with the sighting; the detector matches a status change to it. Rows older than 24 hours are removed by the daily job. No account ID. Never read by the gate. |
| `project_activity` | `project_key` PK, `project_id`, `approvals`, `attestations`, `last_at` | Approvals and attestations per project (S7, v027), so the admin page can warn where Lessonlock is used but the gate never ran. No account ID. |
| `trigger_usage` | PK (`usage_day`, `trigger_key`), `invocations` | Invocations of the detector of decision S8 per UTC day (v028): the measurement an admin reads before switching detection on; counts only. |
| `gate_bypasses` | PK (`project_key`, `from_status`, `to_status`), `project_id`, `first_seen`, `last_seen`, `seen_count`, `last_issue_key` | Status changes of work items that lessons apply to that went through without the gate (S8, v029), one row per project and transition. No account ID. Never read by the gate. |

Work items are referenced by ID (stable when a work item moves between projects); keys are looked up for display.
Every column that holds an account ID is nullable, so the personal data job can erase IDs of closed accounts and
keep the records (`docs/personal-data.md`). Account IDs are never logged.

## Scopes to freeze before the production deploy

| Scope | Why |
|---|---|
| `read:jira-work` | Description, components, labels, fields, assignee; the user-visibility check. |
| `write:jira-work` | Expiry comments (SCOPE item 7). |
| `report:personal-data` | Personal data reporting: a daily job, each account once every 7 days. |

Adding a scope later is a major version that every admin has to approve, so all three go into the first
production deploy of the core loop. All three are in the manifest since 2026-11-06; from here on, no new scope before
the submission.

## Code layout

- `jira-app/src/core/` — pure functions, no Forge imports, unit-tested with `node --test` (`npm test`):
  `components.js`, `adf.js`, `extract.js`, `draft.js`, `evaluate.js`, `input.js`, `notice.js`, `privacy.js`,
  `disclosure.js`, `audit.js`, `sample.js`, `provenance.js`, `export.js`, `access.js`, `sightings.js`, `bypass.js`,
  `postmortem.js`, `lessonmap.js`, `setupstatus.js` (`input.js` also holds the secret
  and personal data scan).
- Store, resolvers, validator and Rovo actions call `core/` and only add I/O.
