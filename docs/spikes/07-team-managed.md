# Spike 07 — the gate in team-managed projects (`projectTypes`)

Date: 2026-11-07. Question: can judges run Lessonlock in a **team-managed** project, so the README no longer has to
send them to create a company-managed one? Two parts: what declaring `projectTypes: team-managed` on the workflow
validator costs (version, editor), and what Lessonlock would actually do in such a project.

Status: **sources read, code traced, manifest change prepared on this branch, live run pending** (needs a development
deploy; the development environment is shared, see "Live run").

## Sources (read 2026-11-07)

| Source | What it says |
|---|---|
| Forge manifest reference, `jira:workflowValidator` (page updated 2025-03-12) | `projectTypes`: `'company-managed'|'team-managed'[]`, optional, default `['company-managed']`; "By default, workflow rules are enabled only for company-managed projects." The new workflow editor supports the module for team-managed workflows "in the same way"; the context then carries the workflow ID and project ID. Still **Preview**. Configuration UIs are Custom UI only; Lessonlock has none (`function` only), so nothing to add. |
| Forge versions page (updated 2026-10-06) | A major version comes from scopes, external or content CSP permissions, a new or dynamic web trigger, licensing, providers. "Forge creates a new minor version whenever you deploy app changes that don't result in a new major version." → adding `projectTypes` is a **minor** version (to be confirmed by the version number the CLI prints). |
| jira.atlassian.com JRACLOUD-85534 "Support app post-functions/validators/conditions in the new workflow editor in Team managed project workflows" | Closed, **Fixed 2025-12-08**. A Jira Cloud engineer: the new editor edits vendor app rules in company-managed workflows, "and we have introduced the option for vendors to enable their rules in TMP workflows" (changelog CHANGE-2870; the entry itself could not be retrieved on 2026-11-07, the manifest reference above is the normative text). |
| Support: *What are Jira components?* | "Jira components are only available in company-managed spaces, and are scoped to the space they're created in." |
| Support: *What are Compass components?* / *Configure Compass components* | "Currently, you can only use Compass components in company-managed, software spaces. They are unavailable for business and service type spaces, and all team-managed spaces." |
| jira.atlassian.com JRACLOUD-92565 "Ability to create components to team-managed projects" | Under Consideration since 2019-02-13; 1 591 votes, 518 watchers on 2026-11-07. |
| Support: *Add or remove workflow rules in team-managed spaces* | Five built-in rule types; rules are added by space administrators ("Administer spaces"); app rules are not mentioned. |

## What Lessonlock does in a team-managed project today (code traced)

- A lesson applies to a work item through **Jira component names**: `src/core/components.js`, `applicableLessons` in
  `src/core/evaluate.js` (rule 4 of `docs/design/core-loop.md`). The work item's components come from the `components`
  field (`BASE_FIELDS` in `src/jira.js`). A team-managed project has no such field, so `item.components = []`, no lesson
  applies, and **every transition passes with `NO_LESSONS`** — the gate would be attachable but would never block.
- The panel says "Lessons apply through components, and this work item has none." (`src/frontend/index.jsx`). A person
  can still write a lesson on an incident there and type component names freely (the components field of the lesson
  editor is a text field), and confirm it; it then applies to company-managed work items with those components, never
  to team-managed ones.
- Sample data needs a component of the chosen project (`src/core/sample.js`, `GET /rest/api/3/project/{id}/components`);
  for a team-managed project the admin page shows "This project has no components" and keeps *Load sample data*
  disabled. The project picker already marks team-managed projects ("— team-managed").
- Compass components would not help: they are also unavailable in team-managed spaces (source above).

So declaring `team-managed` in the manifest changes nothing a judge would notice except that the gate appears in the
team-managed workflow editor and silently lets everything through. On its own it would mislead a judge who attaches it
there and expects a block.

## Options

| | Option | Cost | Note |
|---|---|---|---|
| A | **Keep company-managed only** and state the real reason in the README: lessons are scoped by Jira component, and Jira components exist only in company-managed projects (the current wording blames the validator preview, which is out of date since 2025-12-08) | text only | recommended for the judged build |
| B | Declare `projectTypes: [company-managed, team-managed]` (prepared on this branch) | minor version | pointless without C; harmless (fail-open only where no lesson applies, by rule 4), but misleading |
| D | Compass components as the scope | — | not available in team-managed spaces |

## README lines to change (option A; the README is edited by another branch, so listed here, not changed)

- Lines 40–41: replace "(the workflow validator is a Forge preview feature; team-managed projects are not supported)"
  with "(Lessonlock scopes lessons by Jira component, and Jira components exist only in company-managed projects)".
- Line 250 ("Company-managed projects only (the Forge workflow validator is in preview for team-managed projects)"):
  same reason; optionally add that the Forge validator itself supports team-managed workflows since 2025-12.
- `docs/SCOPE.md` line 80 ("Validator in team-managed projects (opt-in)") → move from stretch to the cut list unless C is
  chosen. `docs/spikes/01-core-jira.md` "Not covered yet" → point here.

## Live run (pending)


1. `forge deploy -e development` from this branch: note the version the CLI prints (expected: next **minor**).
2. On the development site, a **team-managed** Kanban space: Project settings → Workflows → edit → the transition to
   Done → *Validate details*: does **Lessonlock gate** appear (new editor), and can a project admin add it?
3. Move a work item of that space to Done: expected allowed; the gate log line shows `code: NO_LESSONS`.
4. The company-managed sample space still blocks and clears as before (regression).
5. Optional: which fields the team-managed work item carries (`GET /rest/api/3/issue/{key}?fields=components,labels`),
   to confirm `components` is absent rather than empty.

## Verified

- `forge lint`: no issues with `projectTypes` declared. `eslint` and the 81 unit tests pass (nothing in the code depends
  on the project type).

## Not covered

- Everything under "Live run".
- Whether a team-managed project admin (not a site admin) can attach a Forge validator in the new editor.
