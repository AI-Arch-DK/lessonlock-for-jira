# Lessonlock for Jira — Privacy Policy

Last updated: 2026-11-06

This policy covers **Lessonlock for Jira** ("the app"), an app for Jira Cloud built on Atlassian Forge. The app runs
entirely on Atlassian's cloud.

## Who is responsible

The app is developed and provided by AI-Arch-DK ("we", "us"). We, and not Atlassian, are responsible for the privacy,
security and integrity of the data that the app processes. Atlassian hosts and runs the app on its Forge platform and
processes this data on our behalf under the
[Forge Data Processing Addendum](https://developer.atlassian.com/platform/forge/resources/Forge-Data-Processing-Addendum.pdf).

Contact: the support contact shown on the app's installation page (the "Get app" page that the installation link
opens).

## What the app stores

When a person presses **Attest** on a check in the Lessonlock panel of a Jira work item, the app stores one record:

- the work item key (for example `PAY-1`),
- the identifier of the check,
- the Atlassian account ID of the person who attested,
- the date and time of the attestation.

Nothing else is stored. The app does not store names, email addresses, avatars or the content of work items.

## What the app reads without storing it

- The key of the work item on which the Lessonlock panel is open.
- When the Lessonlock gate runs on a workflow transition: the work item key and the transition, to allow or block it.
- When a Rovo agent calls the Lessonlock action: the app asks Jira, as the person who is chatting, whether that person
  can see the work item. It reports nothing about work items the person cannot see.

The app's only Jira permission is to read work item data (`read:jira-work`).

## Logs

The app writes operational logs to diagnose problems: event names, work item keys, workflow status IDs, timings and
error details. It does not write account IDs, names, email addresses or work item content to its logs. The Forge
platform adds the site address, the app version and technical request IDs to each entry.

App logs are available to us for 30 days, and only for sites that share log access with the developer. A site admin
can turn log sharing off.

## Where the data is stored

The records are kept in Forge SQL, Atlassian's hosted database for Forge apps, in a separate database for each site
where the app is installed. Forge hosted storage follows the data residency location of your Jira site: if your Jira
data is pinned to a location (for example the EU or the USA), the app's data is held in that location too; otherwise
it is held in regions chosen by Atlassian. The locations and their regions are listed in
[Data residency for Forge apps](https://developer.atlassian.com/platform/forge/data-residency/). Everything the app
stores is in scope for data residency.

## Who receives the data

No one outside Atlassian's platform.

- The app has no permission to reach any service outside Atlassian. It does not call AI models, analytics or any other
  third-party service. If a future version adds optional AI analysis, it will be off by default, and this policy will
  say beforehand what would be sent where.
- We do not sell or share the data.
- We do not read, copy or export the records stored on your site. The Forge developer console shows us the structure
  and size of each site's database, not its contents.
- If your site uses Atlassian Rovo, the Lessonlock agent answers in Rovo chat with the status of the checks. Rovo is
  Atlassian's service; your conversation with it is handled by Atlassian under your agreement with Atlassian.

## Why the data is used

Only to run the app: to record who attested each check and when, to show which checks on a work item are attested, and
to let the workflow gate allow or block the transition.

## How long the data is kept, and how to delete it

- A record stays until the attestation is withdrawn or the app is uninstalled.
- **Withdraw** in the Lessonlock panel on the work item deletes the record, including the account ID.
- **Uninstall**: when a site admin uninstalls the app, Atlassian deletes the app's data. It is first soft-deleted and
  then destroyed at the end of Atlassian's retention period, as described in
  [Data lifecycle for Forge-hosted storage](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/).
  A new installation starts with no data; Atlassian can relink the old data only on request within 21 days of the
  uninstallation.
- Data that the app deletes (for example on Withdraw) is gone for the app at once. Atlassian keeps a soft-deleted copy,
  only to recover from accidental deletion, until the end of the same retention period.
- **Account closure**: Atlassian lets apps learn that an account was closed (the personal data reporting API). The
  current version of the app does not use it yet, so the account ID in an attestation stays until the attestation is
  withdrawn or the app is uninstalled. We will update this section when that changes.

## Your choices and rights

The data lives on your Jira site, and your site admins control it: they can withdraw attestations, remove the
Lessonlock gate from a workflow, turn off log sharing, or uninstall the app. For any question or request about your
data — access, correction or erasure — write to the support contact shown on the app's installation page. As we keep
no copy outside your site, we will tell you how to do it on the site, or change the app if that is needed.

## Security

The data does not leave Atlassian's cloud and is protected by the security measures of the Forge platform described
in the Forge Data Processing Addendum. The app takes the work item key from Jira's server-side context, never from the
browser. If we learn of a security incident that affects the app's data, we will inform Atlassian and the affected
customers as the law and Atlassian's developer terms require.

## Changes to this policy

We will update this policy before releasing a version of the app that stores or sends anything new, and change the
date at the top. Earlier versions are in the history of this file in the app's repository.
