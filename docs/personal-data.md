# Personal data — what Atlassian requires from an app that stores account IDs

Checked 2026-11-06 at the source: developer.atlassian.com (each page's "Last updated" date is given), the Developer
Console of the app, and the Codegeist 2026 rules (read through Devpost). Re-check before relying on it.

## What the app stored and logged at the time of this check (code at `b70cd6c`)

The core loop replaced this schema; what it stores now is in `PRIVACY.md` and `docs/design/core-loop.md`.

- **Forge SQL**, table `spike_attestations`: work item key, check key, `attested_by` = the Atlassian account ID of the
  person who pressed **Attest** (taken from the resolver context, never from the browser), `attested_at`. One row per
  work item and check (UNIQUE key). **Withdraw** deletes the row. Nothing else is persisted: no Key-Value Store, no
  entity properties, no names, emails or avatars, no work item content.
- **Logs**: event name, work item key, workflow status IDs, timings, error details. Forge adds environment, site,
  app version, module, function, invocation and trace IDs (seen in the console on 2026-11-06). No account IDs: the
  attest log has none, and Forge SQL masks bound values in error messages (spike 01).
- **No egress**: the manifest has no `permissions.external`; the only scope is `read:jira-work`. No AI provider is
  called.
- **What the developer can see**: Developer Console → Storage → SQL → Schema details shows, per installation, the
  schema, database size and migration events — not the rows (seen on 2026-11-06). Logs only for sites that share log
  access.

## Sources

| Source (last updated) | What it says | Applies to us |
|---|---|---|
| [Atlassian Developer Terms](https://developer.atlassian.com/platform/marketplace/atlassian-developer-terms/) §9.4–9.5 (effective 2025-12-01) | §9.5: a clear, complete and conspicuous end-user privacy policy that says the developer, not Atlassian, is responsible for the data; what End User Data is accessed, collected and processed; with whom it is shared; in which country or countries it is stored; material changes must be notified. §9.4: end users must agree to the developer's End User Terms. | **Yes.** Codegeist rules §4: use of the developer tools is subject to these terms. "End User Data" is any end-user data the app processes, so this holds whatever we decide about account IDs. |
| [Forge user privacy guide](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/) (2024-10-30) and the [Jira Cloud version](https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/) (2026-11-06) | Atlassian recommends not storing personal data. An app that does must report every stored account ID through the **Personal data reporting API** once per cycle (7 days by default, or the `Cycle-Period` header, and not more often), then erase data of `closed` accounts and erase or refresh data of `updated` ones. It must send the age of the data (`updatedAt` = the oldest time it was retrieved), keep a single copy that can be queried by account ID, not use entity properties for it, erase it on uninstall, and never report the account `unknown`. Test IDs: active `5be24ad8b1653240376955d2`, closed `5be24ba3f91c106033269289`; Atlassian watches for apps that keep reporting closed accounts. | **Yes, if our rows are personal data** (see below). |
| [Forge Privacy API](https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/) (2024-11-08), [Forge scopes](https://developer.atlassian.com/platform/forge/manifest-reference/scopes-forge/) (2025-10-20) | `privacy.reportPersonalData([{ accountId, updatedAt }])` from `@forge/api` returns `[{ accountId, status: 'closed' \| 'updated' }]`. Needs the scope `report:personal-data`. Our `@forge/api` 8.4.0 has it: it POSTs to `/app/report-accounts` through the Forge runtime in batches of 90; 204 means nothing to do. | The tool to use. |
| [App versions](https://developer.atlassian.com/platform/forge/versions/) (2026-10-06) | Adding a scope is a **major version** upgrade: admins must consent. | The scope must be in before the scope freeze. |
| [Scheduled trigger](https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/) (2026-06-17) | Intervals `fiveMinute`, `hour`, `day`, `week`; first run about 5 minutes after deployment. | `week` fits the 7-day cycle (superseded below: the trigger runs daily and keeps the 7 days per account). |
| Developer Console → Distribution (seen 2026-11-06) | Sharing needs Company, a support contact (email or URL), a privacy policy URL and the personal data declaration; Terms of service is optional. The declaration help text says to select Yes when you copy and store personal data associated with user references, naming AccountID as the example, or cache data for more than 24 hours. | We declared **Yes**. |
| [Logging guidelines](https://developer.atlassian.com/platform/forge/logging-guidelines/) (2026-05-22) | Lists the Atlassian account ID as an **indirect identifier** ("log with caution"). The privacy policy should explain logging data. | Keep account IDs out of logs; describe logs in the policy. |
| [View app logs](https://developer.atlassian.com/platform/forge/view-app-logs/) (2026-08-30) | Logs are available for the past 30 days; site admins can turn off log access for the developer. | For the policy. |
| [Hosted storage data lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/) (2026-09-28) | On uninstall the data is soft-deleted, then destroyed at the end of Atlassian's retention period (SOC 2 report); a reinstall can be relinked to it only on a support request within 21 days. Data the app deletes keeps a soft-deleted copy until the same period ends. | For the policy. |
| [Data residency](https://developer.atlassian.com/platform/forge/data-residency/) (2026-09-28) | Forge SQL is stored in the same location as the host Atlassian app and moves with it. The developer must publish which data is in-scope End-User Data. | For the policy: everything we store is in Forge SQL. |
| [Runs on Atlassian](https://developer.atlassian.com/platform/forge/runs-on-atlassian/) (2026-08-24) | Criteria: Atlassian-hosted compute and storage, data residency, admin-controlled egress. Nothing about personal data reporting. | No requirement here; there is no Runs on Atlassian prize in 2026. |
| [Marketplace data privacy guidelines](https://developer.atlassian.com/platform/marketplace/data-privacy-guidelines/) (2026-05-19) | A privacy policy URL is required for a listing. Atlassian may require apps to act on change and delete requests sent through its APIs; ignoring them may get the app de-listed. | Only when listing (decision F: after judging). |
| [Codegeist 2026 rules](https://codegeist2026.devpost.com/rules) (read 2026-11-06) | No privacy or personal-data clause for projects. §4 puts the use of Atlassian developer tools under the Developer Terms; §15 is about entrants' own data. | Only through the Developer Terms. |

## Is an account ID on its own personal data?

The documentation never says so directly.

- Against: the Jira guide's examples of personal data are email, avatar, username and full name. Atlassian staff on
  the developer community said that an account ID alone is not personal data and that such apps may declare "No"
  ([2018](https://community.developer.atlassian.com/t/24926/5),
  [2021](https://community.developer.atlassian.com/t/do-i-have-to-implement-personal-data-reporting-in-my-oauth2-app/54402/9),
  [2022](https://community.developer.atlassian.com/t/what-is-considered-as-a-personal-data-that-the-cloud-apps-can-store/58972/2)).
  These are forum posts, not documentation. A request to reconfirm (2026-02-23) and a new question (2026-08-13) had no
  staff answer on 2026-11-06.
- For: the logging guidelines (2026) call the account ID an indirect identifier, and the console's help text uses
  AccountID as its example.
- Our row is more than an ID: it records that a person attested a given check on a given work item at a given time.

**Decision proposed:** keep the declaration at **Yes** and implement the reporting. It is a small job, it makes the
declaration and the privacy policy true, and it does not depend on how the question above is settled.

## What to do before the submission

| # | Item | Why | When |
|---|---|---|---|
| 2 | A real support contact in Distribution. | Sharing requires the field. | Done 2026-11-06: an email address; the installation link did not change. |
| 4 | Personal data reporting (design below), then update the "Account closure" section of `PRIVACY.md`. | Declared Yes; the guide says every app that stores personal data must report. | Code and policy done 2026-11-06 (`src/personal.js`, migration v011); live test in development pending. Update 2026-12-02: the live test ran the same day on the development site, versions 5.0.0–5.2.0: Atlassian's closed test account was erased everywhere and the active one recorded as reported (`docs/design/core-loop.md`, "Verified on the development site (2026-11-06, versions 5.0.0–5.2.0)"). |
| 5 | Keep account IDs, names and emails out of logs. | Logging guidelines. | Already true; a rule for new code. Update 2026-12-02: still true, and unit tests now hold it for account IDs on a review, a request for access, a refusal and the personal data job. |

Design for item 4 (implemented 2026-11-06):

- Manifest: scope `report:personal-data`, a `scheduledTrigger` with `interval: day`, and a function for it (900 s).
  Daily, not weekly: every change to a scheduled trigger module resets its start time, invocations are spread over
  the interval and may be duplicated, and failed runs are not retried
  ([scheduled trigger](https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/),
  2026-06-17). The cycle is kept per account instead: a run reports only accounts whose last report is at least 7 days
  old, so each account is reported once every 7 days, a new one within a day, and a run after a 429 picks up the rest
  the next day.
- Since 2026-12-20 the same daily function, being the app's one daily job, also removes the gate's runs by work item
  (`gate_runs`, v031) that are older than 24 hours. Those rows hold a work item key, two status IDs and a time, and
  no account ID, so they are not part of the report.
- The job collects the distinct account IDs from every `*_by`, `actor` and `reviewer` column with their oldest
  timestamp (one `UNION ALL` statement; the list is `ACCOUNT_COLUMNS` in `src/core/personal.js`, and a unit test fails
  when a VARCHAR(128) column in the schema is missing from it) and calls `privacy.reportPersonalData` one batch of 90
  at a time. The helper itself would send all batches at once and rejects with the raw response, so on 429 the run
  stops and the next one continues.
- `closed`: erase the account ID from every row but keep the attestation, shown as "former user", as Jira does. Only
  the account ID columns are cleared: text the person wrote (evidence, lesson wording, and their copies in the audit
  log's details) stays, no longer linked to the account.
  Deleting the attestation would silently reopen the gate. So `attested_by` must be nullable in the real schema.
- `updated`: the app keeps no profile data, so there is nothing to refresh. Table `personal_data_reports` keeps, per
  account, when it was last reported and when Atlassian last said "updated"; the next report sends that time as
  `updatedAt`, so the same answer does not come back every cycle. A closed account's row is deleted after its ID is
  erased from every column; if erasing stops halfway, the account is reported again and erased on the next run.
- Test in development with the closed test account `5be24ba3f91c106033269289`: insert a row for it and check that the
  job erases the ID. Do not repeat the test with real closed accounts.
- The new scope makes a major version. Ship it before the last production deploy that the judges will install; the
  existing test installation then needs its admin's consent to upgrade.
- The call goes to Atlassian's own API through the Forge runtime, without an egress permission, so it should not change
  Runs on Atlassian eligibility. Check with `forge eligibility` after adding it.
- Cost: one invocation per installation per day, inside the free allowance.
