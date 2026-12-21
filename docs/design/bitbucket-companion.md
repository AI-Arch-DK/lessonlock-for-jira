# Lessonlock for Bitbucket — the companion app and its channel to Jira

Status: design, 2026-11-06; the companion ships with the Jira app (decision B). Platform facts checked the same day
are in [the platform facts](../public-guide.md#platform-facts-worth-knowing-before-you-change-something),
`docs/spikes/04-bitbucket-free.md` and `docs/spikes/06-companion-channel.md`.

## Why two apps

One Forge app cannot serve Jira and Bitbucket: multiple-app compatibility covers Jira and Confluence only (App
compatibility page, updated 2026-10-30). Global Apps (EAP) would link Bitbucket as an optional connection, but a deployed
app cannot change its compatibility model, so that would be a new app with a new installation link; a candidate for after
the judging, not before. Hence a Jira app and a Bitbucket companion, each with its own installation link, paired by the
admin after installation.

## What the companion does

| Tier | Feature | Module |
|---|---|---|
| 1 | **Merge check.** Collects the Jira work item keys a pull request names (source branch, title, description, commit messages), asks the Jira app for the reason code of each, passes only when every item is `CLEARED` or `NO_LESSONS`. The message names each item and its code. Fails closed (S1, 2026-11-08): more than 20 keys (`MAX_KEYS`), more than 50 commits (`COMMITS_READ`, one page) or commits that could not be read give `INCOMPLETE`, *Not cleared* with the reason; with no key at all and every commit read it passes, or fails when the workspace option *When a pull request names no Jira work item* is *Fail*. On Free the check warns; on Premium an admin makes it *Required*. | `bitbucket:mergeCheck`, triggers `on-code-pushed`, `on-merge` |
| 2 | **Pairing and dry run.** Workspace settings page: paste the address from the Jira admin page, *Create key pair* and give its public key to the Jira admin page (pairing by public key, 2026-11-08), *Test connection* (a probe about a work item that cannot exist: 404 proves the signature was accepted), options (what to do when a pull request names no work item; merge strategy). **Dry run** (decision B, 2026-11-06): pick a repository and see what the check would report for its ten most recently updated open pull requests, without adding a check and without writing anything; the questions to Jira are audited like the check's own. | `bitbucket:workspaceSettingsMenuPage` |
| 3 | **Pull request card.** The linked work items with their reason codes and a link into Jira. | `bitbucket:repoPullRequestCard` |
| 4 | **Merge with Lessonlock.** On Free, branch restrictions can give merge access to the companion alone (spike 04). The menu item re-evaluates and, when every item is cleared, merges as the app. | `bitbucket:repoPullRequestAction` |
| 5 | Later: re-evaluate open pull requests on a schedule after a knowledge change and post a build status on the head commit. | `scheduledTrigger` |

Out of scope: diff or code analysis, pipelines, anything from Bitbucket back into Jira.

## The channel: a static web trigger

The companion talks to the Jira app through the Jira app's **static** web trigger `lessonlock-companion`
(`manifest.yml`, `urlFormat: v2`). A static web trigger can answer only with outputs declared in the manifest, so the
companion receives exactly one of these bodies and nothing else:

| Output | Status | Body |
|---|---|---|
| one per reason code | 200 | `{"code":"<CODE>","pass":true|false}` — `NO_LESSONS`, `CLEARED` pass; the rest do not |
| `not-found` | 404 | `{"code":"NOT_FOUND","pass":false}` — the work item does not exist or the app cannot read it, in a project that exists |
| `unknown-project` | 200 | `{"code":"UNKNOWN_PROJECT","pass":true}` — the key's project does not exist on the site, so the word is not a work item key (`SHA-256`); passes. 2026-11-21, `companion-key-false-positives.md` |
| `bad-request` | 400 | `{"error":"BAD_REQUEST"}` — signed, but not a valid request body |
| `unauthorized` | 401 | `{"error":"UNAUTHORIZED"}` — unsigned or malformed headers, unknown or revoked key, outside the five-minute window, bad signature, replayed nonce, oversized (over 2 KiB) or not POST |

Consequences, all intended:

- **Only the reason code leaves Jira.** No lesson, check or component names, no evidence, no account IDs. The Jira app
  reads the work item as the app (web triggers carry no user), so the code reaches everyone who can see the pull
  request in Bitbucket, whether or not they may see the work item in Jira: a key in a pull request tells the
  repository's readers that work item's reason code, or that it was not found. Nothing else about it leaves Jira. This
  holds at every privacy level, so the privacy levels (`core/privacy.js`) do not apply to the companion; the admin page
  and the README say so.
- **Runs on Atlassian stays** for the Jira app: a static web trigger is a minor version and no egress. The companion
  itself declares egress to `*.webtrigger.atlassian.app` and is therefore not eligible; that is acceptable for a companion.
- **One work item per request.** A pull request with several keys costs several calls (the companion checks at most
  20; a pull request naming more is not cleared).

### Request

Version 2 (2026-11-08): each companion installation signs with its own Ed25519 private key; the Jira app keeps only the
public key, as for local AI gateways (decision Q).

```
POST <web trigger URL>
x-lessonlock-key:       <key ID: first 32 hex digits of SHA-256 of the raw public key>
x-lessonlock-timestamp: <unix seconds>
x-lessonlock-nonce:     <16 random bytes, base64url>
x-lessonlock-signature: <base64url Ed25519 signature of "v2|<key ID>|<timestamp>|<nonce>|<body>">

{"issueKey":"PAY-48","workspace":"acme","repository":"payments","pullRequest":12}
```

The Jira side (`core/companion.js`) checks, in this order, the shape, a known key that is not revoked, the time (five
minutes either way), the signature over the whole body, and the nonce (once; table `companion_nonces`, kept 15 minutes),
and only then reads the body; every refusal is the same `unauthorized` output. It reads the work item as the app (web
triggers carry no user). Version 1, an HMAC with a shared pairing code, is not accepted any more: the change was a hard
switch, and every paired workspace was paired again (2026-11-08). `workspace`, `repository` and `pullRequest` are the companion's own words for the audit log, shortened to 64
characters; they are never used for anything else.

### Pairing

1. The admin copies the address from the Jira admin page → **Bitbucket** (the page reads it with `webTrigger.getUrl`, no
   CLI needed) into the companion's workspace settings → *Save address*.
2. *Create key pair* on the companion: an Ed25519 pair; the private key (JWK) goes into the companion's Forge KVS secret
   store (`kvs.setSecret`, scope `storage:app`) and no resolver returns it; the page shows the public key (the raw 32
   bytes, base64url) and its fingerprint (the key ID's first 12 hex digits). *Replace key pair* warns first, erases the
   old private key, and the old key should be revoked in Jira.
3. On the Jira admin page the admin pastes the public key with a name (the workspace) → *Add companion key*; both pages
   show the same fingerprint. Table `companion_keys` (v020): key ID, name, public key, added, revoked, last request
   (time, workspace, repository, count); no account IDs (who added or revoked a key is a `SETTING_CHANGED` entry). At
   most 20 active keys; a revoked key cannot be added again. Lessonlock keeps no secret of the companion.
4. *Test connection* on the companion asks about a work item that cannot exist: 404 proves the signature was accepted.

The shared code of version 1 lived in the Jira app's `settings` table (`companion.secret`); migration v022 deletes it.

### Audit

Every accepted request is one `COMPANION_REQUEST` entry: work item, workspace/repository/pull request as named by the
companion, and the code that was sent (`NOT_FOUND` when the item could not be read). Refused requests are only in the
function log, with the reason (`unsigned`, `stale`, `signature`, …) and never with the body.

## Settled in spike 06 (2026-11-06)

- `webTrigger.getUrl` works inside the admin-page resolver; no CLI step for the admin.
- The companion, acting as the app with `write:pullrequest:bitbucket`, merges a pull request into a branch whose merge
  access lists only the app: tier 4 is real. Bitbucket runs the `on-merge` check during that merge too.
- The pull request card and action get only the repository UUID and the pull request number in the resolver context;
  the frontend passes the page address, and the merge check remembers each repository's workspace as a fallback.
- The user's write permission is read through the role-filtered repository list (`role=contributor`, then `admin`),
  because the per-user permissions endpoint is gone and its successor needs the `account` scope.
- Still open: web trigger rate limits for pull requests naming many work items (capped at 20 per pull request).

## Verified on the development site: pairing by public key (2026-11-08)

Both apps deployed to development (about 18:07 UTC); the development workspace was paired again,
as the hard switch requires. Times UTC.

| Time | Step | Result |
|---|---|---|
| 18:08 | First open of the Jira admin page | Once *setting up or updating its database*; migrations `v020_companion_keys`, `v021_companion_nonces` and `v022_drop_companion_secret` applied at 18:08:11. |
| 18:10 | Companion: *Create key pair*; Jira: *Add companion key* | *Added. Fingerprint …: the companion's settings page shows the same one* — the same fingerprint on both pages. |
| 18:11 | *Test connection* | *connected: Jira accepted this companion's key*; the Jira function log shows the probe answered `not-found`. |
| 18:12 | *Dry run* on a repository | 1 open pull request, 1 would be blocked: the work item it names reads `KNOWLEDGE_CHANGED`, as in Jira. |
| 18:12 | Jira: *Revoke*; then *Test connection* | The key's row reads *Revoked …*; the test answers *Jira did not accept the companion's key (pair it again from the Jira admin page)*. |
| 18:13 | Companion: *Replace key pair* (the warning names the old fingerprint and asks to revoke it in Jira), confirm; Jira: *Add*; *Test connection* | A new fingerprint on both pages; *connected*. The revoked key stays in the Jira list. |

Not run live, covered by unit tests on both sides (`jira-app/test/core/companion.test.mjs`,
`bitbucket-app/test/protocol.test.mjs`): the merge check and *Merge with Lessonlock* on a pull request (the same request
path as the dry run), a replayed nonce, a request outside the five-minute window, a version 1 (shared code) signature.

Found and fixed after this run: right after the upgrade, before a key pair existed, the settings page still showed the
last connection test of the shared code (*connected: Jira accepted the pairing code*) next to *Not paired*; and right
after *Create key pair* it said *Paired* although Jira did not know the key yet. A connection test now counts only for
the key it was made with, and the page reads *Not paired* → *Key pair ready* (add the key in Jira, then test) →
*Paired* once Jira accepted the current key, or *Test failed* (`bitbucket-app/src/core/pairing.js`).

## Verified on the development site: the merge check and Merge with Lessonlock on protocol v2 (2026-11-08)

The companion's development installation on the development workspace, paired by public key (protocol v2); the Jira
app on development with the work items of the live check of revoke, retire, scope and evidence changes the same day
(the table *What was checked live* in [the design record](core-loop.md#what-was-checked-live), 2026-11-08). The demo
repository has a branching model with the development branch `main`, and a branch restriction on `main` that lets only
*Lessonlock for Bitbucket* merge or push. The companion's function log was read back. Times UTC.

| Step | Result |
|---|---|
| Blocked: pull request #2 names PAY-5 (`KNOWLEDGE_CHANGED`), **Rerun** of the check (~21:08) | *Lessonlock clearance — Did not pass — Lessonlock: Blocked by Lessonlock: PAY-5: approval expired, a new lesson was confirmed. Details are in the Lessonlock panel on the work item in Jira. This is a recommended check and does not affect merging.* The pull request card: *Blocked · KNOWLEDGE_CHANGED · PAY-5 approval expired, a new lesson was confirmed.* |
| ⋯ → **Merge with Lessonlock** on #2 | The dialog names the pull request, the target `main` and *KNOWLEDGE_CHANGED — Blocked by Lessonlock: PAY-5: …*; its **Merge with Lessonlock** button is disabled. Function log 21:12:03: `ask-jira` PAY-5 `KNOWLEDGE_CHANGED`. |
| Cleared: branch `pay-8-probe` (one file), pull request #3 *PAY-8 probe: no lessons apply* → `main` (~21:10) | Checks panel *1 of 2 checks passed — Lessonlock clearance*; card *Cleared · NO_LESSONS · PAY-8 no Lessonlock lesson applies* (log 21:11:06 `ask-jira` PAY-8 `NO_LESSONS`). |
| ⋯ → **Merge with Lessonlock** on #3 | The dialog shows `NO_LESSONS` with the button enabled; pressed → log 21:12:49 `ask-jira` PAY-8 `NO_LESSONS`, 21:12:52 `merge-check` `on-merge` pull request 3 outcome `CLEARED`, success, 1 key, codes `[NO_LESSONS]`, 21:12:59 merge strategy `merge_commit`, status 200; the dialog *Merged (merge_commit). Reload the page.*; the pull request *MERGED*, closed by *Lessonlock for Bitbucket*. |

The merge as the app runs the on-merge check again (Bitbucket calls it during the app's own merge) and passes it, as in
spike 06 under protocol v1. Left in the demo repository: the probe file merged into `main`, the source branch closed by
the merge; pull request #2 unchanged.

## Verified on production: a fresh Free workspace paired by public key, the block and Merge with Lessonlock (2026-12-09)

The production apps (Jira 4.1.0 on a demo site, the companion as installed by its sharing link from the README) and a
**new Bitbucket Cloud Free workspace** created for this run. The last walkthrough of the companion on production
(2026-11-07, spike 06) used the shared pairing code of protocol v1; this one is protocol v2, and the first on
production since the companion's fixes of 2026-12-03. About 20:30–20:45 UTC.

| Step | Result |
|---|---|
| Install by the sharing link | *Installation successful* on the new workspace. |
| Pairing: the Jira admin page's address → **Save address** → **Create key pair**; in Jira, the public key → **Add companion key**; **Test connection** | The same fingerprint on both pages; *Connected: Jira accepted this companion's key*; the Jira tab lists one active companion. |
| Workspace **Custom merge checks** → Enable; repository → **Add check** → *Lessonlock clearance* → Main branch | Saved; *Required* is disabled (*Premium workspaces only*). |
| Branch restriction on `main`: merge via pull requests only *Lessonlock for Bitbucket* | Saved; the pull request page shows **Approve** and **⋯**, no **Merge** button. |
| Pull request #1 names a change whose approval expired (`KNOWLEDGE_CHANGED`) | Card *Blocked · KNOWLEDGE_CHANGED · \<key\> approval expired, a new lesson was confirmed*; the check failed; ⋯ → **Merge with Lessonlock**: *Blocked by Lessonlock: \<key\>: approval expired, a new lesson was confirmed. Details are in the Lessonlock panel on the work item in Jira.*, its button disabled. |
| Pull request #3 names no work item (default setting *Pass: nothing to check*); ⋯ → **Merge with Lessonlock** → press | *Merged (merge_commit). Reload the page.* |

Seen on the same pull request page and worth knowing: Bitbucket's own banner reads *This pull request is ready to merge —
All of the required pre-merge checks have passed* even while Lessonlock blocks, because on Free the check cannot be
required; the card, the checks panel and the companion's dialog say what Lessonlock decided. Left in place: pull
request #2.
