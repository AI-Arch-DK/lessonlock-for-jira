# Spike 04 — Bitbucket Free: merge checks and app-only merge access

Date: 2026-11-06. Companion app "Lessonlock for Bitbucket" (`bitbucket-app/`), development environment, installed
with `forge install --product bitbucket --site https://bitbucket.org/<workspace>` on a **Free** workspace. One private
repository, one pull request from a feature branch into `main`. The merge check always fails on purpose.

## Questions and results

| # | Question | Result |
|---|---|---|
| 1 | Can custom merge checks be enabled on Free? | **Partly.** Workspace settings → Workflow → Custom merge checks → Enable works. Adding a check at **workspace or project level is Premium-only** ("Upgrade to premium to add checks at the workspace and project level"). At **repository level** the check can be added. |
| 2 | Can the check be Required on Free? | **No.** In the Add check dialog the *Required* box is disabled with an upgrade marker. The dialog shows the check types taken from the manifest triggers: `pre-merge` (`on-code-pushed`) and `on-merge`. |
| 3 | What does a failing check look like on Free? | The PR sidebar shows "0 of 2 checks passed", the failed pre-merge check and the on-merge check that will run. The banner still says **"This pull request is ready to merge"** and the Merge button stays active: advisory only. |
| 4 | What does the merge check receive? | Event keys: `workspace`, `repository`, `pullrequest` (only `id`), `trigger` (`{ type: 'on-code-pushed' }`), `context`, `contextToken`. No branch names in the payload → fetch PR details through the API. |
| 5 | Can a Forge app be added to branch-restriction merge access on Free? | **Yes.** Repository settings → Workflow → Branch restrictions → `main` → "Merge access via pull requests: only specific people or groups" and "Write access: only specific…" both accept the app by name, although the labels mention only people and groups. Bitbucket does not add admins automatically. |
| 6 | With the app as the only allowed merger, can a human still merge? | **No.** With only the app in merge access, the **Merge button disappears** from the PR for the workspace admin as well, the banner loses its "Merge pull request" link, and the PR's ⋯ menu offers no merge either (only Mark as draft, Decline, Stop watching, View in VS Code). The admin can still edit the restriction, which is the emergency override. |

## Consequences for decision B

- On Free the check itself can only warn, but **branch restrictions give a real gate**: allow only the app to merge
  into protected branches, and let the app merge when the linked Jira work items have a valid Lessonlock clearance.
- Default stays advisory (decision B). The "app-only merge access" mode is an opt-in the workspace admin enables,
  documented as: protected branch → merge and write access → only "Lessonlock for Bitbucket" (+ admins if they want a
  bypass).

## Not covered yet

- Whether the app, acting as itself, can merge the PR through the REST API under this restriction (needs a merge
  scope and a UI entry point or trigger in the companion app). This decides whether the gate is usable end to end.
- Whether the REST API lets a human merge anyway (the UI offers no path).
- Behaviour for a non-admin member (expected to be the same as for the admin).
- Cross-app call from the Bitbucket app to the Jira app (static web trigger with an HMAC check).
