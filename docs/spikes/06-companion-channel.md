# Spike 06 — The Bitbucket companion end to end: channel, pairing, check, card, merge

> Note, 2026-11-08: the pairing protocol in this record is version 1 (a shared pairing code, HMAC). Since 2026-11-08
> the companion pairs by its own public key (protocol v2); see `docs/design/bitbucket-companion.md`.

Date: 2026-11-06. Lessonlock for Jira development 5.5.0 → 5.6.0 on the development site; Lessonlock for Bitbucket
development 3.0.0 → 4.1.0 on a **Free** workspace with one private repository and pull request #1 (from spike 04,
with `main` merge access restricted to the companion). Design: `docs/design/bitbucket-companion.md`.

## Questions and results

| # | Question | Result |
|---|---|---|
| 1 | Is a static web trigger with fixed outputs enough for the channel, and does it keep Runs on Atlassian? | **Yes.** `forge deploy` of the Jira app with the `webtrigger` module (`urlFormat: v2`, `response.type: static`, 11 outputs) was a **minor** version and reported "eligible for the Runs on Atlassian program". The handler returns `{ outputKey }` and the platform sends the body from the manifest. |
| 2 | Does `webTrigger.getUrl` work inside an admin-page resolver? | **Yes.** The Bitbucket tab shows the installation's URL (`https://<installation>.webtrigger.atlassian.app/public/<token>`) without any CLI step. |
| 3 | Does the protocol behave as designed? | Checked from the host with signed requests: unsigned, GET, wrong code and a 10-minute-old timestamp → 401; signed but invalid body → 400; signed probe key → 404 `NOT_FOUND`; signed `PAY-5` → 200 `KNOWLEDGE_CHANGED`, `PAY-4` → `CHECKS_OPEN`, `PAY-1` → `NO_LESSONS`. Each accepted request is an audit entry "Bitbucket companion request" with the workspace, repository, pull request and the code sent; 0.2–0.9 s per call after warm-up. |
| 4 | Does the companion reach the web trigger with `permissions.external.fetch.backend` = `*.webtrigger.atlassian.app`? | **Yes.** The string form of the entry is deprecated (`forge lint` warning); the object form `{ address, inScopeEUD }` passes. Deploying it was a major version; `forge install --upgrade` listed the new scopes and "webtrigger.atlassian.app". |
| 5 | Pairing UX | Jira: *Generate pairing code* shows the code once and an 8-character fingerprint afterwards. Bitbucket: Workspace settings → Forge Apps → *Lessonlock* → paste → *Save pairing* → *Test connection* → "Connected: Jira accepted the pairing code"; the Jira tab then shows "Last request from `<workspace>/…`; N requests". Fingerprints match on both sides. |
| 6 | What does the pull request card / action context contain? | Only `pullRequest.id`, `repository.uuid` and `type`. **No workspace and no page address** in the resolver context. The frontend's `useProductContext().extension.location` does carry the page URL, so the UI passes it to the resolver, which parses workspace and repository slugs from it; the merge check (whose event has `workspace.uuid`) remembers the mapping in KVS as a fallback. |
| 7 | KVS keys | Keys must match `^(?!\s+$)[a-zA-Z0-9:._\s-#]+$`: a repository UUID in braces is refused. Stripped. |
| 8 | Can the check be re-run without a push on Free? | **Yes.** The pull request's checks panel has a **Rerun** button for the custom check. |
| 9 | Does the merge check work end to end? | With the title `PAY-5 add index to orders`: Rerun → `on-code-pushed` → check fails with "Blocked by Lessonlock: PAY-5: approval expired, a new lesson was confirmed. Details are in the Lessonlock panel…"; the card shows **Blocked · KNOWLEDGE_CHANGED**; *Merge with Lessonlock* shows the same and keeps its button disabled. |
| 10 | **Can the app merge through REST while only the app has merge access to `main`?** (open since spike 04) | **Yes.** With the title `PAY-1 …` (`NO_LESSONS`), *Merge with Lessonlock* → `POST …/pullrequests/1/merge` as the app with `merge_strategy: merge_commit` → HTTP 200, the dialog says "Merged (merge_commit)". Bitbucket ran the `on-merge` check during the app's own merge (CLEARED). The Merge button stays hidden for people, so on Free the companion is a real gate. |
| 11 | How to check the user's write permission? | `GET /2.0/user/permissions/repositories` no longer exists (404 "There is no API hosted at this URL", although it is still widely quoted); `GET /2.0/user/workspaces/{workspace}/permissions/repositories` exists but needs the `account` scope as well. Used instead: `GET /2.0/repositories/{workspace}?role=contributor&q=uuid="{…}"`, then `role=admin`, as the user (`read:repository:bitbucket`). |

## Production walkthrough as the judge (2026-11-07)

Lessonlock for Jira production 3.4.0 on the judge's site (a second account, Free Jira, no Rovo) and Lessonlock for
Bitbucket production 2.0.0 installed by its sharing link on a **new Free workspace** of that account:

1. The installation page lists the scopes and "Share data with 1 domain outside of Atlassian"; install took seconds.
2. Jira admin page → Bitbucket tab → pairing code; Bitbucket → Workspace settings → Forge Apps → Lessonlock (production
   shows the plain name; the page is also reachable at `/workspace/settings/forge/<appId>/production/lessonlock-settings`)
   → Save pairing → Test connection → *Connected*. The Jira tab then shows "Last request from `<workspace>`".
3. Workspace settings → Workflow → Custom merge checks → Enable: the app is listed, *Add check* disabled at workspace
   level (Free). Repository settings → Custom merge checks → Add check → Lessonlock clearance → Main branch → Save
   ("Not required").
4. A README edit committed to a new branch with "Create a pull request" → pull request #1 titled `PAYM-3 …`
   (a work item of the judge's site): the pre-merge check passed (`CLEARED`), the card said **Cleared · PAYM-3 cleared**.
5. Branch restriction on `main`: merge access only *Lessonlock for Bitbucket* (offered in the picker as "Forge app").
   The Merge button disappeared for the workspace admin; ⋯ → **Merge with Lessonlock** → "Merged (merge_commit)";
   the pull request shows *Closed by: Lessonlock for Bitbucket* and **2 of 2 checks passed** (the on-merge run too).

Nothing in the companion needed a change for production; the README's step 2 gained the exact menu path.

## Dry run on the settings page (2026-11-07, development)

Decision B's dry run: on the workspace settings page, pick a repository and see what the check would report for its
open pull requests, with no check added. The settings page's resolver context carries `workspace.uuid` and `type` only;
the frontend passes the page address, whose first path segment is the workspace slug (used for the audit log in Jira).
Verified on the development workspace with one open pull request titled `PAY-5 …`: "1 open pull request: 1 would be
blocked", row `#2 … fail, PAY-5: KNOWLEDGE_CHANGED`; the Jira audit log got the same companion request as a check would
produce. Ten most recently updated open pull requests at most, each evaluated like the check (up to 20 work items).

## Versions and scopes at the end of the spike

- Jira app: `webtrigger` module, no new scopes, no egress; minor.
- Companion: `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:repository:bitbucket`, `storage:app`;
  egress `*.webtrigger.atlassian.app`; not eligible for Runs on Atlassian (expected).
- Module names in Bitbucket carry the environment in brackets ("Lessonlock (default)", "Merge with Lessonlock
  (default)") for a development installation; production shows the plain name.

## Not covered

- A pull request naming many work items (one web trigger call each; the companion caps at 20).
- Required checks and `on-reviewer-status-changed` (Bitbucket Premium).
- Re-evaluating open pull requests after a knowledge change in Jira (tier 5, build status) — the next push, Rerun or
  the merge attempt re-checks; nothing updates the check on its own.
