# Lessonlock for Bitbucket — the companion app and its channel to Jira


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

Out of scope (SCOPE cut list): diff or code analysis, pipelines, anything from Bitbucket back into Jira.

## The channel: a static web trigger

The companion talks to the Jira app through the Jira app's **static** web trigger `lessonlock-companion`
(`manifest.yml`, `urlFormat: v2`). A static web trigger can answer only with outputs declared in the manifest, so the
companion receives exactly one of these bodies and nothing else:

| Output | Status | Body |
|---|---|---|
| one per reason code | 200 | `{"code":"<CODE>","pass":true|false}` — `NO_LESSONS`, `CLEARED` pass; the rest do not |
| `not-found` | 404 | `{"code":"NOT_FOUND","pass":false}` — the work item does not exist or the app cannot read it |
| `bad-request` | 400 | `{"error":"BAD_REQUEST"}` — signed, but not a valid request body |
| `unauthorized` | 401 | `{"error":"UNAUTHORIZED"}` — unsigned, stale, wrong code, not paired, oversized or not POST |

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
