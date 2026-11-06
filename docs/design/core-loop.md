# Core loop — data model and rules

Status: draft, 2026-11-06. Implements SCOPE items 1–6 (incident intake, lesson review, checks, knowledge version,
clearance, enforcement). Item 7 (expiry notice) and the admin page build on the same tables.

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
| `settings` | `name`, `value` | Self-approval, privacy level per project, provider toggles. |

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
production deploy of the core loop.

## Code layout

- `jira-app/src/core/` — pure functions, no Forge imports, unit-tested with `node --test` (`npm test`):
  `components.js`, `adf.js`, `extract.js`, `evaluate.js`.
- Store, resolvers, validator and Rovo action call `core/` and only add I/O.
