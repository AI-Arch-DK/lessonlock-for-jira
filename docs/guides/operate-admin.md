# Operating Lessonlock as a Jira administrator

This guide is for the person who runs Lessonlock on a site after it is installed and set up: what each tab of the
admin page shows, what each setting changes, what to watch, and what to do when the gate blocks for a reason that
is not a check. Installation and the first setup have their own guides; the panel on a work item, approving and
attesting are in the guide for people who work with changes.

Every statement here was checked against the admin page's source (`jira-app/src/frontend/admin.jsx`), the resolvers
behind it (`jira-app/src/resolvers/admin.js`), the pure logic in `jira-app/src/core/` and the live-check records in
`docs/design/core-loop.md` and `docs/design/fit-into-existing-setups.md`. A statement that rests on code and unit
tests only, with no live check on a site, is marked **not verified live**.

**Where the admin page is.** Jira itself no longer lists apps under *Manage apps*. Open Atlassian Administration →
**Connected apps** → *Lessonlock for Jira* → **View app details** → **Connections** → the row *Jira* → ⋯ → **Get
Started** or **Configure**; both open the same page (the ⋯ moved there from the app's own row by 2026-12-09). Or open
it by its address (`/jira/settings/apps/get-started/<appId>/<envId>`, in [install](install.md#4-find-the-admin-page)). Jira shows
it to Jira administrators only, and every button on it checks again on the server that the person is one.

The page has six tabs: **Get started**, **Settings**, **Bitbucket**, **Audit log**, **AI usage**, **Lesson map**.
A green notice (done) or a red one (refused, with the reason) at the top reports the outcome of the last button
pressed. Switching tabs reloads the page's
data, so a count that seems stale changes when you switch away and back, or press **Refresh**.

## Who may do what, and what AI may be told

After the expiry of approvals when the team learns something, this is what sets Lessonlock apart, and almost all of it
is yours to set. Two groups of rules, each starting at its cautious value, each change a *Setting changed* entry, and
each act it allows or refuses in the audit log. The README has the same map with the defaults side by side
([*Who may do what, and what AI may be told*](../../README.md#who-may-do-what-and-what-ai-may-be-told)); here is where
each rule is in this guide.

| What each person may do | Section |
|---|---|
| The person who wrote a proposal as it stands (its last editor, or its proposer if nobody else edited it) does not confirm it; the assignee does not approve their own work item, send it back or revoke its approval — unless you allow both on a single-user site | [Self-confirmation and self-approval](#self-confirmation-and-self-approval) |
| Only a project administrator (*Administer Projects* on the incident's project) retires a lesson; anyone else replaces it | [Self-confirmation and self-approval](#self-confirmation-and-self-approval) |
| Who may approve, send back and revoke: anyone who may edit, or the holders of one Jira permission | [Who may approve and send back](#who-may-approve-and-send-back) |
| A project administrator lets one work item through one gated transition, with a written reason — not their own work item, unless self-approval is allowed | [Overrides by project admins](#overrides-by-project-admins), [Overrides, per project](#overrides-per-project) |
| This page and every setting on it | Jira administrators only (above) |

| What each AI client may be told | Section |
|---|---|
| Whether AI clients may ask at all, and how many requests a day | [AI controls](#ai-controls) |
| What each kind of client gets at each privacy level, and per project | [AI access](#ai-access), [Privacy level per project](#privacy-level-per-project) |
| Which signed requests count as a model inside your organisation or on a user's machine | [Local AI gateways](#local-ai-gateways) |
| The one model the app calls itself | [Draft lessons with Atlassian-hosted Claude (Forge LLM)](#draft-lessons-with-atlassian-hosted-claude-forge-llm) |
| What it all came to: requests, refusals, tokens and an estimated cost | [AI usage](#ai-usage), [AI cost estimate](#ai-cost-estimate) |
| The record of every act and every AI request, and its export | [Audit log](#audit-log) |

No action or tool the app gives an AI client can confirm, attest, approve, send back, revoke or override: those are
a person's buttons in the panel, and the server checks the rules above whoever presses them.

## Get started

A seven-step checklist, then *Where the gate has been seen*.

**The checklist.** Each step with a lozenge where the app can know the state (*Done* / *To do*, or a count):

1. *Pick a company-managed project with a component.* Team-managed projects have no components and so no lessons
   can apply there.
2. *Add the Lessonlock gate to the workflow*, marked **Manual step**: Project settings → Workflows → edit → Text view
   → the transition to Done → Rules → Validate details → + → *Lessonlock gate*. Jira gives an app no way to do this,
   so the page cannot show whether it is done; *Where the gate has been seen* below is how you find out.
3. *Testing alone?* points to the self-approval switch on the Settings tab; the lozenge reads *Allowed* or *Not
   allowed*.
4. *Load sample data*: choose a company-managed project and one of its components, press **Load sample data**. It
   creates an incident with a postmortem and a change, both with that component and the label `lessonlock-sample`,
   as you; it writes no lessons. A project that already has sample work items gets them back instead of new ones; the
   existing samples on the site are listed next to the loader. A team-managed project is refused with a note that it
   has no components.
5. *Open the incident*, propose lessons, confirm one. The lozenge counts confirmed lessons on the site.
6. *Move the change to Done*: counts approvals.
7. *Confirm one more lesson*: counts expiry notices sent.

**Refresh the checklist** reloads the counts.

### Where the gate has been seen

Jira does not let an app read which workflows carry its validator (that needs a scope the app does not have), so
Lessonlock records every run of its own gate and judges from those records: one row per project you can see, plus
any project the records name. Columns: *Project*, *Gate* (the state and a note), *Transitions the gate ran on* (from →
to, runs, last time, last reason code and work item), *Without the gate*, *Lessonlock activity* (approvals and
attestations in the panel, last time).

The four states, in the order the table sorts them:

| Lozenge | Meaning | What to do |
|---|---|---|
| **Bypassed** (red) | With the detector on, a status change of a work item that confirmed lessons apply to, into a status of the *Done* category, went through with no run of the gate on that transition in that project within a minute. The note names the count, the last work item and the transition. A bypass stays *open* until the gate runs on that transition; then the row is *Gate seen* again and the bypass stays listed as history, marked *the gate has run on this transition since*. | Add *Lessonlock gate* to that transition in the workflow. |
| **Gate not seen** (orange) | Lessonlock is used in the project (approvals or attestations) but the gate never ran there; or people approved or attested more than 7 days after the gate last ran (**not verified live**: this branch needs a week of use). | Check that the workflow of the work items you approve there has the gate, or still has it after a workflow change. |
| **Gate seen** (green) | The gate ran in this project; the note says when and how many runs on how many transitions. | Nothing. This says the gate ran on the listed transitions, not that every workflow of the project has it. |
| **Not observed yet** (grey) | No gated transition and no approval or attestation in this project. | Nothing. This is *not measured*, never *covered*. |

Two facts the page states itself, and which matter when you read it:

- Both tables start empty on the version that added them. A project where the gate ran before that upgrade appears
  here only after its next gated transition; on a site installed from scratch the case never arises.
- A table of a site with many projects lists every one of them, most as *Not observed yet* (seen on a demo site with
  about 25 sample projects).

Under the table, one line: **Detector of transitions that bypass the gate:** *on.* or *off; counting only.*, then the
measurement: *N status changes received today, M this month (UTC); each one is one invocation of the detector
function.* The same line stands next to the switch on the Settings tab.

## Settings

Sections in the order they stand on the tab. Every change here is a *Setting changed* entry in the audit log, with the
person who made it.

### Self-confirmation and self-approval

Toggle **Allow one person to confirm their own proposals and approve their own work items (single-user sites)**. Off
by default. Off: the person who wrote a proposal as it stands cannot confirm it — the one who edited it last or, if
nobody else edited it, the one who proposed it — and the assignee cannot approve their own work item or revoke its
approval. After B edits A's proposal, A may confirm it and B may not. On: both are allowed; every self-confirmation
and self-approval is marked in the audit log (*self-confirmed by the proposer* or *self-confirmed by the person who
edited it last*), and a self-approval in the approval itself. Needed on a single-user trial site; keep it off for team
work. A lesson the Rovo agent saved counts as proposed by the person who asked the agent, so that person does not
confirm it while this is off, unless someone else edited it last; a draft through an MCP client or by
Atlassian-hosted Claude names no proposer, and anyone who may edit the incident, except the person who edited it
last, confirms it. Who edited last is read from the audit log (*Lesson edited*). The last editor's rule was seen on the
development site on 2026-12-21 (a Forge LLM draft its editor could not confirm with this switch off, and, with it on,
*self-confirmed by the person who edited it last*); a proposer confirming another person's edit is covered by unit
tests (**not verified live**).

The switch does not let anyone retire a lesson: **Retire** needs *Administer Projects* on the project of the lesson's
incident, asked of Jira as the person, whatever this says. A Jira administrator who is not in that project's
*Administrators* role does not hold it (asked of Jira on the development site on 2026-12-21; on a fresh site the
same day the role of the sample's project was empty, its lead and Jira administrator included), so they do not retire
there either, as they do not override. Both were seen on 2026-12-21: a project administrator's **Retire**, and
**Retire** disabled with its note for the Jira administrator outside the role. Anyone else who may edit the
incident proposes a replacement with **Replace…**; another person confirms it, and that retires the old lesson.

### Overrides by project admins

Toggle **Allow project admins to override a block**. Off by default. On: a person with *Administer Projects* on the
work item's project sees **Override this block…** in the panel of a blocked work item and may let it through its
next gated transition with a written reason (10 to 2000 characters, scanned for secrets). The override:

- lasts 24 hours at most (lapsing after 24 hours is **not verified live**);
- is used up by the first transition the gate lets through because of it; a transition that would pass anyway does not
  spend it, and a transition Jira stops before the gate (a missing *Resolution*) does not either;
- is void as soon as a lesson is confirmed for one of the work item's components, as an approval expires;
- covers `CHECKS_OPEN`, `APPROVAL_MISSING`, `KNOWLEDGE_CHANGED`, `SCOPE_CHANGED` and `EVIDENCE_CHANGED`, never
  `CHECKS_UNVERIFIABLE`;
- shows as the reason code `OVERRIDDEN` in the panel, the gate, Rovo and MCP answers; the checks and the approval do
  not change, so the work item is not approved;
- is posted as the administrator's comment on the work item and recorded as *Block overridden* (with the reason),
  *Override used* and *Override revoked* in the audit log; **Revoke override** in the panel takes it back before it
  is used.
- In Bitbucket the companion treats an overridden block as a block: the pull request stays blocked.

The assignee rule above applies: a project admin does not override their own work item unless self-approval is
allowed. In a Jira Service Management project the reason was posted as a public comment on 2026-11-09; since the
fix every Lessonlock comment, the override's included, is sent with the service desk's internal-comment property. That
the override comment shows as internal there is **not verified live** (it was for *Send back* and the expiry
comment).

### Who may approve and send back

Select **Who may approve and send back**: *Anyone who may edit the work item (default)*, or *People with Resolve issues
/ Close issues / Transition issues / Administer projects on the work item*. The choice applies as soon as it is
selected (*Now … may approve and send back.*); there is no Save button. With a permission chosen, only people who
hold it on the work item (asked of Jira as that person, so each project's permission scheme decides) may approve,
send back from review and revoke an approval, whether or not they may edit. The assignee still does not approve
their own work item unless self-approval is allowed. Attesting checks and proposing or deciding lessons still need
*Edit issues*: a send-back by a person without it proposes no lesson, and the panel says so. A send-back on a work
item whose approval has expired ends that approval (seen on the development site on 2026-12-21: retiring the lesson
that expired it afterwards left the work item *Blocked: waiting for approval*; the send-back without *Edit issues* is
**not verified live**). The panel tells a person which rule
applies to them and disables **Approve** and **Send back…** when it does not.

A stored choice that cannot be read falls back to the strictest option, *Administer projects*, and the section shows
a warning until you choose again (**not verified live**).

### Where lessons apply

Select **Lessons apply**: *Across the site (default)* or *Only in the project of the incident they came from*.

- Across the site: a confirmed lesson applies to every work item with one of its components, in any project, and the
  knowledge version of a component is one counter for the site.
- Only in the incident's project: a lesson applies to work items of the project of the incident it came from, and of
  the projects of further incidents a person linked to it with **Link an existing lesson**. Teams that share
  component names but not their lessons keep them apart this way. A lesson whose project is not known still applies
  everywhere (fail closed). Approvals in other projects do not expire when such a lesson is confirmed, because it
  never applied there.

The gate, the expiry job, the panel, the AI answers and the Bitbucket companion read the same setting.

### Sub-tasks

Toggle **Apply the gate to sub-tasks**. On by default: a sub-task with a component that has lessons needs its own
checks and approval. Off: no lesson applies to a work item of a type Jira marks as a sub-task, whatever its
components; it passes with `NO_LESSONS` and its panel says *This is a sub-task, and on this site the gate does not
apply to sub-tasks (a Lessonlock admin setting).* Its parent is checked as before, so with this off, put the components on the parent.

### Transitions that bypass the gate

Toggle **Detect transitions that bypass the gate**. Off by default. Jira sends Lessonlock an event for every status
change of a work item on the site whether the switch is on or off, and each event is one function invocation that
counts against the app's Forge allowance. Off, the detector only counts them: the line *N status changes received
today, M this month* is what the detector already costs the app's Forge allowance, on or off; read it before
switching on, which adds a read of the work item for each status change into a *Done* status. On, for a status change into a status of
the *Done* category it reads the work item as the gate would; when confirmed lessons apply to it and the gate did
not run on that transition in that project within a minute, the transition is recorded as **Bypassed** (project,
transition, work item, time; no account ID). Other status changes are only counted. Nothing is blocked after the
fact.

What it cannot see: Jira sends no event for a work item under a security level that leaves out the app's role, so a
status change there is neither counted nor judged: a missed bypass. The detector matches a status change to the
gate's run on the same work item, so a run of the gate on another work item on that transition does not hide it. The
gate records each run by work item and transition, so work items that meet the gate on the same transition seconds
apart, as in a bulk change, are each matched to their own run (seen on a development site on 2026-12-20: two work
items in one bulk transition, each matched).
An event that reaches Lessonlock more than a minute after the gate's run is not matched: that transition is recorded
as *Bypassed* although the gate judged it.

### What counts as an incident

**Work item types** (a multi-select of the site's types) and **Labels, separated by commas**; **Save** or **Back to the
default**. By default a work item is an incident when its type or a label contains *incident*, *postmortem*,
*post-mortem* or *post-incident*; with your own list the default words no longer count. The line *Now: …* states the
rule in force. On an incident the panel leads with **Propose lessons**, offers **Link an existing lesson** and, once
the incident is closed with no lesson from it, asks the three postmortem questions; the Confluence dialog and the
incident-text tools of AI clients say whether a work item is one. Nothing else depends on it: not the gate, not the
checks, not the AI access settings. The page warns which sample work items would stop counting if you save the rule
being edited.

### AI controls

Whether AI assistants may ask Lessonlock anything at all. The panel, the rules and the workflow gate never use AI
and keep working whatever is set here.

- Toggle **AI assistants may use Lessonlock**: the main switch, on by default. Off, every request of the Lessonlock
  agent in Rovo and of every external AI client is refused before Lessonlock reads any work item, with *AI assistants
  are disabled by the Jira administrator. The Lessonlock panel on the work item in Jira works without AI.* Each
  refusal is an *AI client request* entry with decision *denied*.
- **AI requests per day for this site (0 = no limit; the day starts at 00:00 UTC)** with **Save limit**. A request takes
  its place before anything is read, by one conditional update, so requests at the same moment cannot exceed the
  limit; a request the switches refuse takes no place. Above the limit: *Lessonlock's daily limit of N AI requests for
  this site is used up; it resets at 00:00 UTC.* The line *AI requests today: N of M* counts the places taken today.
  The limit counts requests to Lessonlock; it is not a limit on money or on Rovo credits.
- A red box **AI requests are refused: a stored AI setting is not valid** names the setting whose stored value could
  not be read; until it is set again every AI request is refused rather than guessed at, each refusal audited as *an
  AI setting is not valid* (**not verified live**: the page writes only valid values, so this rests on unit tests).

Separate switches per kind of client are no longer here: a client is switched off by setting its row to *Off* in the
AI access table below.

### Draft lessons with Atlassian-hosted Claude (Forge LLM)

Toggle **Draft lessons with Atlassian-hosted Claude (Forge LLM)**, off by default, and **Forge LLM calls per day for
this site (0 = no limit; the day starts at 00:00 UTC)**, 20 by default, with **Save limit**.

On, the panel of an incident in an **OPEN** or **FILTERED** project gets a button **Draft with Forge LLM**. A press
sends the incident's summary, description and comments, as the person who pressed sees them, cut as for the Rovo
agent and with every secret replaced, to Claude Haiku 4.5 hosted by Atlassian through the Forge LLM API, on a
queue; the proposals are stored within a minute (reload the work item to see them), with no person as proposer, each marked *Found in the
postmortem* or *Not in the postmortem*, and a person confirms, edits or rejects them. The text stays on Atlassian's
platform and is not kept after the call. **SEALED** projects never send it: the button is shown disabled with the
reason, and a project's AI access adjustments do not widen this.

**Who pays.** Each call is billed to the developer of this app, not to your organisation and not in Rovo credits.
The section quotes Atlassian's list price for the model ($1 per 1M input and $5 per 1M output tokens for Haiku 4.5 on
2026-11-22), the most output tokens per answer (1024) and the fallback: only if the platform says Haiku is not available
does the app make that one call with Claude Sonnet 4.6 instead ($3 / $15), never a retry of a failed or rate-limited
call (the fallback is **not verified live**). Every call also counts against **AI requests per day** above, and the
main AI switch off stops it too. The line *Forge LLM calls today: N of M* is this section's own counter; above the
limit the panel's button is disabled with the reason and no request is made, so no refusal is audited either. A
switch-off, or a project set to **SEALED**, while a job is queued makes the job refuse before calling the model
(*refused when the queued job ran*): the job reads the switches and the level of the incident's project again, as the
app, and the stricter of the project it is in then and the one it was queued from decides. An incident the app cannot
read then counts as SEALED (a call that went through after the level was read again was seen on 2026-12-21; the
refusal itself is **not verified live**). The places the press took in the daily
limits are not given back.

Switching it on is a *Setting changed* entry that says *billed to the app developer*. Adding this feature to an
installed app is a major version (4.0.0, 2026-12-03). The sites that already had the app were moved to it by the
developer's bulk upgrade without a consent screen: Atlassian did not ask their administrators again, since the
version adds no scope and no outside call. On a fresh install by the sharing link on 2026-12-09 neither the
installation page nor its dialog mentioned Forge LLM; afterwards the app's details in Atlassian Administration
(Connected apps → *Lessonlock for Jira* → **View app details**) list **AI Models** — *Access to Atlassian-hosted AI
models: Enabled*, Anthropic Claude — with *Disable access to AI models*.

### AI access

What each kind of AI client gets from a project at each privacy level, by default: one row per kind of client, one
column per level. Cells: **Off**; **Code only** (whether the transition is allowed, the reason code and counts);
**Code + names** (the names of lessons, checks and components: the full status); **Code + text** (the incident text,
to draft lessons a person confirms); **Code + names + text**. Each cell offers only the combinations allowed at that
level, and the server checks them again.

| AI client | Who it is | Fresh installation |
|---|---|---|
| **Lessonlock agent in Rovo** | Atlassian's AI, inside Atlassian. *Off* everywhere switches it off. | OPEN and FILTERED: Code + names + text; SEALED: Code only |
| **External AI clients** | ChatGPT, Claude, OpenRouter, Hugging Face and the like, and every request without a valid signature of a registered gateway, whatever route it declares. | OPEN: Code + names + text; FILTERED: Code only; SEALED: Off |
| **Models inside your organisation** | Only requests signed by a local AI gateway registered below as inside your organisation. | *Same as external AI clients* until **Set its own levels** |
| **Models on the user's machine** | Only requests signed by a gateway registered as on the user's machine. | *Same as external AI clients* until **Set its own levels** |

**The SEALED ceiling.** At SEALED the Rovo agent and external clients get the code at most, a model inside the
organisation may also get the names, and only a model on the user's machine may get the incident text. These limits
hold in the table and in every project's adjustments; the selects offer nothing above them.

When an answer draws on several projects (a lesson learned in one applies to a work item in another), the client gets
what every one of them allows. Every request is in the audit log with what it got and from where (*the level's
defaults* or *adjusted for the project by an admin*). **Reset the AI access table to its defaults** appears only when a stored
table is not valid; then every AI request is refused until you press it (**not verified live**).

A route an MCP client declares (`host-local`, `org-internal`) counts for nothing on its own: in a test run a model on
the user's machine declared OpenRouter by itself. Only a gateway's signature moves a request to the two lower rows.

### Local AI gateways

Fields **Name**, **Where it runs** (*On the user's machine* / *Inside your organisation*), **Public key**; **Add
gateway**. A gateway (`tools/lessonlock-gateway/` in the repository) runs between the user's MCP client and
Atlassian and signs each request with an Ed25519 private key that never leaves it; Lessonlock stores only the public
key, so nothing here is secret. A signature covers one tool, one work item and one declaration, for five minutes,
once; anything else is answered as an external client, never refused for it. A valid signature proves that the request
passed through a gateway you registered, not where the model runs: *Where it runs* is your statement about that
gateway, and the route and model in an entry are declared, not verified.

After **Add gateway** a green box headed *Add the ID of "\<name\>" to the gateway's gateway.json* shows the whole
`gateway.json` to save next to the private key file: `gatewayId`, `privateKeyFile` (a placeholder name to change if
the key file is called otherwise), `route` set from the kind you chose, and `model` as a placeholder to replace with
the model the gateway serves. No key material is in it. **Done** closes the box; the ID stays in the table.

The table: *Gateway*, *Where it runs*, *ID and public key*, *Added*, *Last signed request* (*Never* until one
arrives), and **Revoke**. Revoking is immediate: *its signatures no longer count*; the row stays, marked *Revoked*
with the time. At most 20 active gateways. Adding and revoking are *Setting changed* entries. The audit entry of a
signed request names the gateway and its kind; a request whose signature did not count says why (*unknown gateway*,
*used before*, and so on). A signature used twice, one older than five minutes, a revoked gateway's and a gateway
registered as *Inside your organisation* are **not verified live**; the rest was checked on 2026-11-08 and
2026-11-22.

### AI cost estimate

A table of **Model**, **Input $/1M**, **Output $/1M** with **Remove** per row and **Save price** for a new one; empty at
first, Lessonlock ships no prices. The model name is the one external AI clients declare, letter case ignored. At
most 50 models, prices from 0 to 10000. A request whose model is not declared or not listed is priced at the highest
input and the highest output price in the table, not at nothing. The prices are the ones you enter, and the estimate
as a whole stays a lower bound, because the client's own prompts and reasoning are not seen (**AI usage**). The Rovo agent is not priced here:
Atlassian charges Rovo credits to the organisation.

**Monthly budget in US dollars, for a warning on the AI usage tab from 80 % (0 = none)** with **Save budget**. The budget
only warns; to refuse requests, use the daily limit above. A price for `claude-haiku-4-5-20251001` or
`claude-sonnet-4-6` here replaces that model's list price in the Forge LLM estimate.

### Privacy level per project

The level is a setting of this app, not Jira's issue security level or data classification. It decides what
Lessonlock tells AI assistants about a project's work items, through the AI access table above, and at **SEALED** it
keeps lesson and check names out of the expiry comment, which Atlassian's own AI reads like any Jira comment; the
rules, the panel and the gate work the same at every level, and secrets are cut out at every level.

- Select **Projects without a level**: *OPEN*, *FILTERED* or *SEALED*; FILTERED on a fresh installation. A project
  without a level of its own follows it and is marked *Follows the default* in the table.
- The table: *Project*, *Type* (company- or team-managed), *Privacy level* (a select per project) and *AI access*: one
  select per kind of client, reading *Follows \<LEVEL\>: \<what the level gives\>* until you pick a combination for this
  project, within the level's limits, and **Back to the level's defaults** once anything is adjusted. Changing a
  project's level, or the default it follows, resets its adjustments to the new level's defaults, with an audit
  entry such as *AI access of PAY reset to the SEALED defaults*.
- Only the first 100 projects are listed; the page says so when there are more.

The blue box restates what calls a model: Lessonlock itself calls no external AI provider; an AI client drafts
lessons where its access includes the incident text, and Atlassian-hosted Claude only while its switch above is on.

## Bitbucket

Pairing with **Lessonlock for Bitbucket**, the companion app for Bitbucket Cloud. The companion learns only the
reason code of a work item, never lesson, check or component names, at every privacy level; every request Jira
accepts is a *Bitbucket companion request* entry.

The tab lists the three steps and holds **Address of this Jira site for the companion** (a code block to copy; *The
address could not be read right now. Reload the page.* if the web trigger URL could not be fetched):

1. Install the companion on the Bitbucket workspace with its installation link (on the tab and in the README).
2. In Bitbucket: Workspace settings → Forge apps → Lessonlock → paste the address → **Save address** → **Create key
   pair** → copy the public key.
3. Here: **Public key of the companion (43 characters, from its settings page in Bitbucket)**, **Name (the Bitbucket
   workspace)**, **Add companion key**. The notice quotes the fingerprint; check that the companion's settings page
   shows the same one, then press **Test connection** there. A successful test answers *connected* in Bitbucket and
   shows up here as the key's *Last request*.

**Paired companions**: a lozenge *N active* or *Not paired*; a table of *Name*, *Fingerprint*, *Last request* (time,
workspace/repository and the count of requests, or *None yet*) and **Revoke**. Each companion installation signs its
requests with its own private key, which never leaves Bitbucket; a request signed by any other key is refused. Revoke
cuts a companion off at once (*That companion is refused until it is paired again*); its *Test connection* then
answers that Jira did not accept the key, and the revoked row stays in the list. **Refresh** reloads the table. At
most 20 keys. Pairing, test, revoke and re-pairing were checked live on 2026-11-08
(`docs/design/bitbucket-companion.md`).

## Audit log

The latest 50 entries: *When*, *Who* (a Jira user, *Lessonlock*, *Lessonlock for Bitbucket*, *a former user* for an
erased account, *not named by the client* for an MCP call), *Action*, *Work item*, *Details*. **Refresh** reloads it.
Nothing is ever removed from the log: the code has no deletion path and no retention period, and the page says so.

Actions recorded: *Lesson proposed*, *Lesson edited*, *Lesson confirmed*, *Lesson rejected*, *Lesson retired*, *Lesson
confirmed by another incident*,
*Lesson not stored: it looked like it held a secret*, *Check attested*, *Attestation not stored: the evidence looked
like it held a secret*, *Reason not stored: it looked like it held a secret* (a send-back or override reason),
*Attestation withdrawn*, *Work item approved*, *Approval revoked*, *Approval expired*, *Sent
back from review*, *Block overridden*, *Override used*, *Override revoked*, *Access for the app requested*, *Setting
changed*, *Sample data loaded*, *AI client request*, *Forge LLM call*, *Forge LLM call refused*, *Bitbucket companion
request*, *Data exported*. An entry with no actor is the app's own (an expiry, an override used by the gate) or belongs
to an account that was closed and erased by the daily personal-data job.

**Export**, under the table. **What**: *Audit log as CSV* with a **Period** of the last 7, 30, 90 or 365 days, or
*Lessons as JSON (states, components, checks, sources, knowledge versions)*. **Export** shows the text in a code block
to copy into a `.csv` or `.json` file: UI Kit offers no file download. People appear as roles (a person, the app, an
AI client, the companion, a former user), never as account IDs; statements, excerpts and evidence are included. The
CSV columns are `time_utc, who, action, event, work_item, details`; a cell a spreadsheet would read as a formula gets
a leading apostrophe. At most 2000 audit entries (the newest of the period) or 500 lessons (the oldest); a cut is
stated in the notice with advice to export a shorter period (the cut itself is **not verified live**). Each export is
a *Data exported* entry, written after the read so it never lists itself, and the table refreshes under the export
without losing the text.

## AI usage

Requests from the Lessonlock agent in Rovo and from external AI clients (MCP) in the last 30 UTC days, counted from
the audit log; nothing new is recorded. The window is rolling: the header names its first and last day and says that
an installation younger than that has nothing before its own first day. **Refresh** recounts.

- **Today** and **Last 30 days**: requests, split into *full* (status with names), *code and counts* and *denied*,
  with the characters sent.
- **Estimated tokens and cost, \<month\> (UTC)**, for MCP clients: requests, tokens in and out, and a cost when prices
  are set. Tokens are estimated from characters, 4 a token: in, what Lessonlock sent; out, the lessons and root cause
  a client handed back. It is a lower bound: the client's own prompts, tool definitions and reasoning are not seen.
  **Refused** requests are counted apart (*Refused: N more requests, counted apart and not priced*) and add no tokens
  and no cost. How much of the cost rests on the highest price in the table is stated. A table by declared model and
  a table of the latest 20 requests follow. The monthly budget shows *Close to* (from 80 %) or *Over the monthly
  budget* here; it refuses nothing. *Rovo agent: N requests this month* with a pointer to Atlassian Administration →
  Meters → Rovo credits, which Atlassian charges to the organisation (about 10 credits per message to the agent,
  measured 2026-11-09; none for MCP tool calls).
- **Forge LLM calls, \<month\> (UTC)**: calls (and today's), tokens in and out as the model reported them for each call
  (a failed call reports none), the estimated cost billed to the app developer at the list price or your price for the
  model, how many lessons were proposed from them, refusals apart, and a table of outcomes (*Answered*, *No lessons in
  the answer*, *Answer not in the expected form*, *Call failed*, *Storing failed part way*). The bill itself is in the
  developer's Forge usage, not here.
- **By day**, **By client** (*Rovo agent*, *External AI client (MCP)*, *AI client through a local gateway (MCP)*),
  **By project** (the setup status concerns the whole site, so it is counted under *Site (no project)*), **By purpose** (*Status of a work item*, *Incident text for drafting*, *Lessons drafted by an AI
  client*, *Setup status for an administrator*), each with the same five counts.
- **Denied, by reason**: *Privacy level of the project*, *No permission to edit the work item*, *AI assistants switched
  off by an admin*, *Daily AI limit reached*, *An AI setting was not valid*, *Client switched off for the project*,
  *Incident text not granted in the project*, *A project's AI access was not valid*, *A project of the answer could not
  be read*.
- **More than the defaults, by the AI access settings**: requests that got more than their baseline, by kind (a
  gateway's row beyond external clients; a project's adjustments beyond the level's defaults).

At most 2000 entries are read; a site past that sees the latest ones and a warning that older ones were left out and
the cost is a lower bound (**not verified live**).

## Lesson map

What the lessons of the site add up to, by component, counted from what Lessonlock stores. Three rules shape every
number, and the tab states them: each count says *since* which date it counts, the day this installation created the
table it comes from; an empty table is said to be empty (*no data yet*, *no table yet*), never shown as zero; and
what is not stored is named as not counted.

- **Lessons**: confirmed, retired, waiting for a person, on how many components. **Approvals, as they stand now**:
  current, *expired because the team learned something*, *superseded or revoked*. Expired here means knowledge only:
  an approval the gate blocks because a check was attested again or the scope changed is judged live on the work
  item and counts as current until a new approval supersedes it.
- **Not counted: how often the gate refused a transition.** The gate writes each outcome to the app's log and keeps no
  count, so the page cannot say how many times lessons blocked a change. *Where the gate has been seen* shows where
  the gate ran and how its last run ended, not how often it refused.
- **By component**: lessons (confirmed / retired / waiting), knowledge version, *incidents behind the lessons* (the
  distinct incidents the component's lessons were learned from or confirmed by, not every incident of the site),
  approvals now, *expiry notices sent* (events: an approval given again after its notice still counts here),
  overrides granted while the component had lessons.
- **Lessons not exercised for 180 days**: confirmed at least 180 days ago, none of its checks attested in 180 days, no
  approval in 180 days whose stamp lists it. While the oldest confirmed lesson is younger than the window, the tab says
  before which date no lesson can qualify: *An empty list here is not a clean bill; it is a young site.*
- **Lessons confirmed by one incident only**: a second incident, linked with **Link an existing lesson**, is evidence
  that a lesson holds.
- **Overrides of a block**: granted, used, revoked, lapsed or void unused, standing now.

Approvals are read newest first, 500 at most; past that the tab says how many of how many were read and that a lesson
covered only by an older approval may appear as not exercised (**not verified live**: no site reached it).

## When an approval expires

Confirming a lesson for a component expires every current approval stamped with that component. A job on a queue
then evaluates each affected work item as the app and, where the gate would now say `KNOWLEDGE_CHANGED` and the work
item is not done, posts **one comment as *Lessonlock for Jira***: the gate's message (*Lessonlock: KNOWLEDGE_CHANGED.
…*), the date and stamp hash of the approval it refers to, the lessons new since the approval with their checks, and a
note that where the workflow has the gate the release transition stays blocked until the checks pass and someone
approves again. It names no incident and no person. Where the answer about the work item is **SEALED** — its project's
level, or that of a project one of its lessons was learned in — it names no lesson and no check either: its first
paragraph still begins *Lessonlock: KNOWLEDGE_CHANGED.* but says *a new lesson was confirmed for payments-db after it
(payments-db v2 → v3, stamp …)* instead of the lesson's title, the list is left out, and a line sends readers to the
panel (seen on the development site on 2026-12-21, with the Automation template's rule acting on it). Lessonlock does the same when it cannot read the levels. The level changes only how
the comment is worded, never whether it is posted; a comment posted before this version keeps its words. One comment
per approval: a second lesson confirmed before the re-review does not comment again. The comment goes to at most the
500 most recently approved work items on those components; the gate blocks every expired approval either way. The
expired approval is not deleted. The panel shows it, marked *Expired*, until someone approves again or sends the work
item back (a send-back ends an expired approval); after a new approval the panel shows that one, and the earlier one
stays in the expiry comment, in the audit log (the *Approval expired* entry quotes its stamp) and in the Lesson map's
counts.

The comment is a notice for people. The gate never reads it: it evaluates every transition live, so a late or lost
comment changes nothing at the gate. The comment is an ordinary comment, so your notification scheme and *Work item
commented* Automation rules react to it (`docs/automation/` has a rule that adds the label `lessonlock-expired`). In a
Jira Service Management project Lessonlock's comments are internal, so customers do not see them on the portal.

Retiring a lesson does not expire approvals: an approval given under the stricter rule is still sound. Replacing a
lesson confirms the new one, which expires approvals by itself.

## Overrides, per project

There is no per-project switch: **Overrides by project admins** (Settings) applies to the whole site, and who may
override is decided per work item by the Jira permission *Administer Projects* on its project. So a team whose project
administrators you trust gets overrides where every other project does too. Read the standing overrides in the
Lesson map (*Overrides of a block*), the history in the audit log (*Block overridden*, *Override used*, *Override
revoked*) and the reason in the work item's comments. A standing override does not survive a new lesson on one of
the work item's components, and one override lets one transition through: the gate consumes it with a conditional
update, so two transitions at the same moment let exactly one through (**not verified live**: unit-tested through the
store's contract).

## When the gate says `CHECKS_UNVERIFIABLE`

The gate fails closed: when it cannot read what it needs, it blocks. Two messages, two causes.

**"The checks on \<KEY\> could not be read, so the transition is blocked. Try again in a minute."** The app's database
could not be read. Seen for about a minute after a reinstall while the database was being created; otherwise look at
the audit log and the panel, and try again.

**"Lessonlock cannot see \<KEY\> as an app, so the transition is blocked."** The gate reads the work item as the app,
because a transition carries no user, and Jira refused that read (403 or 404). The message names two things to
check:

1. The project's permission scheme does not give the project role `atlassian-addons-project-access` *Browse projects*
   (and *Add comments*, which the expiry comment needs).
2. The work item's security level does not include that role.

They are what to check, not what to expect: in our own checks the app still read the work item with both settings
removed, so do not move a work item to a wider security level for this alone.

**A data security policy is a different case, and the message says so.** Where the organisation's policy blocks apps
in a project (Atlassian Administration → Security → Data protection → Data security policy → *Marketplace and custom
app access*), the gate is never asked: Jira itself refuses every transition that carries the gate, with *The transition failed because the app that provided validator "Lessonlock gate" is not allowed to access this project.*,
hides the Lessonlock panel and the apps icon, and says *Some apps are blocked by your admin in this space through a
data security policy*. Nothing passes unchecked there and nothing passes that transition at all; the app receives no
events for that project, so the refused transition leaves no line in its audit log or in *Where the gate has been
seen*. Only an organization admin can change the policy. Seen on a production installation on 2026-12-09 (`docs/design/companion-key-false-positives.md`).

**The access request.** The panel of such a work item warns before anyone tries the transition, with the same title
and causes, and a person who may edit it can send the request for access to *the project administrators*, *the Jira
administrators* or *both*. It is posted as that person's comment on the work item: project administrators are
mentioned when the app can read the role, Jira administrators are addressed by role (looking them up would need a
scope the app does not have), the paragraphs say what each side can check and that a data security policy is not
the cause, and the
sending is an *Access for the app requested* audit entry. The gate opens as soon as the app can read the work item;
nothing has to be reset. This panel path is **not verified live**: on the development site no permission scheme and
no security level hid a work item from the app, so the warning has run only in unit tests.

## What the administrator cannot do from the admin page

- Add or remove the gate in a workflow: that is the workflow editor's (*Rules → Validate details → Lessonlock gate*).
  Remove the rule before uninstalling the app (the transition → **Rules** → the **⋯** beside *Lessonlock gate* →
  **Delete rule** → **Update workflow**); a leftover rule shows as *Unavailable rule* and blocks every
  transition through it until it is deleted or the app is reinstalled by the same link.
- Confirm, retire, replace or edit a lesson, attest a check, approve, send back, revoke or override: all of it happens
  in the panel on the work item, as the person who may do it. The admin page has no button for any of them.
- Read the proposals of a project or the checks of a work item: that is the panel, the Rovo agent or the MCP tools.
- See the developer's Forge bill for Forge LLM calls: the AI usage tab estimates it; the bill is Atlassian's.
- Recover data after an uninstall: uninstalling erases the installation's lessons, approvals, settings and audit log.
  Export the audit log and the lessons first.
