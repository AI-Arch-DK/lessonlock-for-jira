# Words that look like Jira keys block pull requests (K1)

pinned by `bitbucket-app/test/falsekeys.test.mjs`: four cases marked `todo` (DEFECT K1) that fail today and keep the
suite green until the fix lands.

## What happens

The companion takes every word of the form *capitals, dash, number* as a Jira work item key
(`bitbucket-app/src/core/keys.js:4`), and upper-cases the branch name first (`keys.js:27`). It asks Jira about each
one. Jira's static web trigger answers `{"code":"NOT_FOUND","pass":false}` for a key it cannot read
(`jira-app/manifest.yml`, output `not-found`; `jira-app/src/companion.js:27`), and the verdict counts that as a block
(`bitbucket-app/src/core/verdict.js:81-87`).

| Pull request | Keys taken today | Verdict today |
|---|---|---|
| title *Switch hashing to SHA-256* | `SHA-256` | Blocked: *SHA-256: not found in Jira, or not readable by Lessonlock* |
| branch `release-1` | `RELEASE-1` | Blocked |
| description *The file is UTF-8 and the dates are ISO-8601.* | `UTF-8`, `ISO-8601` | Blocked |
| description *Fixes CVE-2024-1234.* | `CVE-2024` | Blocked: every security fix that cites a CVE |

The README says a pull request that names no work item passes. A judge who opens a pull request about hashing or a
CVE sees Lessonlock block it in the name of a work item that does not exist. Each such word also costs a web trigger
call and an audit entry in Jira (`COMPANION_REQUEST`, key `SHA-256`), and counts towards the 20 keys checked per pull
request.

## The tension

`NOT_FOUND` means *there is no such work item, or the app cannot read it*. Jira answers 404 to the app in both cases,
and the Jira app cannot tell them apart by reading the work item. Blocking on `NOT_FOUND` is fail closed on purpose: a
real work item the app cannot see could be blocked in Jira. The Jira gate behaves the same way: a work item it cannot
read is blocked with `CHECKS_UNVERIFIABLE`. Every fix below decides which unknown keys may pass, and whatever passes
is passed unchecked.

## Measured on the examples

A structural rule, *a key is not followed by `-digit` or `.digit`*, run against the current pattern:

| Text | Today | With the rule |
|---|---|---|
| `release-1.2` (branch), `CVE-2024-1234`, `TLS-1.3` | `RELEASE-1`, `CVE-2024`, `TLS-1` | none |
| `SHA-256`, `UTF-8`, `ISO-8601`, `AES-256`, `X-509`, `RSA-2048`, `RFC-7231`, `PEP-8`, `release-1` (branch) | all taken | all still taken |
| `PAY-48`, `feature/pay-48-index`, `bugfix/ops-12-lock-timeout`, `PAY-48.`, `PAY-48-hotfix` | kept | kept |
| `pay-48-1-retry` (branch) | `PAY-48` | **lost** |

The last row is the price: a branch that names its work item followed by a number would no longer name it, and a pull
request with no other key would pass unchecked.

## Options

**(a) A list of words that are not keys**, in the companion (`SHA`, `UTF`, `ISO`, `CVE`, `RFC`, `TLS`, `AES`, `RSA`,
`X`, `PEP`, …), plus the structural rule above for `CVE-2024-1234`.
- The judge sees: the common words pass.
- Lost: a project whose key is on the list (a team with a project `ISO` or `RFC`) can never be checked from a pull
  request, silently; and the next word nobody listed blocks again.
- Size: about 10 lines in `keys.js` and a test. Companion only.

**(b) The structural rule alone.**
- The judge sees: `CVE-…` and `release-1.2` pass; `SHA-256`, `UTF-8` and `release-1` are still blocked.
- Lost: branches like `pay-48-1-retry` (measured above).
- Size: one line in `keys.js` and a test. Companion only. On its own it does not fix the demo case.

**(c) A companion setting *When Jira does not know a key*: block | ignore**, next to the existing *When a pull request
names no Jira work item*.
- The judge sees whatever the default is.
- With *block* (today's behaviour) nothing is lost and the defect stays as it is.
- With *ignore*, every key Jira cannot read passes:
  - a mistyped real key;
  - a work item the app cannot see;
  - a key from another Jira site.
  Bitbucket then becomes laxer than the Jira gate.
- Size: about 30 lines across the companion's settings, resolver, verdict, settings page and tests, and a README line.
  Companion only.

**(d) Jira tells an unknown project apart.** When the work item cannot be read, the Jira app asks, as the app, whether
the key's project exists (`GET /rest/api/3/project/{projectKey}`). If it does not, the app answers a new static output
`{"code":"UNKNOWN_PROJECT","pass":true}`. `NOT_FOUND` stays a block for keys of projects that exist.
- The judge sees: `SHA-256`, `UTF-8`, `ISO-8601`, `CVE-2024` and `RELEASE-1` pass on any site without projects of
  those keys. A mistyped key in an existing project (`PAY-99999`) still blocks.
- Lost: keys of a project the app cannot see at all pass unchecked. Not measured: whether a project hidden from apps
  (for example by an organization's data security policy) answers 404 to the app. If it does, keys of that project
  pass in Bitbucket, in exactly the projects where Lessonlock cannot work anyway.
- Size: about 40 lines in both apps and tests. Deploy order and versioning:
  - one new output in the Jira manifest, to be checked as a minor version with `forge lint -e production --verbose`;
  - deploy the Jira app first;
  - companions that are not updated already honour `pass` and show the code until they learn its words.


(d) is the only option that clears all four examples without a word list and without passing unknown keys of existing
projects. Its open question, a project hidden from apps, can be measured on the development site before production.
If a change to the Jira app is not wanted before the submission, (c) with *block* as the default plus a README line
that names the behaviour costs nothing in fail-closed, but leaves the demo case as it is. (a) and (b) are not
recommended alone: (a) fails open silently for listed project keys, and (b) does not fix `SHA-256` and loses real
branch keys.

## Chosen and built: option (d), 2026-11-21

app cannot read the work item, the Jira app asks Jira as the app whether the key's project exists
(`GET /rest/api/3/project/{projectKey}`, the part of the key before the last dash; `jira.js` `appProjectExists`). Jira's
404 → the new static output `unknown-project`, `{"code":"UNKNOWN_PROJECT","pass":true}`; 200 → `NOT_FOUND` as before,
so `PAY-99999` in a real project still blocks; anything else (401, 403, 5xx, no answer) → `NOT_FOUND`, fail closed
(`core/companion.js` `unreadableAnswer`, which passes a key on the boolean `false` alone). The project is asked about
only when the work item could not be read, so a readable work item costs no extra call. The audit entry
`COMPANION_REQUEST` records `UNKNOWN_PROJECT` with the word, as it records every code; no account IDs. The companion
passes on `UNKNOWN_PROJECT` with 200 and `pass: true` (`protocol.js`), sets such words aside in the verdict (`verdict.js`
`NOT_A_KEY`): a pull request whose only "keys" are such words reads as *No Jira work item is named … Not work items:
SHA-256 (no such Jira project)*, counts as *name no work item* in the dry run, and still fails where the workspace
requires a work item; next to real keys the words are named after the verdict and never as blocked; the card shows
them with a grey `UNKNOWN_PROJECT` lozenge. A companion from before this change already honours `pass` and shows the
raw code; a Jira app from before it answers `NOT_FOUND` for such a word, which blocks as before. The four examples
above are the tests of `bitbucket-app/test/falsekeys.test.mjs` (no longer `todo`), the Jira side is
`jira-app/test/core/companion-trigger.test.mjs`. `forge lint -e development --verbose` on the manifest with the new
output: a minor version. **Still unmeasured:** whether a project hidden from apps by an organization's data security
policy answers 404 to the app's project read; if it does, keys of such a project pass in Bitbucket. This must be
measured on the development site before the change goes to production.

## The hidden-project question, checked against the documentation (2026-11-22)

The question left open above — does a project that an organization's data security policy hides from apps answer
404 to the app's project read, so that its keys would pass as `UNKNOWN_PROJECT`? — was taken up on 2026-11-22 by
reading, not by measuring. Three facts, kept apart.

1. **It cannot be measured on the development installation.** Atlassian's coverage summary for the *Marketplace and
   custom app access* control (https://support.atlassian.com/security-and-access-policies/docs/app-access-rule-coverage-summary/)
   says the control "can only be applied to private apps in production": a private Forge app installed in its
   development or staging environment cannot be blocked by it, and a Forge app installed from the CLI must be
   shared before the control reaches it. Our development site carries the development installation, so a policy
   created there would not touch Lessonlock, and no 404 can be observed on it. The policy page itself is reachable
   on the Standard plan (the control offers *Create draft* without Atlassian Guard; the same page says "Atlassian
   Cloud: Any plan"); no policy and no override exists on the development organization.

2. **By documentation, not measured: the project read is not blocked.** The reference *App Access for Jira Cloud
   REST APIs* (https://confluence.atlassian.com/display/AAR/App+Access+for+Jira+Cloud+REST+APIs; the page states no
   date) lists *Get issue* (`GET /rest/api/3/issue/{issueIdOrKey}`) and *Get my permissions* among the APIs that
   are blocked when the control applies, and *Get project* (`GET /rest/api/3/project/{projectIdOrKey}`) and *Get
   projects paginated* among the APIs that are not blocked: "when an app is blocked from a project, it can't read
   or write to any of the objects in the project, but it can still read and write to project-level data". If the
   platform behaves as the page says, a hidden project answers the app 200 on the project read, the app keeps
   answering `NOT_FOUND` for keys of that project, and the pull request stays blocked — a block, not a pass. Option
   (d) loses nothing there. This is the documented behaviour; it has not been seen.

3. **What a live measurement needs.** A production installation of the Jira app (the control does not reach a
   development one), a throwaway project on that site, and an override of the *Marketplace and custom app access*
   control that blocks Lessonlock in that project alone; then one companion request for a key of that project,
   version there must log the project read, which production 3.x does not.
