# Lessonlock for an AI assistant helping a person install and set it up

You are an AI assistant working for the person who owns, or is evaluating, a Jira Cloud site. This page is for the
hour around the installation: what you can do yourself, what only the person can do, what "it worked" looks like on
their screen at each step, and what to say when it does not. It is written to be followed literally, so where it says
*stop and ask*, stop.

The walkthrough for a person is `README.md` (*Try it in ten minutes*); it is the same sequence as below, told for
someone pressing the buttons. The administrator you are helping has three guides of their own —
[install](guides/install.md), [set up](guides/setup-admin.md) and [running it](guides/operate-admin.md) — and their team has
[one for working on a work item](guides/operate-user.md). How the app decides what an AI client may be told is in the agent skill,
[*How Lessonlock decides*][skill] — read it before you answer any question about privacy, and do not restate it from
memory.

[skill]: ../jira-app/skills/lessonlock/SKILL.md

## What Lessonlock is, in five sentences

In one line, as the README opens: *Lessons from past incidents become required checks on the next Jira change. An
approval expires when the team learns something new, and you decide who may approve and what each AI may be told.*
In five sentences:

A team's confirmed lessons from past incidents become required checks on every Jira work item that shares a component
with the lesson. A reviewer approves a work item once its checks pass; the approval is stamped with each component's
*knowledge version* and a short hash. A workflow validator blocks the release transition until the checks pass and
the approval is current. Confirming a new lesson for a component expires the approvals stamped at an older version of
it — that is the point of the app, not a side effect. Second only to that, the Jira administrator decides **who may
do what and what AI may be told**: who confirms, approves, sends back, revokes and overrides, and what each kind of AI
client — you included — may read about each project, with every act and every AI request in the audit log (the map:
README, [*Who may do what, and what AI may be told*](../README.md#who-may-do-what-and-what-ai-may-be-told)).

## The boundary: you and the person

**You can do yourself**, once the app is installed and an administrator has exposed its tools to MCP clients
(`Atlassian Administration → your site's Connected apps → Lessonlock for Jira → View app details → Details → the
section Tools at the bottom → Expose tools to MCP-compatible apps → Enable tools → Enable`, as on 2026-12-09; until it
is on, Atlassian's sign-in for the MCP endpoint does not offer the site):

- `get-lessonlock-status` — read a work item's status: whether the transition is allowed, the reason code, the
  components and their knowledge versions, the approval, the applicable lessons and their checks. This is the same
  evaluation the gate enforces.
- `read-incident-postmortem` — read an incident's description and comments as text, where the AI access settings
  grant your kind of client the incident text (by default projects at `OPEN`). A project nobody set a level for is
  at `FILTERED`, so on a fresh installation this tool refuses until the administrator sets the project to `OPEN` or
  gives external clients the incident text for it.
- `propose-lessons` — store lessons you drafted as **proposals**. They are not checks and block nothing. The person
  you work for needs permission to edit the incident; without it the tool answers *You need permission to edit … to
  draft lessons on it. Nothing was stored.*
- `get-lessonlock-setup-status` — read back what the site is set up with and what is still missing: the checklist,
  where the gate has been seen, the settings and their values, the privacy levels, the registered gateways, the
  companion, and counts of lessons and approvals. Read-only; it changes nothing, and the answer says so. **Only for
  a Jira administrator:** Lessonlock asks Jira whether the person you are working for is one, and anyone else gets
  the code `NOT_ADMIN` and nothing else. Two things to know before you reach for it: the app cannot tell the Rovo
  agent from an MCP client, so the request needs **both** the Rovo row and the external row of the AI access table
  switched on; and it takes one slot of the daily AI limit like any other request. It carries no account IDs, no
  work item text and no lesson text — project keys and names, status names and counts.

**A note of 2026-12-16, re-checked on 2026-12-21.** On 2026-12-21 the sign-in through `mcp-remote` completed: the
consent screen named *Lessonlock for Jira* and the tools answered. On 2026-12-16 it had not completed on one demo
site: Atlassian's consent screen read *MCP CLI Proxy is requesting access to your Atlassian
account* instead of naming Lessonlock, and the client kept no token. A client that asked only for the scopes
`read:me read:account offline_access email read:jira-work write:jira-work` got a consent screen that named
Lessonlock for Jira, and its calls were answered. The cause is not established and it is on Atlassian's side of the
sign-in; do not tell the person it is fixed or that it is broken for everyone. If you cannot sign in, say so, and
tell them that the gate, the panel, the admin page and the Lessonlock agent in Rovo do not depend on MCP (README,
*From ChatGPT, Claude or another MCP client*).

Everything you receive obeys the project's privacy level and the administrator's AI access settings, and every
request about a work item the person can see is in the audit log.

**Only the person can do**, and you must not try, imply that you did, or offer to do on their behalf:

| Act | Why it is theirs |
|---|---|
| Accepting the installation and the permissions it asks for | It grants an app access to their Jira; a major version needs the consent of every administrator. |
| Accepting the Atlassian Customer Agreement, which a site with only Jira Service Management asks for before it adds Jira Software | It is an agreement between them and Atlassian. |
| Adding the *Lessonlock gate* rule to a workflow | Jira offers no API for it; an app cannot do it either. |
| Confirming a lesson | A proposal becomes a check only when a person confirms it — and not the person who wrote it as it stands (the one who edited it last or, if nobody else edited it, the one who proposed it). |
| Attesting a check | An attestation is a statement by a person, with evidence they type. |
| Approving, sending back, revoking, overriding | A judgement about a change, recorded against their account. |
| Every admin setting | Privacy level, AI access, who may approve, limits, switches. |

You have no tool for any of these, and that is deliberate: seven actions exist in the app and not one of them writes an
approval, an attestation or a confirmation. If you are asked to "just approve it", say that you cannot and that the
button is in the Lessonlock panel on the work item.

## Before the installation

Check these with the person and stop if one is missing:

1. **They are a Jira administrator** on the site. Anything less cannot install an app or add a workflow rule.
2. **A company-managed project exists**, or they are willing to create one. Lessonlock scopes lessons by Jira
   component, and components exist only in company-managed projects. A project with no *Components* section in its
   settings is team-managed; the project a new site creates by its first-run wizard is one of those.
3. **They accept what the app will store**: lessons, checks, attestations, approvals and an audit log, with the
   Atlassian account IDs of the people who acted. `PRIVACY.md` is the full list.
4. **Rovo is not needed.** Neither is any AI provider. Do not make either sound required.

## Installation

The installation link is in `README.md` (and in the Devpost submission). You cannot click it for them.

- **Say what the installation page will ask for**, so it is not a surprise: *View Jira issue data*, *Create and
  manage issues* (the expiry comments and the sample work items) and *Personal data reporting API*. The page lists
  them itself, before *Get app*.
- **If their site is not in the site picker**, the page is open under another Atlassian account than the one that
  administers the site (the picker lists only sites where the signed-in account is an administrator): they open the
  link in a private window and sign in with that one.
- **It worked when:** the admin page opens. The dialog normally says "Installation successful" first, but it may go
  on saying *Installing…* when the app is already there (seen on a demo site on 2026-12-09): after two minutes, try
  the admin page anyway. Before the install finishes, its short
  address answers a plain Jira 404 — that means *not there yet*, not *broken*. For about a minute after it, the page
  says *Lessonlock could not load* while the app creates its database. Both are normal; wait, then reload.
- The admin page is in Atlassian Administration, not in Jira's own menus:
  `Jira Settings (⚙) → Marketplace apps → the banner App management has moved → Take me there → Connected apps →
  Lessonlock for Jira → View app details → Connections → the row Jira → ⋯ → Get Started` (the ⋯ moved there from the
  app's own row by 2026-12-09), or the page's address from README step 2. The address needs only a Jira
  administrator; the way through the menus also needs a site or organization administrator, since Atlassian
  Administration is closed to an administrator of Jira alone (Atlassian's documentation, read on 2026-12-20).

## Setting it up, in order

Each step below has a visible sign that it worked. If the sign is absent, stop and read *When something is wrong*
rather than pressing on.

1. **A component.** `Space settings` (older sites: *Project settings*) → `Components` → create one, for example
   `payments-db`. **Sign:** the component appears in the list, and the admin page's *Get started* tab offers it in
   the component picker.
2. **The gate in the workflow** — the person does this, you can only read it back. `Space settings → Workflows →`
   edit the workflow `→ Text view →` the transition that ships a change `→ Rules → Validate details → + →
   Lessonlock gate → Select → Add → Update workflow`. The editor opens in *Diagram* view, and *Update workflow* is the
   button itself, not the arrow beside it (*Save as new workflow*). **Sign:** the rule is listed under that
   transition; later, the
   admin page's *Where the gate has been seen* moves the project from *Not observed yet* to *Gate seen* the first
   time the gate runs. There is no way for the app — or for you — to read which workflows carry the rule.
3. **Settings worth deciding before anyone uses it** (admin page → `Settings`). Ask the person for each; do not
   choose for them:
   - **Allow one person to confirm their own proposals and approve their own work items (single-user sites)** — off
     by default. On a site where the person is alone, the first half is needed to confirm a lesson they proposed.
   - **Who may approve and send back** — anyone who may edit the work item (default), or holders of one Jira
     permission on it.
   - **Lessons apply** — across the site (default), or only in the project of the incident a lesson came from.
   - **Apply the gate to sub-tasks** — on by default.
   - **Allow project admins to override a block** — off by default; an override lets one work item through one
     transition with a written reason.
   - **Privacy level per project** and the **AI access** table — what each kind of AI client may be told. This is
     where your own access is decided: by default a client outside Atlassian gets the full status at `OPEN`, the
     reason code and counts at `FILTERED`, and nothing at `SEALED`.
   - **Draft lessons with Atlassian-hosted Claude (Forge LLM)** — off by default, and leave it off unless the person
     asks: it is the one model the app calls itself, each call billed to the app's developer.
   - **AI assistants may use Lessonlock** and **AI requests per day for this site** — the main switch and the daily
     cap. Off or over the cap, your requests are refused and the refusal is audited.
   **Sign:** each change shows a notice on the page and an entry in the *Audit log* tab.
4. **Sample data**, if the person wants something to look at: admin page → `Get started` → choose the project and the
   component → `Load sample data`. **Sign:** two work items appear, an incident with a short postmortem and a change,
   both labelled `lessonlock-sample`. No lessons are written; that is deliberate.
5. **The panel on the work items.** Jira shows an app's panel only where someone put it. On a work item: the apps
   icon under the title — the unlabelled one whose tooltip reads *View app actions*; two or three icons sit there
   depending on the site, so go by the tooltip — → `Lessonlock`. The
   panel then appears at the **bottom** of the work item. A Jira administrator can give it to the whole project at
   once from the panel's `⋯` menu → `Show for all work items`. **Sign:** nothing is announced; the menu now offers
   `Hide from all work items`.
6. **The first lesson** — the person's act, from end to end. On the incident they can press `Propose lessons from
   description` (rules, no AI), type one themselves with `Write a lesson`, or ask you to draft through
   `read-incident-postmortem` and `propose-lessons`; then somebody presses `Confirm`: for a lesson the person proposed
   in the panel, or asked the Lessonlock agent in Rovo to save, not that person, unless someone else edited it last or
   an administrator allowed it in step 3; a lesson you stored through `propose-lessons` names no proposer (an MCP call
   carries no user), so anyone who may edit the incident confirms it, except the person who edited it last.
   **Sign:** each `Confirm` answers *Lesson confirmed. Knowledge versions now: payments-db v1.* — the number counts
   the lessons confirmed for a component of that name on the site, so the first is `v1` and the sample's second `v2`.

## What you can usefully do after that

- **Answer "can this ship?"** with `get-lessonlock-status` and the reason code. The codes are
  `NO_LESSONS`, `CLEARED`, `CHECKS_OPEN`, `APPROVAL_MISSING`, `KNOWLEDGE_CHANGED`, `SCOPE_CHANGED`,
  `EVIDENCE_CHANGED`, `OVERRIDDEN` and `CHECKS_UNVERIFIABLE`. Quote the code and what it means for the person's next
  action; the table in `README.md` (*Reason codes*) is the reference.
- **Draft lessons from an incident** where the settings allow it, and say plainly that each draft is a proposal, that
  a person confirms it, and pass on the counts the answer gives: how many were *Found in the postmortem*, how many
  *Not in the postmortem* and how many *Not checked against the postmortem*; the panel marks each card.
- **Prepare a change before review:** list the open checks and what each one needs, so the person presses `Attest…`
  with their evidence once rather than three times. An attestation is their statement, with a link or a short note
  they type; a field rule needs the label, field or link the check names and then passes on its own.
- **Never present your draft as a lesson, your reading as an approval, or a passing gate as a release decision.**
  `NO_LESSONS` means no lesson applies, not that the change is good.

## When something is wrong

| What the person sees | What it means | What to do |
|---|---|---|
| The admin page's short address answers a Jira 404 | The app is not installed yet, or the install has not finished | Wait for "Installation successful", then reload |
| *Lessonlock could not load* | The database is still being created, in the first minute after the install | Wait a minute and reload; if it persists, the app is installed but its migrations have not run — opening the panel or the admin page queues them |
| No Lessonlock panel on a work item | Nobody has added it there | Apps icon under the title → *Lessonlock*; for the whole project, the panel's `⋯` → *Show for all work items* (Jira administrators only) |
| The panel is not offered at all, and a gated transition fails with *the app that provided validator "Lessonlock gate" is not allowed to access this project* | An organization data security policy blocks apps in the project; Jira refuses the transition itself and the gate is not asked | Ask an organization admin: Atlassian Administration → Security → Data protection → Data security policy |
| A transition is refused with `CHECKS_UNVERIFIABLE` and *cannot see … as an app* | Jira refuses the app's own read of that work item | The message names what to check: the project's permission scheme and the work item's security level. A data security policy is not this case (the row above). A person who may edit it can send the request from the panel |
| Your tool call is refused with *AI assistants are disabled by the Jira administrator* | The main switch is off, or your kind of client is *Off* at every privacy level and in every project (the text then names the kind of client) | Only an administrator can change it; say so and stop |
| `get-lessonlock-status` answers *Lessonlock does not share anything about PAY-5 with this AI assistant: …* and names a privacy level | The AI access of that project, or of a project one of its lessons came from, gives your kind of client nothing: the default for an external client at `SEALED`, or *Off* in that project | Send the person to the Lessonlock panel; only an administrator can widen the project |
| Your tool call is refused with the daily limit | The site's cap is used up for this UTC day | It resets at 00:00 UTC |
| `read-incident-postmortem` refuses, status still works | The project's AI access does not grant your kind of client the incident text | The person can propose with rules in the panel instead, or an admin can widen that project |
| **Confirm** is disabled on a proposal, with *You proposed this lesson, so another person confirms it.* | The person proposed it in the panel, or asked the Lessonlock agent in Rovo to save it, and nobody else made its last edit: the proposer does not confirm their own lesson. A lesson you stored through `propose-lessons` names no proposer, so anyone who may edit the incident confirms it, the person who asked you included, unless they edited it last | Another person confirms it, or an admin allows self-confirmation on a single-user site |
| **Confirm** is disabled with *You edited this proposal last, so another person confirms it.* | The person made the last edit of the proposal, so they wrote the version shown; its proposer, or anyone else who may edit the incident, may confirm it | Another person confirms it, or an admin allows self-confirmation on a single-user site |
| **Confirm** is refused with *Someone edited this proposal after the panel showed it to you, so it was not confirmed.* | Another person saved an edit after the person's panel loaded; a confirmation is for the version on screen | Read the version the panel now shows, and confirm it if it is right |
| **Retire** is disabled with *Only a person who administers this project (Administer Projects) can retire a lesson.* | Retiring takes *Administer Projects* on the project of the lesson's incident, whatever the single-user switch says | A project administrator retires it, or the person proposes a replacement with **Replace…**, which another person confirms |
| The MCP endpoint answers *… is not allowed to expose its tools over the external MCP endpoint on this site* | Confluence is connected to the app; an issue Atlassian acknowledged on 2026-11-05 (not re-checked since) | The site admin switches *Expose tools to MCP-compatible apps* off and on again (README, *From a Confluence postmortem*) |
| The panel still says `CLEARED` after a Jira field changed | The panel reads the work item when it opens and after its own buttons | Reload the work item; the gate evaluates live either way |

## Facts not to get wrong

- **The privacy level is this app's setting**, per project, on its admin page. It is not Jira's issue security level
  and not Jira's data classification.
- **The level decides what AI clients are told**, not what the app sends anywhere: see [*How Lessonlock decides*][skill].
  It also decides whether the expiry comment names the lesson and its checks: at SEALED it names neither.
- **Secrets are replaced before any incident text leaves the app**, at every level — the ones its scanner recognises,
  which is a guard against the common accident, not a data-loss-prevention system.
- **A declared model or route is declared, not verified.** Saying `host-local` buys nothing; only a request signed by
  a gateway the administrator registered is answered as local or internal. The signature proves that the request
  passed through that gateway, not where the model runs, and until the administrator gives that row levels of its own
  a signed request gets exactly what an external client gets.
- **Nothing the app asks for leaves Atlassian**; the one model it calls itself, *Draft with Forge LLM*, runs on
  Atlassian's platform, is off by default and never used at `SEALED`.
- **The app cannot read which workflows carry its gate.** It reports only where it has seen the gate run, and says
  *Not observed yet* rather than claiming coverage.
