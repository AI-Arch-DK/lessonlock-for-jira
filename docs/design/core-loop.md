# Core loop — data model and rules

Status: draft, 2026-11-06. Implements SCOPE items 1–7 (incident intake, lesson review, checks, knowledge version,
clearance, enforcement, expiry notice). The admin page builds on the same tables.

## Words

| Term | Meaning |
|---|---|
| Component | A Jira component **name**, compared after normalisation (trim, single spaces, lower case). Names, not IDs, because incidents and changes usually live in different projects, and every project has its own component IDs. Renaming a component in Jira detaches it from its lessons. |
| Lesson | A statement learned from an incident, scoped to one or more components. States: `PROPOSED → CONFIRMED → RETIRED`, or `PROPOSED → REJECTED`. |
| Check | A concrete condition that a confirmed lesson puts on every work item with one of its components. `ATTESTATION`: a person states it is done and gives evidence. `FIELD_RULE`: a label is present, or a field is not empty — read live from Jira. |
| Knowledge version | Per component: the number of lessons ever confirmed for it. Shown as `payments-db v3`. It only grows. |
| Clearance | A reviewer's approval of a work item, stamped with what was known and attested at that moment. |

## Rules

1. Only a person confirms a lesson. Nothing becomes a check while a lesson is `PROPOSED`, whatever proposed it
   (rules, Rovo, a provider).
2. A confirmed lesson is immutable: title, statement, components and checks are frozen at confirmation. To change it,
   retire it and propose a new one. This is what makes a stamp meaningful.
3. Confirmation needs at least one component and at least one check.
4. Checks that apply to a work item = checks of `CONFIRMED` lessons that share a component with the item, except
   lessons learned from that very item (the incident is not a change to be checked against its own lessons).
   No applicable checks → the gate passes (`NO_LESSONS`): unrelated work is never blocked.
5. A clearance needs every applicable check to pass. The reviewer must not be the assignee, unless an admin allows
   self-approval; an unassigned item can be approved by anyone. Every self-approval is marked in the clearance and
   the audit log.
6. The stamp records: the item's components with their knowledge versions, the IDs of the lessons that applied,
   and the IDs of the active attestations. Clearances are never overwritten: a new approval supersedes the old one,
   a revocation ends it, both stay in history.
7. Retiring a lesson does **not** expire clearances: it removes a check, so an approval given under the stricter

## The gate decision

Evaluated live on every transition by the workflow validator, and the same function drives the panel and the
Rovo action, so all three always agree. First match wins:

| Order | Condition | Result | Code |
|---|---|---|---|
| 1 | No applicable checks | pass | `NO_LESSONS` |
| 2 | A clearance exists, and an applicable lesson is not in its stamp, and that lesson shares a component that was already stamped | block | `KNOWLEDGE_CHANGED` |
| 3 | A clearance exists, and an applicable lesson is not in its stamp, and the lesson's components were all added to the item after the approval | block | `SCOPE_CHANGED` |
| 4 | An applicable check does not pass | block | `CHECKS_OPEN` |
| 5 | No clearance | block | `APPROVAL_MISSING` |
| 6 | An active attestation is not in the stamp (re-attested after the approval) | block | `EVIDENCE_CHANGED` |
| 7 | Otherwise | pass | `CLEARED` |

Expiry (2–3) is reported before open checks because it is the cause: the new lesson's check is open *because* the
lesson is new. Expiry compares lesson IDs, not version numbers, so the panel can show exactly which checks are new
since the approval; the versions in the stamp are for people (`approved at payments-db v2, now v3`).

Any error while reading the data blocks the transition with `CHECKS_UNVERIFIABLE` (fail closed).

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

The notice is for people. The validator never reads `expiry_notices`; a lost or late comment changes nothing at the
gate.

## Admin page

`jira:adminPage` "Lessonlock" (UI Kit), also the app's *Get started* and *Configure* page in Manage apps. Jira shows
it only to administrators, and every resolver checks `ADMINISTER` again, because a resolver can be called without the
page. Three tabs:

- **Get started**: what the app does, the steps a judge follows (component, the validator — a manual step Jira does
  not let an app do, self-approval, sample data, propose and confirm, the blocked transition, the expiry), each with a
  live status where the app can know it (counts of confirmed lessons, approvals and notices; sample work items found
  by the label `lessonlock-sample`).
- **Settings**: self-approval; privacy level per project (`settings` rows `privacy.project.<projectId>`, default
  `FILTERED`, the most restrictive level wins where projects meet). The page says plainly that no AI provider exists
  in this version, so the level changes nothing yet.
- **Audit log**: the latest 50 entries, keys looked up as the admin. An entry without an actor is Lessonlock's own
  (expiries) or belongs to a closed account erased by the personal data job.

**Load sample data** creates, as the admin, an incident (type named like an incident, else a bug) with a postmortem
in the description, and a change (a task, else a story), both with the chosen component and the label
`lessonlock-sample`. It writes no lessons: the judge proposes them from the incident. If sample work items already
exist in the project, it returns them instead of creating more.

## AI clients and privacy levels

Two actions run the same evaluation for AI assistants, so the caller is known from the manifest, not guessed from the
request (spike 05 could tell them apart only by a missing `context.agentId`, which is not documented):

| Action | Reached by | Caller |
|---|---|---|
| `get-lessonlock-checks` | the `rovo:agent` only | `rovo` — AI on Atlassian |
| `get-lessonlock-status` | the `rovo:mcp` tools only | `mcp` — ChatGPT, Claude and other clients outside Atlassian |

The level of an answer is the most restrictive of the work item's project and the source projects of the lessons that
apply (`lessons.source_project_id`, v012; lessons stored earlier get it from their source work item, read as the app,
the first time an AI client asks; an unreadable source counts as SEALED, a work item without a project too).

| Level | `rovo` | `mcp` |
|---|---|---|
| OPEN | SENT | SENT |
| FILTERED | SENT | MINIMIZED |
| SEALED | MINIMIZED | DENIED |

SENT is the full evaluation (lessons, checks, components, versions, approval). MINIMIZED is whether the transition is
allowed, the reason code, a status sentence without names, the approval status and three counts. DENIED names only the
key and the level. Every answer to a visible work item is an `AI_ACCESS` entry in the audit log (client, level,
decision, reason code, size; the actor when the platform names one — MCP calls carry no account ID). Requests about a
work item the user cannot see get the same "not found or not visible" answer as before and are only logged.

The gate path reads `source_project_id` too, so between an upgrade and migration v012 the validator fails closed
(`CHECKS_UNVERIFIABLE`) for the seconds the migration takes.

## Incident intake (rule-based)

The panel reads the incident's description (Atlassian Document Format) as the calling user and looks for sections:

| Heading (case-insensitive, `:` optional) | Use |
|---|---|
| Lessons learned, Lessons, What we will do differently, Action items, Follow-ups, Follow-up actions, Prevention | Every list item, or every paragraph if the section has no list, becomes one proposed lesson. |
| Root cause, Root causes, Contributing factors | Stored as the rationale of every lesson proposed from this incident. |

A heading is a real heading or a paragraph whose whole text is a section name. Each proposal gets one
`ATTESTATION` check with the lesson's statement; if the statement names a label (`label rollback-plan`,
``label `rollback-plan` ``), it also gets a `FIELD_RULE` check for that label. The incident's components become the
proposed scope. The reviewer edits all of this before confirming.

Provenance stored with every lesson: source work item, field, the excerpt as found, extractor (`rules-v1`, `manual`,
`rovo`), who ran it and when. Running the extraction again does not duplicate a lesson: a UNIQUE key on
`sha256(source item + excerpt)`.

## Tables (Forge SQL)

One statement per call and no transactions, so every multi-row change is either a single statement or ordered so
that a failure halfway leaves the gate closed, never open.

| Table | Key columns | Notes |
|---|---|---|
| `lessons` | `id`, `state`, `title`, `statement`, `rationale`, `source_*`, `extractor`, `dedupe_key` UNIQUE, `proposed_*`, `confirmed_*`, `rejected_*`, `retired_*` | `confirmed_at` stays set after retirement, so the knowledge version never decreases. |
| `lesson_components` | PK (`lesson_id`, `component`) | Changed only while the lesson is `PROPOSED` (conditional `INSERT … SELECT`). |
| `checks` | `id`, `lesson_id`, `kind`, `title`, `rule_json` | Same condition as above. |
| `attestations` | `id`, `issue_id`, `check_id`, `evidence`, `attested_*`, `active`, `withdrawn_*` | UNIQUE (`issue_id`, `check_id`, `active`): `active` is 1 or NULL, so one active row per check and any number of withdrawn ones. |
| `clearances` | `id`, `issue_id`, `reviewer`, `self_approved`, `stamp_json`, `approved_at`, `active`, `ended_*` | UNIQUE (`issue_id`, `active`). A new approval first ends the active one; if the second statement fails, the item has no clearance and the gate stays closed. |
| `audit_log` | `id`, `at`, `actor`, `action`, `issue_id`, `lesson_id`, `detail_json` | Append-only. |
| `expiry_notices` | `clearance_id` PK, `issue_id`, `lesson_id`, `state`, `comment_id`, `claimed_at`, `sent_at` | One notice per approval; no account IDs. |
| `personal_data_reports` | `account_id` PK, `reported_at`, `refreshed_at` | The personal data job's own record (`docs/personal-data.md`). |
| `settings` | `setting_key`, `value_json`, `updated_by` | Self-approval, privacy level per project (`privacy.project.<id>`), later provider toggles. |

Work items are referenced by ID (stable when a work item moves between projects); keys are looked up for display.
Every column that holds an account ID is nullable, so the personal data job can erase IDs of closed accounts and
keep the records (`docs/personal-data.md`). Account IDs are never logged.

## Scopes to freeze before the production deploy

| Scope | Why |
|---|---|
| `read:jira-work` | Description, components, labels, fields, assignee; the user-visibility check. |
| `write:jira-work` | Expiry comments (SCOPE item 7). |
| `report:personal-data` | Weekly personal data reporting. |

Adding a scope later is a major version that every admin has to approve, so all three go into the first
production deploy of the core loop. All three are in the manifest since 2026-11-06; from here on, no new scope before
the submission.

## Code layout

- `jira-app/src/core/` — pure functions, no Forge imports, unit-tested with `node --test` (`npm test`):
  `components.js`, `adf.js`, `extract.js`, `evaluate.js`, `input.js`, `notice.js`, `privacy.js`, `audit.js`, `sample.js`.
- Store, resolvers, validator and Rovo action call `core/` and only add I/O.
