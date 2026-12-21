# Words that look like Jira keys block pull requests (K1)

Status: options considered on 2026-11-21; option (d) was built the same day ("Chosen and built", below). Before the
fix the defect was pinned by `bitbucket-app/test/falsekeys.test.mjs`: four cases marked `todo` (DEFECT K1) that
failed and kept the suite green; they are ordinary tests now.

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
- Which default ships is a choice this option leaves open.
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
  (Measured on 2026-12-09: it does not; such keys block as `NOT_FOUND`. See the last section.)
- Size: about 40 lines in both apps and tests. Deploy order and versioning:
  - one new output in the Jira manifest, to be checked as a minor version with `forge lint -e production --verbose`;
  - deploy the Jira app first;
  - companions that are not updated already honour `pass` and show the code until they learn its words.

## Recommendation

(d) is the only option that clears all four examples without a word list and without passing unknown keys of existing
projects. Its open question, a project hidden from apps, can be measured on the development site before production.
If a change to the Jira app is not wanted before the submission, (c) with *block* as the default plus a README line
that names the behaviour costs nothing in fail-closed, but leaves the demo case as it is. (a) and (b) are not
recommended alone: (a) fails open silently for listed project keys, and (b) does not fix `SHA-256` and loses real
branch keys.

## Chosen and built: option (d), 2026-11-21

Option **(d)** was chosen on 2026-11-21 and is built in both apps. When the companion asks about a key and the Jira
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

**Measured since (2026-12-09, a production installation):** it does not; keys of such a project block as `NOT_FOUND`.
The record is the last section of this document.

## The hidden-project question, checked against the documentation (2026-11-22)

The question left open above — does a project that an organization's data security policy hides from apps answer
404 to the app's project read, so that its keys would pass as `UNKNOWN_PROJECT`? — was taken up on 2026-11-22 by
reading, not by measuring. Three facts, kept apart.

*2026-12-09: the measurement of fact 3 was made; fact 2 is now an observation. This section stays as what was known
on 2026-11-22; the record of the measurement follows it.*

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
   read in the Jira app's log. The Jira app version there must log the project read, which production 3.x does
   not.

## The hidden-project question, measured (2026-12-09, production 4.1.0)

The measurement that fact 3 above asks for, made on 2026-12-09 between 20:34 and 20:43 UTC.

**Where.** A production installation of the Jira app, 4.1.0, installed by the sharing link on the site that was
created that day by an Atlassian account with no history (the second clean test site, 2026-12-09, in the table *What
was checked live* in [the design record](core-loop.md#what-was-checked-live)): Jira on a Standard trial, no Atlassian Guard, Lessonlock the only app
installed. One company-managed project with the sample data; its sample change (component `payments-db`) was cleared
with a current approval and stood in *Done*. No Bitbucket companion is paired with that site, so the companion's
requests were made from a host with the companion's own protocol code (`bitbucket-app/src/core/protocol.js`,
`signedRequest`) and a temporary Ed25519 key added on the admin page's *Bitbucket* tab and revoked afterwards.
Bitbucket took no part.

**What the policy page offered without Atlassian Guard.** Atlassian Administration → *Security* → *Data protection* →
*Data security policy* → the control *Marketplace and custom app access* has two tabs.

- *Custom app controls*, where one app is allowed or blocked, said: *Atlassian Guard required. You need Atlassian
  Guard to manage these controls. Your existing controls remain enforced, but you cannot make changes without an
  active Guard subscription.* It was not used: Lessonlock alone could not be blocked.
- *Default controls* worked on the plan as it was: *Create draft* → *Add override* → the dialog *Select overrides to
  block* listed the site's spaces → the one project → the override read *Blocked · Spaces and projects · 1 project in 1
  Jira instance* → *Activate*, whose dialog said *Activating a data security policy control applies changes
  immediately* and *Overrides 0 → 1 space*. Such an override blocks every Marketplace and custom app in the project.

The control reached an installation made by the sharing link, and it applied at once: the first request, about
fifteen seconds after *Activate*, already got the changed answer.

**What was seen.** The same steps before the override, with it, and after it was removed.

| | Before | With the override | After it was removed |
|---|---|---|---|
| Companion request for the key of the cleared work item | 200 `{"code":"CLEARED","pass":true}` | 404 `{"code":"NOT_FOUND","pass":false}` | 200 `{"code":"CLEARED","pass":true}` |
| Companion request for a mistyped key of that project (`…-99999`) | 404 `NOT_FOUND` | 404 `NOT_FOUND` | 404 `NOT_FOUND` |
| Companion request for `SHA-256` (no such project) | 200 `{"code":"UNKNOWN_PROJECT","pass":true}` | 200 `UNKNOWN_PROJECT` | not asked |
| The Lessonlock panel on the work item | *Ready: every check passes and the approval is current*, `CLEARED`, the stamp | No panel and no apps icon (*View app actions*). Jira's banner above the title: *Can't find something? Some apps are blocked by your admin in this space through a data security policy.* with *View blocked apps* and *Don't show again* | The panel again, the same words and the same stamp; no banner |
| The transition that carries the *Lessonlock gate* (to *Done*) | Allowed (204); app log `gate … "code":"CLEARED","pass":true` | Refused by Jira: HTTP 400, *The transition failed because the app that provided validator "Lessonlock gate" is not allowed to access this project.* The status menu shows the same sentence in a flag *Transition failed*. The gate did not run: no `gate` line in the app log and no new run in *Where the gate has been seen* | Allowed (204); `gate … "code":"CLEARED"` |
| A transition without the gate (*Done* → *In Progress*) | Allowed; a `detector` line in the app log within three seconds | Allowed; no `detector` line: the app got no event for the status change | Not repeated; the gated transition above had its `detector` line |

**The answer to the question.** With the project hidden from apps, the Jira app answered the companion `NOT_FOUND`
for a key of that project: a block, not a pass. `UNKNOWN_PROJECT` is sent only when Jira answers 404 to the app's
project read (`unreadableAnswer`), so the project read of a hidden project did not answer 404, which is what the
*App Access for Jira Cloud REST APIs* page says (*Get project* is not blocked, *Get issue* is). Option (d) loses
nothing there: a pull request that names a work item of a hidden project stays blocked as *not found*, and words like
`SHA-256` keep passing. One limit of the observation: production 4.1.0 logs the outcome of a companion request, not
the status of the project read, so "200" was not seen as a number; what was seen is that the answer was not 404
(anything else maps to `NOT_FOUND`).

**What the app's own log and audit log said.** `forge logs -e production` for those minutes had one `companion` line
per request with the outcomes above (`cleared`, `not-found`, `unknown-project`), and nothing at all for the refused
transition or for the status change made under the override. The admin page's *Audit log* recorded every companion
request (*work item not found: reason code withheld* for the hidden project's key) and the adding of the temporary
key; a refused transition is not an audit entry, with or without a policy. While the override was on, that
tab showed the earlier entries of the hidden project by the work item's numeric ID instead of its key, and *Get
started* showed *Load sample data* as *To do* without the links to the sample work items: the reads the app makes for
the signed-in admin, as that admin, were refused too. Both came back with the override removed. *Where the gate has
been seen* kept the project's row from before and gained nothing: 4 runs before and with the override, 5 after the
gated transition that followed it, so neither refused attempt was a run; the count of status changes received stood
at 3 with the override and at 4 after, so the change made under it was never delivered.

**What this changes beyond the question.** Under such a policy the gate is not what blocks: Jira refuses the gated
transition itself, in its own words, before the validator is asked, and hides the panel. The transition stays
blocked, so nothing gets through unchecked, but `CHECKS_UNVERIFIABLE` and *Lessonlock cannot see … as an app*
(`core/appaccess.js`) were not shown, and the panel's warning cannot be shown there. The texts that name a data
security policy as the first cause of that message describe the message correctly and the screen incorrectly. The
README says what was seen since this record; the gate's message, the panel's warning, the guides
(`docs/guides/setup-admin.md`, `operate-admin.md`, `install.md`, `docs/guide-for-ai-assistants.md`,
`docs/automation/README.md`) and the two skills (`lessonlock-setup`, `lessonlock-admin`) still put the policy first
at the time of this record; the app's texts ship with a deploy.
With this, no case is known in which the gate's own `CHECKS_UNVERIFIABLE` for an unreadable work item is reached on a
live site: neither a permission scheme nor an issue security level hid a work item from the app (decision S1), and a
data security policy is answered by Jira first.

*Later the same day:* the gate's message, the panel's warning, the request for access
(`core/appaccess.js`), those guides and the two skills were reworded. They name the permission scheme and the
security level as what to check and say that a data security policy is not the cause, and the guides give Jira's own
sentence for that case. The app's texts reach users with the next deploy.

**Not measured.**

- The entry in the work item's right-hand column: production 4.1.0 has none (`jira:issueContext` is on development
  only).
- A companion installed in Bitbucket: the requests were signed on a host with the companion's protocol code, so the
  merge check's wording for such a pull request was not seen; by `verdict.js` it is the wording of any `NOT_FOUND`.
- An override for Lessonlock alone (*Custom app controls*): it needs Atlassian Guard.
- The status Jira gave to the app's project read (not logged, see above), and to the work item read.
- The expiry job and its comment, the Rovo agent and the MCP tools on work items of a hidden project.

**What was left on the site.** The override was removed the same way (*Create draft* → *Remove override* →
*Activate*, *Overrides 1 space → 0*); the control reads *Allowed*, overrides 0, and the table's last column is the
check of it. The work item is in *Done* again with the same approval. The temporary key is revoked (a
request signed with it answered 401 `UNAUTHORIZED`; its row stays on the *Bitbucket* tab as revoked) and its private
half is deleted. What cannot be undone: the entries in the app's audit log, the status changes in the work item's
history, and the policy list's *Updated by* column, which names the site's admin instead of *Atlassian* for five
controls since the first draft was made.
