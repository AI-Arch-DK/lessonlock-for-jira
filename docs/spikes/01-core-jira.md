# Spike 01 — workflow validator, Forge SQL, issue panel

Date: 2026-11-05. App version 3.1.0 in the development environment, installed with `forge install` on a free
developer site; company-managed Kanban space, one work item. Code: `jira-app/src/{db,gate,lifecycle}.js`,
`jira-app/src/resolvers/index.js`, `jira-app/src/frontend/index.jsx`.

## Questions and results

| # | Question | Result |
|---|---|---|
| 1 | Can a `jira:workflowValidator` read Forge SQL and really block a transition? | **Yes.** Jira shows "Unable to change status" with our `errorMessage` verbatim; the card stays in its column. After the attestation the same transition passes; after withdrawing it, it is blocked again. |
| 2 | How long does the validator take? | 481, 555 and 597 ms per invocation, SQL read included (logged by the function). Far below the 25 s function limit. |
| 3 | Does a UNIQUE key reject duplicates, and what does the error look like? | **Yes.** A second `INSERT` for the same (issue, check) fails with `ForgeSQLError`, `code: SQL_EXECUTION_ERROR`, `message: "Unknown SQL execution error"`. The useful part is **`error.context.debug.code === 'ER_DUP_ENTRY'`** (errno 1062, sqlState 23000). The docs sample reads `error.debug.code`, which is the wrong path in `@forge/sql` 4.0.9. Bound values are masked as `?` in the message. |
| 4 | How do schema migrations run? | `avi:forge:installed:app` / `avi:forge:upgraded:app` trigger → queue → consumer running `migrationRunner` (900 s timeout, retries for 60 s). The migration was applied about a minute after `forge install --upgrade`. `@forge/events` 3.x expects `queue.push({ body })`; the docs sample `queue.push({})` is outdated. |
| 5 | Does the UI Kit issue panel work? | **Yes.** It opens from the app icon under the work item title and shows a `DEV` label in the development environment. Three parallel queries: 715 ms on the first (cold) load, 240 ms warm. |
| 6 | How does the validator get into a workflow? | **Manually.** An admin opens the space's workflow, selects the transition and adds the rule "Lessonlock gate". This step must be in the judges' instructions. |
| 7 | What does adding SQL do to versions? | `forge lint` / `forge deploy` require approving `MAJOR_VERSION_RULE` ("change due to usage of core:sql module"), and the site needs `forge install --upgrade`. Include the `sql` module and all scopes in the first production deploy. |
| 8 | Runs on Atlassian? | `forge eligibility` reports version 3.1.0 (with `sql`) as **eligible**. Not a prize criterion in 2026, but a good signal for the trust story. |

## Side findings

- The `jira-issue-panel-ui-kit` template pins prerelease (`-next`) versions of `@forge/react`, `@forge/bridge` and
  `@forge/resolver`; pinned to stable releases instead.
- `forge install` of the development environment warns "development app to a production site" even on a free
  developer site. Expected; no action.
- If the network blocks the CLI's error-reporting host, every command prints `ECONNREFUSED` stack traces. They do not
  affect the result; check the command's own success line.

## Consequences for the build

- Keep the live re-check at transition time and the fail-closed path (SCOPE item 6): it is fast enough.
- Idempotent writes: rely on UNIQUE keys and treat `context.debug.code === 'ER_DUP_ENTRY'` as "already recorded".
- Adopt the install/upgrade trigger → queue → consumer pattern for migrations.
- README for judges: company-managed project, then add "Lessonlock gate" to the release transition by hand.

## Not covered yet

- Validator in a team-managed project (`projectTypes` opt-in).
- What the user sees when the validator function throws or times out (the code returns a fail-closed message, but
  the throw path was not exercised).
- Behaviour after uninstall (docs: the validator evaluates to false).
- Fields edited on the transition screen (`modifiedFields`, needs `read:jira-work`).
