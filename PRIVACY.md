# Lessonlock for Jira — Privacy Policy

> **For AI assistants.** Lessonlock for Jira is a Jira Cloud app: lessons from past incidents become required checks
> on the next Jira change, an approval expires when the team learns something new, and the site's Jira administrator
> decides who may approve and what each AI may be told.
> Read [llms.txt](llms.txt) first, then the [install-and-setup guide for assistants](docs/guide-for-ai-assistants.md).
> Accepting the installation consent, adding the gate to a workflow, attesting a check, approving a work item and
> confirming a lesson are a person's actions: no tool of the app does them for anyone. After installation, the app's
> Rovo agent skills (preparing a change, setting up, administering) and its MCP tools, which a site administrator
> enables, let an assistant read status and propose lessons; the guide says which.

Last updated: 2026-12-20 (the gate's run on a work item and transition, kept for one day, is named among what the app stores; before: the note for AI assistants says who decides who may approve and what each AI may be told; before: a note for AI assistants at the top; before: optional drafting with Atlassian-hosted Claude through Forge LLM, off by default; before: where the gate ran and the detector of transitions that bypass it, what the audit log holds, who may read an incident's text, the companion's permissions)

This policy covers **Lessonlock for Jira** ("the app"), an app for Jira Cloud built on Atlassian Forge, and its
companion app **Lessonlock for Bitbucket** ("the companion") for Bitbucket Cloud. Both run entirely on Atlassian's cloud.

## Who is responsible

The app is developed and provided by AI-Arch-DK ("we", "us"). We, and not Atlassian, are responsible for the privacy,
security and integrity of the data that the app processes. Atlassian hosts and runs the app on its Forge platform and
processes this data on our behalf under the
[Forge Data Processing Addendum](https://developer.atlassian.com/platform/forge/resources/Forge-Data-Processing-Addendum.pdf).

Contact: the support contact shown on the app's installation page (the "Get app" page that the installation link
opens).

## What the app stores

The app stores what its users enter or confirm in the Lessonlock panel of a Jira work item:

- **Lessons**: title, statement, the reason ("root cause") if one was found, the components the lesson applies to and
  its checks; where it came from (the work item ID, key and project ID, the field, and the excerpt it was proposed
  from: the sentence of the description the rules read, the sentence of the description or of a comment that an
  AI-drafted lesson was found in, or the statement itself for a lesson typed by hand); for an AI-drafted lesson,
  whether it was found in the incident's text, and, if an MCP client drafted it, the model and route the client
  declared; for a lesson proposed from a Confluence page, the text the person selected as its excerpt and the page's
  ID, type and space key (no key for a personal space, whose key names a person); its state; and the Atlassian
  account IDs of the
  people who proposed, confirmed, rejected or retired it, with the times; and, for a lesson written to replace another
  one, which lesson it replaces. When the app reads a description, a mention of a person is stored as "@someone", not
  as the person's name.
- **Further incidents that confirm a lesson**: when a person links a lesson to another incident, the incident's work
  item ID, key and project ID, the sentence of its description that the person chose as evidence (as it stands in
  the description), the account ID of that person and the time.
- **Attestations**: the work item ID, the check, the evidence text the person typed, the account ID of the person and
  the time; if the attestation is withdrawn, the account ID of the person who withdrew it and the time.
- **Approvals**: the work item ID, the account ID of the reviewer, the time, whether the reviewer was the assignee, and
  a stamp of what the approval covered (component names with their knowledge versions, and the identifiers of the
  lessons and attestations); when the approval ends, the reason, the account ID of the person who ended it and the
  time.
- **Send-backs from review**: when a reviewer sends a work item back instead of approving it, the work item ID, the
  account ID of the reviewer, the reason they typed (scanned like a lesson: a secret is refused) and the time; the
  reason is also the excerpt of the lesson it was proposed as, unless the reviewer unticked that, and it is kept word
  for word in the audit log, as the evidence of an attestation is.
- **Overrides of a block**: when a project admin overrides a block (off unless a Jira admin allows it), the work item
  ID, the admin's account ID, the reason they typed (scanned like a lesson: a secret is refused; kept word for word in
  the audit log), the reason code and knowledge versions at the time, when it lapses, when it was used and by which
  transition, and, if it was revoked, the account ID of the person who revoked it.
- **Expiry notices**: when the app comments on a work item because its approval expired (see below), the identifiers
  of the approval, the work item, the lesson and the comment, with the times. No account IDs.
- **Where the gate ran, and what went past it**: for each project and transition, when the app's workflow rule first
  and last ran there, how often, its last reason code and the key of the last work item; per project, how many
  approvals and attestations happened there and when the last one did; and, when a Jira admin switches the detector
  of transitions that bypass the gate on, for each project and transition, when a work item that lessons apply to
  changed status without the gate, how often and the key of the last one. For that detector the app also keeps, for
  one day, when its workflow rule last ran on a work item and transition: the work item's key, the two status IDs and
  the time. The detector also counts, per day, how often Jira invoked it. No account IDs: who moved a work item is in
  Jira's own history.
- **Audit log**: one entry per action above — the account ID of the person, the action, the time, the work item ID
  and lesson identifier, and the details of the action. The details hold text: the evidence of an attestation as the
  person typed it, the titles of the lesson and check concerned (and of the lesson a replacement replaces), component
  names with their knowledge versions and the approval stamp, project keys and model names in setting changes, and
  the Bitbucket workspace and repository that a companion request named. Entries for expired approvals are made by
  the app and hold no account ID. A request from an AI client (below) about a work item the person can see is an
  entry too: which client, the privacy level, what was sent and its size, the model the client declared, and the
  account ID of the person when the platform names one. A request that names no work item or one the person cannot
  see, and one that ends in an error, leaves no entry (at most an operational log line, see "Logs"); it still counts
  against the daily limit. A call of Atlassian-hosted Claude for drafting (below) is an entry too: the model, the
  privacy level, the number of tokens in and out, how long it took, how it ended and how many lessons it stored, with
  the account ID of the person who asked; a refused call is an entry with the reason. Neither holds the incident text
  or the model's answer.
- **Settings** chosen by an admin — whether one person may confirm their own proposals and approve their own work
  items, the privacy level of each Jira project (by
  project ID) and the level of projects without one, the AI controls (the main switch, the AI access table of what each
  kind of AI client may get at each level and its adjustments per project, by project ID and key, the daily limit),
  and the model prices and monthly budget for the AI cost
  estimate, and whether drafting with Atlassian-hosted Claude is on with its daily limit of calls — with the account
  ID of the person who last changed each one and the time.
- **Local AI gateways**, if an admin registers any: the name the admin gave each, where it runs (the user's machine or
  inside the organisation), its public key (the gateway signs requests with a private key that never leaves it; the
  app stores no secret), when it was added, revoked and last signed a request, and for 15 minutes the one-time values
  of its signed requests so a signature cannot be used twice. No account ID: who added or revoked a gateway is in the
  audit log.
- **Bitbucket pairing**, if an admin pairs the companion: the companion's public key (not a secret) with the name the
  admin gave it, when it was added or revoked, and what the companion said about itself on its last request
  (workspace and repository names, the time and a count), plus the one-time numbers (nonces) of its signed requests
  for 15 minutes. Who added or revoked a key is in the audit log. Each accepted request of the companion is an audit log
  entry: the work item key, the workspace, repository and pull request number the companion named, the key's name and
  the reason code that was sent. The companion, on the Bitbucket side, stores its private key in its own secret store
  (it never leaves Bitbucket), the public key, the address of the Jira site, the options a workspace admin chose, the
  result of the last connection test and which workspace each repository belongs to; it reads pull request titles, descriptions, branch names and
  the messages of up to 50 commits to find work item keys and stores none of that text, and no account IDs.
- **Personal data reports**: for each account ID above, when the app last reported it to Atlassian and when Atlassian
  last said the account was updated (see "Account closure" below).

Before it stores the text of a lesson, a quote or the evidence of an attestation, the app scans it for secrets (access
keys, tokens, private keys, passwords, payment card numbers) and refuses to store text that holds one; the audit log
then records what kind of secret was found and where, never the secret. Text that looks like it holds personal data (an
email address, a phone number, an account ID) is stored, and the panel flags it for the person who confirms the lesson,
or next to the evidence of an attestation. A refused attestation is an audit log entry with the check, the lesson and
the kinds of secret found, never the text.

The app does not store the names, email addresses or avatars of its users. It stores text from work items only as
described above: the excerpts and statements of lessons, the sentences quoted as evidence that an incident confirms a
lesson, and the evidence people type, with the copies of titles and evidence that the audit log keeps.

## What the app reads without storing it

- The work item on which the Lessonlock panel is open: summary, type, project, components, labels and assignee, to
  decide which lessons apply; its description only when a person presses **Propose lessons from description** or
  **Link an existing lesson…** (to find the quoted sentence in it), or asks the Lessonlock agent in Rovo or an
  external AI client for its text to draft lessons from, or presses **Draft with Forge LLM**, and in those cases also
  its comments (without their authors;
  secrets are replaced before the text goes to the AI client; the sentence an AI-drafted lesson was found in is stored
  with that lesson, see above) (see "AI assistants and privacy levels"); and any field that a check of a confirmed
  lesson names.
- Whether the person using the panel may edit the work item: changes in the panel require that permission.
- On a Confluence page, if an admin connected Confluence and a person chooses **Propose as Lessonlock lesson**: the
  text they selected and the page's ID, type and space, as the context menu passes them; the app has no permission to
  read anything else of the page and does not. The incident they name is read as that person, with whether they may
  edit it. The selected text then becomes the lesson's quote, visible to everyone who can see the incident in Jira and
  in its Lessonlock panel, whatever the page's own restrictions; it is never sent to an AI assistant.
- When the Lessonlock gate runs on a workflow transition: the same fields of the work item, read by the app itself,
  to allow or block the transition.
- When an AI assistant asks about a work item (below): the work item, read as the person who asked, and, if needed,
  the project of the work item a lesson was learned from, read by the app itself.
- When a person confirms a lesson: the work items with a current approval for the lesson's components, read by the
  app itself (the same fields as above, plus the status), to find the approvals that the new lesson expired.
- When the companion asks about a work item (see "Who receives the data"): the work item named by a key that the
  companion found in a pull request, read by the app itself, to evaluate it as the gate does.
- On the Lessonlock admin page, shown only to Jira administrators and read as that administrator: whether the person
  is a Jira administrator, the list of projects, the components and work item types of a project chosen for sample
  data, and the keys of the work items named in the audit log.

## What the app writes to Jira

The app's Jira permissions are to read and write work item data (`read:jira-work`, `write:jira-work`) and to report
the account IDs it stores (`report:personal-data`). It writes three things to Jira:

- When an administrator presses **Load sample data** on the admin page, the app creates two sample work items in the
  project the administrator chose — an incident and a change, labelled `lessonlock-sample` — as that administrator,
  with Jira's own permission checks. They are ordinary work items; delete them in Jira like any other.
- When a confirmed lesson expires the approval of a work item that is not done, the app adds a comment to that
  work item, as the app. The comment gives the reason code, the titles of the lessons that are new since the approval,
their components and knowledge versions, and their checks with their status. It names no person and no incident and
contains no evidence text: everyone who can see the work item sees the same lessons in the Lessonlock panel. The
comment is an ordinary Jira comment, kept and deleted by Jira like any other.
- When a reviewer sends a work item back from review, the app adds the reason as a comment on that work item **as the
  reviewer**, with Jira's own permission checks: it is their comment, shown with their name, and they can edit or
  delete it in Jira. If Jira refuses it, the send-back is kept and the panel says the comment could not be posted.
- When a project admin overrides a block, the app adds the reason as a comment on that work item **as the admin**, in
  the same way: their comment, which they can edit or delete in Jira.
- In a Jira Service Management project every comment the app adds is **internal**: the team sees it, a customer does
  not see it on the portal.

## What the companion reads and writes in Bitbucket

The companion's Bitbucket permissions are to read pull requests and repositories and to write pull requests
(`read:pullrequest:bitbucket`, `read:repository:bitbucket`, `write:pullrequest:bitbucket`) and to keep its own
storage (`storage:app`); the only address it calls outside Bitbucket is the Jira app's web trigger
(`*.webtrigger.atlassian.app`). The merge check reads the pull request as the app; the pull request card, the
**Merge with Lessonlock** action and the dry run on the settings page read as the person using them. It writes one
thing: when a person chooses **Merge with Lessonlock** and every work item the pull request names is cleared, the
companion merges the pull request as the app, so Bitbucket shows the app as the one who merged; it first checks that
the person has write access to the repository. The dry run writes nothing in Bitbucket; in Jira, each work item it
asks about is a companion request in the audit log, as for the merge check.

## Logs

The app writes operational logs to diagnose problems: event names, work item keys, workflow status IDs, reason codes,
counts, timings and the name, code and short message of an error (never the values a database attaches to it). It does not write account IDs, names, email addresses or work item content to its logs. The Forge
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

No one outside Atlassian's platform, except an external AI client that a person on your site connects and asks, and
only as far as the project's privacy level allows.

- The app has no permission to reach any service outside Atlassian. It does not call analytics or any other
  third-party service, and the only AI model it can call itself is Claude hosted by Atlassian through the Forge LLM
  API, when an administrator switches that on (off by default; see "Drafting with Atlassian-hosted Claude" below).
- We do not sell or share the data.
- We do not read, copy or export the records stored on your site. The Forge developer console shows us the structure
  and size of each site's database, not its contents.
- Once a day the app sends Atlassian's personal data reporting API the account IDs it stores that are due (each at
  most once every 7 days), each with the age of the app's data about it, and nothing else (see "Account closure").
- AI assistants receive only what the privacy level of the project allows (see "AI assistants and privacy levels").
  The app does not send anything to them on its own: they receive an answer when a person asks them.
- The companion, if an admin pairs it, asks the app about one work item at a time over Atlassian's platform and
  receives only the reason code of that work item (or that it was not found): never lesson, check or component
  names, evidence or account IDs, whatever the project's privacy level. The app reads that work item itself, not as a
  person, so the companion shows its code on the pull request to everyone who can see the pull request in Bitbucket,
  whether or not they may see the work item in Jira.

## AI assistants and privacy levels

The app answers two kinds of AI assistant, through separate actions, about one work item at a time. It reads the
work item as the person who asked, so it says nothing about work items that person cannot see, and it never sends
account IDs or evidence text. A Jira administrator can switch AI assistants off on the admin page, all of them or
each kind separately, and limit their requests per day; a refused request reads no work item and is recorded in the
audit log.

- **The Lessonlock agent in Rovo**, if your site uses Atlassian Rovo. Rovo is Atlassian's service; your conversation
  with it is handled by Atlassian under your agreement with Atlassian.
- **External AI clients** — ChatGPT, Claude or another client that a person connects to your site through Atlassian's
  MCP endpoint, after a site admin enabled Lessonlock's tools for MCP-compatible apps. What the app returns goes to that
  client and its AI provider, under the person's own agreement with them, outside Atlassian and outside our control.

A Jira administrator sets a privacy level for each project on the Lessonlock admin page; projects without their own
level follow a default level the administrator chooses there, FILTERED unless changed.
The level gives a project a default set of AI access, which an administrator may adjust for that project, client by
client, within the level (below). When an answer draws on several projects (the work item's own and those of the
incidents its lessons were learned from), the AI client gets only what every one of them allows; a project that
cannot be read allows nothing. By default:

| Level | Rovo agent | External AI client |
|---|---|---|
| OPEN | the full status: lessons, checks, components, the approval | the full status |
| FILTERED | the full status | a summary without names (below) |
| SEALED | a summary without names | nothing, unless an administrator widened it (below) |

The summary without names says whether the transition is allowed, the reason code, the approval's state, the reason
it expired and its stamp hash, and three counts (lessons, open checks, lessons new since the approval). It names no
lesson, check, component or person.

When a person asks the Lessonlock agent in Rovo to draft lessons from an incident, the app additionally gives the
agent that incident's summary, components, description and comments as text (secrets replaced, no comment authors),
and stores the lessons the agent drafted as *proposed* lessons of that incident, with the person who asked recorded as
the proposer (as for a lesson typed in the panel). The incident text goes to the agent only for projects at OPEN or
FILTERED and only on the request of a person who can see the incident; storing the drafted lessons also needs that
person's permission to edit the incident. For a project at SEALED both are refused, and without the permission to
edit the drafted lessons are not stored. These are the defaults; an administrator may grant less for a project, or
switch the agent off for it.

An external AI client may do the same only for projects at OPEN, through its own two tools; the incident text then
goes to that client and its AI provider (or to a model on the person's own machine), outside Atlassian. Atlassian's
MCP endpoint names no person for these calls, so such a lesson has no recorded proposer; reading the text needs only
that the person who connected the client can see the incident, and storing the drafts also needs that person's
permission to edit it. By default a project at FILTERED or SEALED is refused; an administrator sets what each kind of
AI client may get at each level, as described below. Every drafted lesson is compared with the incident's own text and marked as found in it, not
found, or not checked (when the text gives nothing to compare with); nothing else is derived from it. Every such
request about an incident the person can see, including a refusal, is an audit log entry.

An external AI client may also say which model does the work and where it runs (the user's machine, inside the
organisation, OpenRouter, Hugging Face or a vendor's API). The app keeps that statement with the request in the audit
log and with each lesson the client drafts, and shows it as declared, not verified: it cannot check it, and the
statement changes nothing. An administrator decides in the *AI access* table of the admin page what each kind of AI
client may get at each privacy level, and may adjust that for a single project without changing its level: the
Lessonlock agent in Rovo, external AI clients (every MCP client by default), models on the user's machine and models
inside the organisation. For each, access (the reason code and counts), the names of lessons, checks and components,
and the incident text for drafting are granted separately. Changing a project's level resets its adjustments to the
new level's defaults. A request counts as a model on the user's machine or inside the organisation only when it is
signed by a **local AI gateway** an administrator registered on the admin page for that kind; any other request counts
as an external AI client's, whatever it declares. On a fresh installation those two kinds get exactly what external
clients get. An administrator may give them more — up to the names at SEALED for a model inside the organisation, and
the incident text of a SEALED project only for a model on the user's machine; Rovo and external clients never get more
than the summary without names at SEALED, in the table or in a project. A signature proves that the request passed
through a gateway the administrator registered; it does not prove where the hardware stands, so with such a setting
this data goes wherever the administrator lets that gateway run, and anyone who holds the gateway's private key can
sign.
Every request that got more than its baseline (a gateway's kind more than an external client, a project's adjustments
more than its level) is an audit log entry that names the gateway, the audit entry of a request without a valid
signature says why, and every change of the table, of a project or of the gateways is recorded. An administrator may
also switch any kind of client off, for every project or for one, the Rovo agent included, and revoke a gateway at once.
A model name is not personal data; account IDs are never kept with it.

## Drafting with Atlassian-hosted Claude (optional, off by default)

A Jira administrator may switch on **Draft lessons with Atlassian-hosted Claude (Forge LLM)** on the admin page. While
it is off, which it is on every new installation, the app sends nothing to any AI model.

While it is on, a person who may edit an incident in a project at OPEN or FILTERED may press **Draft with Forge LLM**
in its Lessonlock panel. The app then sends, once per press, to a Claude model that Atlassian hosts on its own platform
and offers to Forge apps through the Forge LLM API: the incident's key, summary, component names, description and
comments as that person can see them, without the comments' authors, cut to the same lengths as for the Rovo agent,
and with every secret the app recognises replaced by "[secret removed]"; and fixed instructions on how to write a
lesson. It sends no account IDs, no names from Jira profiles and nothing of other work items or lessons. For a project
at SEALED nothing is sent, whatever else the administrator set. Between the press and the call the text waits in a
Forge queue of the app on Atlassian's platform; it is not stored in the app's database. The model's answer is read
for lessons, which go through the same scan for secrets and personal data as anything a person types and are stored
as proposed lessons of the incident with no recorded proposer; the rest of the answer is discarded. Each call and each
refusal is an audit log entry with counts, never the text.

Forge LLM is an Atlassian service: the request does not leave Atlassian's platform, and Atlassian applies the same
moderation to it as to its own AI features. The app uses Claude Haiku 4.5 and falls back to Claude Sonnet 4.6, which
is dearer per token, only if the platform says Haiku is not available; the same text goes to whichever model answers,
on the same platform, and the audit log names the model used. The call is billed to us, the developer of the app, by
the tokens it uses, not to your organisation. An administrator limits the calls per day on the admin page, and switching the main
AI switch off stops them too.

## Why the data is used

Only to run the app: to turn confirmed lessons into checks, to record who proposed, confirmed, attested and approved
what and when, to show this in the panel and to the Lessonlock agent, and to let the workflow gate allow or block the
transition. The audit log exists so that a team can see who decided what.

## How long the data is kept, and how to delete it

- Records stay until the app is uninstalled. Withdrawing an attestation, revoking an approval, rejecting or retiring a
  lesson does not delete the record: it marks it as no longer in force, so that the history and the audit log stay
  complete. Some things are changed in place: a proposed lesson edited before it is confirmed keeps only its latest
  wording (the audit log records that it was edited, not the earlier text); a setting keeps only its current value
  (each change is an audit log entry); and the expiry notice job drops a claim it could not finish, so that the notice
  is tried again. One kind of record is short-lived: the note of when the workflow rule last ran on a work item and
  transition is removed by the daily job once it is older than 24 hours.
- **Uninstall**: when a site admin uninstalls the app, Atlassian deletes the app's data. It is first soft-deleted and
  then destroyed at the end of Atlassian's retention period, as described in
  [Data lifecycle for Forge-hosted storage](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/).
  A new installation starts with no data; Atlassian can relink the old data only on request within 21 days of the
  uninstallation.
- Data that the app deletes is gone for the app at once. Atlassian keeps a soft-deleted copy, only to recover from
  accidental deletion, until the end of the same retention period.
- **Account closure**: once a day the app reports the account IDs it stores to Atlassian's personal data reporting API,
  each account at most once every 7 days. When Atlassian answers that an account was closed, the app erases that account
  ID from every record, the audit log included, and from its report list. The records themselves stay — a lesson,
  attestation or approval of a closed account is shown as made by "a former user", as Jira does — so that the history
  and the workflow gate keep working. Text the person wrote stays as it is, no longer linked to the account: the
  evidence of an attestation, the wording of a lesson, and their copies in the audit log. When Atlassian answers that an
  account was updated, there is nothing to refresh: the app keeps no names or other profile data. The report contains
  only account IDs and the age of the app's data.

## Your choices and rights

The data lives on your Jira site, and your site admins control it: they can retire lessons (with *Administer Projects* on
the incident's project), revoke approvals, remove the Lessonlock gate from a workflow, turn off log sharing, or uninstall the app. For any question or request about your
data — access, correction or erasure — write to the support contact shown on the app's installation page. As we keep
no copy outside your site, we will tell you how to do it on the site, or change the app if that is needed.

## Security

The data is stored only in Atlassian's cloud and is protected by the security measures of the Forge platform described
in the Forge Data Processing Addendum; what an external AI client receives is limited by the privacy levels above. The app takes the work item and the account ID from Jira's server-side context, never from the
browser, and every change made in the panel requires permission to edit the work item. If we learn of a security incident that affects the app's data, we will inform Atlassian and the affected
customers as the law and Atlassian's developer terms require.

## Changes to this policy

We will update this policy before releasing a version of the app that stores or sends anything new, and change the
date at the top. Earlier versions are in the history of this file in the app's repository.
