# Lessonlock for Jira

**Lessons from past incidents become required checks on the next Jira change. An approval expires when the team
learns something new, and you decide who may approve and what each AI may be told.**

A Forge app for Jira Cloud, built for Atlassian Codegeist 2026 (category *Apps for Software Teams*, bonus category
*Best Agents*). It runs entirely on Atlassian: Forge functions, Forge SQL and UI Kit. It needs no external service and
no external AI provider; Rovo, MCP clients, drafting with Atlassian-hosted Claude (off by default) and the Bitbucket
companion app are optional extras.

## For judges

**The ten-minute path:** [Try it in ten minutes](#try-it-in-ten-minutes), steps 1–10. Install by the link, add the
gate to the transition to *Done*, load the sample data, confirm two lessons from the sample incident, watch the gate
block the sample change, clear it and approve, then confirm one more lesson and watch the approval expire. It needs a
Jira administrator and a company-managed project; it does not need Rovo. Testing alone, do step 5. The flow is drawn
under [What it does](#what-it-does).

**A checklist, if it helps:** [Checking that Lessonlock works](docs/judge-checklist.md) lists every part you may test —
the ten steps, the administrator's views, who may do what, Rovo, MCP, Bitbucket and Confluence — with the minutes each
takes, what it needs and the sign that it worked, as seen on 2026-12-21. You, or an AI assistant helping you, may use
it while you test; this README stays the reference.

**Control, the second difference:** [Who may do what, and what AI may be
told](#who-may-do-what-and-what-ai-may-be-told) is the map — who may confirm, attest, approve, send back, revoke and
override, and what each AI client may be told about a project, each with its setting, its default and its audit log
entry. In the walkthrough: step 5, and under *More to try* a project at `SEALED` asked from an MCP client and *With a
second person* (about five minutes: the proposer and the assignee rules, *Who may approve* and an override). Video
[youtu.be/yVwwYd9CTbU](https://youtu.be/yVwwYd9CTbU), from about 3:20: the settings for people — who confirms, who
approves, an override and its audit log entry; what each AI may be told is named on one card near the end and shown
in the optional second part, [youtu.be/TyU7HwDtw4Q](https://youtu.be/TyU7HwDtw4Q).

Where to look, criterion by criterion:

| Criterion | Where to look |
|---|---|
| Technological Implementation | [How it works](docs/pitch/how-it-works.md), with *What has been exercised live* and what only unit tests cover; [the design record](docs/design/core-loop.md) (data model, gate rules, live checks with their dates); [Reason codes](#reason-codes); [Repository](#repository). |
| Design | Steps 7–9 of [Try it in ten minutes](#try-it-in-ten-minutes): the panel, the one word in the right-hand column, the gate's message; [Install now, gate later](#install-now-gate-later); video [youtu.be/yVwwYd9CTbU](https://youtu.be/yVwwYd9CTbU), about the first two minutes: from the incident to the first approval. |
| Potential Impact | [Product value](docs/pitch/product-value.md) (who it is for, impact stated as narrowly as it is true); [No postmortem process? One sentence is enough](#no-postmortem-process-one-sentence-is-enough); [Fitting Lessonlock into an existing Jira](#fitting-lessonlock-into-an-existing-jira). |
| Innovation | *What makes it different* under [What it does](#what-it-does); [What is actually different](docs/pitch/product-value.md#what-is-actually-different); [Who may do what, and what AI may be told](#who-may-do-what-and-what-ai-may-be-told); video [youtu.be/yVwwYd9CTbU](https://youtu.be/yVwwYd9CTbU): the approval expiring when a new lesson is confirmed (from about 1:55) and who may approve and override (from about 3:20). |
| Presentation | This README and the guides for an administrator ([install](docs/guides/install.md), [set up](docs/guides/setup-admin.md)); [What the gate checks, and what it does not](#what-the-gate-checks-and-what-it-does-not); [Limitations of this version](#limitations-of-this-version); video [youtu.be/yVwwYd9CTbU](https://youtu.be/yVwwYd9CTbU). |
| Best Agents (bonus) | [With Rovo](#with-rovo-optional): the Lessonlock agent calls the same evaluation the gate enforces, and drafts lessons it cannot confirm, attest or approve; its skills are in `jira-app/skills/`; [the Lessonlock tools for MCP clients](#from-chatgpt-claude-or-another-mcp-client-optional); video [youtu.be/yVwwYd9CTbU](https://youtu.be/yVwwYd9CTbU), from about 2:30: the Lessonlock agent explaining an expired approval. |

**Numbers**, measured on 2026-12-21 on the code of the release tagged `codegeist-2026` (`npm test` in each app; the
rest read from the code):

- Tests: the Jira app 1393, of them 1385 pass, 0 fail and 8 *todo* (known defects written down as tests and not yet
  fixed); the Bitbucket companion 89 pass, 0 fail; the gateway in `tools/lessonlock-gateway/` 39 pass, 0 fail.
- Forge SQL migrations: 31 (`v001`–`v031`, `jira-app/src/store/schema.js`).
- Scopes of the Jira app: 3 — `read:jira-work`, `write:jira-work`, `report:personal-data`. External egress: none (no
  `permissions.external` in `jira-app/manifest.yml`); the companion's one outside address is the Jira app's web trigger.
- Modules of the Jira app: an issue panel, an issue context, an admin page, a workflow validator, a Rovo agent with 3
  skills and 4 actions, an MCP module with 4 tools, an LLM module (drafting with it is off by default), SQL, 2 event
  triggers (app installed or upgraded; work item updated), a scheduled trigger, a web trigger, 3 queue consumers and a
  Confluence context menu. The companion: a merge check, a pull request card, a pull request action and a workspace
  settings page.

## What it does

A team is reminded of what it has already learned, on the change where that knowledge matters, and the reminder is
not optional: the release transition does not pass until the lessons the team confirmed are satisfied and a reviewer
approves.

```mermaid
flowchart TD
    INC["Incident in Jira, with a postmortem"]
    INC -->|"rules read its headings"| PROP
    INC --> AIC["An AI client drafts:<br/>Rovo agent, MCP client,<br/>Forge LLM (off by default)"]
    LEVEL["Privacy level of the project"] -.->|"decides what each AI client may read"| AIC
    AIC --> PROP
    CONF["A sentence selected<br/>on a Confluence page"] --> PROP
    PROP["Proposed lesson, quoting its source"]
    PROP -->|"another person confirms"| LESSON["Confirmed lesson for payments-db<br/>knowledge version: payments-db v2"]
    LESSON --> CHECKS["Checks on every change with payments-db:<br/>attest with evidence, or a field rule read live"]
    CHECKS -->|"checks done, a reviewer approves"| APPROVAL["Approval stamped at payments-db v2<br/>stamp 3f9a1c2b4d5e"]
    APPROVAL --> GATE{"Lessonlock gate:<br/>workflow validator on Done"}
    GATE -->|"CLEARED"| DONE["Transition allowed"]
    NEW["Later: a person confirms a new lesson<br/>payments-db v3"] -->|"the stamp says v2"| EXPIRED["Approval expired: KNOWLEDGE_CHANGED<br/>kept in the history as what the team knew then"]
    EXPIRED --> GATE
    GATE -->|"blocked, with a reason code"| REVIEW["Re-review: the new check,<br/>approve again at v3"]
    REVIEW --> APPROVAL
    PR["Bitbucket companion:<br/>pull request merge check"] -.->|"same evaluation, reason code only"| GATE
```

In five steps:

1. **An incident gets a postmortem.** On the incident, Lessonlock reads the postmortem sections of the description
   (*Root cause*, *What we will do differently*, *Action items*, …) and proposes lessons, each with its source
   excerpt; on a site with Rovo, the Lessonlock agent can draft them from the postmortem too, and so can your own AI
   assistant through MCP, even a model on your own machine (the client says which model and where it runs; the panel
   shows that as declared, not verified). A person edits and **confirms** them; nothing becomes a check while a lesson
   is only proposed.
2. **A confirmed lesson becomes checks** on every work item that shares a Jira component with it: *attest with
   evidence* ("Migration sets lock_timeout"), or a *field rule* read live from Jira ("label `rollback-plan` present",
   "*Rollback plan* is filled in").
3. **A reviewer approves** a change once every check passes. The approval is stamped with the *knowledge version* of
   each component — the number of lessons ever confirmed for it, shown as `payments-db v3` — and gets a short
   **stamp hash** (`stamp 3f9a1c2b4d5e`). The panel, the gate message, the expiry comment, the audit log and the
   answers to AI clients all quote it, so anyone can match what they read to the stamp it names (the hash identifies
   the stamp, not the person: approving the same state again after a revoke gives the same hash). A reviewer who would
   rather not approve presses **Send back…** and says why: the reason stays in the panel until the next approval, is
   posted as the reviewer's comment on the work item, and, when the reviewer may edit the work item, becomes a
   proposed lesson for its components (another person confirms it), so what a review catches is not lost. An approval
   that has already expired ends with the send-back. The gate does not change. When an admin allows it, a project
   admin can **override** a block for one transition with a written reason (`OVERRIDDEN`): it is not an approval, it
   lapses after 24 hours or when the team confirms a new lesson, and a pull request stays blocked.
4. **The workflow gate** on the release transition re-checks everything live and fails closed with a reason code.
5. **When the team confirms a new lesson** for a component, every approval that the lesson applies to and that was
   stamped with an older version of it expires (a lesson does not apply to the work item it was learned from, and with
   *Lessons apply: only in the incident's project* not outside that project): Lessonlock comments on the work item,
   the panel lists what is new since the approval, and the transition is blocked again until the new checks pass and
   someone re-approves. The comment goes to at most the 500 most
   recently approved work items on those components and skips done ones; the gate blocks every expired approval
   either way.

What makes it different from decision logs and release gates:

- **Knowledge-versioned approvals.** An approval is a statement about what was known at the time; new knowledge
  invalidates it, not a timer. An approval expires because the team learned something, and the expired approval is
  not deleted: it stays in the history as what the team knew then.
- **Who may do what, and what AI may be told, is the Jira administrator's decision — and every decision is in the
  audit log.** For people: the person who wrote a proposal as it stands does not confirm it, the assignee does not
  approve their own change, the reviewers can be the holders of one Jira permission, and the one way past a block
  without an approval — a project admin's override with a written reason — is off by default and lasts one
  transition. For AI: a privacy level per project and an *AI access* table decide what the Rovo agent, an external
  client such as ChatGPT or Claude, and a model behind a gateway the admin registered may each be told; a main switch
  and a daily limit sit above them, and no AI client can confirm, attest, approve or override anything. The map:
  [Who may do what, and what AI may be told](#who-may-do-what-and-what-ai-may-be-told).
- **Lessons come from incidents**, with provenance, and turn into concrete checks — not into a document nobody reads
  before the next change. A lesson the rules or an AI client found in an incident quotes it word for word (one typed
  by hand carries its own words); when another incident teaches the same
  thing, **Link an existing lesson…** on it adds a quote, and the lesson reads *Confirmed by 2 incidents*. A confirmed
  lesson never changes: **Replace…** proposes a better wording, the old one applies until the replacement is
  confirmed, and the panel then shows *Previously: …* — the history stays.
- **AI proposes, a person confirms — and the draft says where it came from.** Rules, the Rovo agent or an MCP client
  propose lessons; every lesson carries its source and a verification state, an AI-drafted lesson says whether it was
  found in the postmortem, and nothing becomes a check until a person confirms it. On a change, proposals for its
  components show only as a hint — *2 proposed lessons for payments-db await confirmation* — and never block it.
  Nothing with a secret in it becomes a lesson: every save — by hand, by rules or by an AI client — is scanned
  for keys, tokens, passwords and card numbers in the forms its rules recognise and refused if it holds one (the forms
  it misses are listed under *Limitations of this version*); personal data such as an email address is flagged on the
  lesson for the person who confirms it.

## Who may do what, and what AI may be told

A release gate is only as good as the rules about who may get past it. Lessonlock sets two kinds: what each **person**
may do on a lesson or a change, and what each **AI client** may be told about a project. A Jira administrator sets both
on the admin page (**Settings** tab), most start at the cautious value (the main switch for AI starts on, with no daily
limit until an administrator sets one), and the audit log records both the changes
and the acts they allow or refuse. This is the map; the details are in [What the gate checks, and what it does
not](#what-the-gate-checks-and-what-it-does-not), [Fitting Lessonlock into an existing
Jira](#fitting-lessonlock-into-an-existing-jira), [Privacy levels](#privacy-levels) and [AI controls](#ai-controls).

**What each person may do**

| Rule | Where it is set | Default | In the audit log |
|---|---|---|---|
| The person who wrote a proposal as it stands — the one who edited it last or, if nobody else edited it, the one who proposed it — does not confirm it; anyone else who may edit the incident does, so when another person made the last edit of your proposal, you may confirm it. A confirmation is for the version the panel showed: if someone saved an edit after the panel loaded, it is refused and the panel shows their version. The assignee does not approve their own work item, send it back or revoke its approval. The panel disables the button and says why (*You proposed this lesson, so another person confirms it.*, *You edited this proposal last, so another person confirms it.*). A proposal nobody is named on — drafted through an MCP client or by Atlassian-hosted Claude — is confirmed by anyone who may edit the incident except the person who edited it last. | One exception for a site with one person: *Allow one person to confirm their own proposals and approve their own work items (single-user sites)* | off | *Lesson confirmed* marked *self-confirmed by the proposer* or *self-confirmed by the person who edited it last*, *Work item approved* marked *self-approved by the assignee*; the switch itself is a *Setting changed* entry |
| Who may approve, send back from review and revoke an approval: anyone who may edit the work item, or only the holders of one Jira permission on it — *Resolve issues*, *Close issues*, *Transition issues* or *Administer projects* — asked of Jira as that person, so the project's permission scheme decides. A stored value that cannot be read falls back to the strictest choice. | *Who may approve and send back* | anyone who may edit the work item | *Work item approved*, *Sent back from review* (with the reason), *Approval revoked*; *Setting changed* |
| Attesting a check, withdrawing an attestation, proposing, confirming, rejecting and retiring lessons need permission to edit the work item (for a lesson, its incident). An attestation records the evidence the person typed. Confirming takes a person other than the one who wrote the proposal as it stands; retiring takes a project administrator (*Administer Projects* on the project of the lesson's incident, asked of Jira as the person: a Jira administrator or the project's lead outside its *Administrators* role does not hold it, and on a new site that role may be empty), and anyone else proposes a replacement with **Replace…**, which another person confirms. The single-user switch above does not open **Retire**. | Jira's permission scheme | Jira's own | *Check attested* (with the evidence), *Attestation withdrawn*, *Lesson proposed*, *Lesson confirmed*, … |
| A project administrator may let one work item through **one** gated transition without an approval, with a written reason (10–2000 characters, scanned for secrets). The override lasts 24 hours at most, is used up by the first transition it lets through, is void as soon as a lesson is confirmed for one of the work item's components, never covers `CHECKS_UNVERIFIABLE`, and is posted as the administrator's own comment (if Jira refuses that comment, the override still stands, and the panel and the audit entry record that the comment was not posted). A project administrator who is the work item's assignee does not override it, unless self-approval is allowed, as they do not approve it. The checks and the approval do not change, and a pull request stays blocked. | *Allow project admins to override a block* | off | *Block overridden* (the reason word for word), *Override used*, *Override revoked* |
| The admin page and every setting on it. Jira shows the page to Jira administrators only, and every button on it checks again on the server. | — | Jira administrators | *Setting changed*, naming the person |

**What each AI client may be told**

| Control | Where it is set | Default | In the audit log |
|---|---|---|---|
| A main switch: off, every request of the Rovo agent and of every MCP client is refused before Lessonlock reads any work item, and drafting with Atlassian-hosted Claude stops too. | *AI assistants may use Lessonlock* | on | each refusal, reason *switched off by an admin* |
| A privacy level per project, `OPEN`, `FILTERED` or `SEALED`. An answer that draws on several projects gets the most restrictive. | *Privacy level per project*, *Projects without a level* | `FILTERED` | *Setting changed* |
| What each kind of client gets at each level — the Lessonlock agent in Rovo, external clients (ChatGPT, Claude and any request without a valid gateway signature), models inside the organisation, models on the user's machine: *Off*, the reason code only, the names of lessons and checks, the incident text for drafting. Adjustable per project without changing its level, within limits the server keeps: at `SEALED` only a model on the user's machine may ever get the incident text. | *AI access* | the table under [Privacy levels](#privacy-levels): at `SEALED` the Rovo agent gets the code, an external client nothing | every request, with what the client got and whether the level or the project's adjustment decided it; a request that got more than an external client would is marked |
| A request is answered as a model inside the organisation or on the user's machine only when a gateway the admin registered signed it. A route the client merely declares counts for nothing, and is shown as *declared, not verified*. | *Local AI gateways* (public keys only; **Revoke** stops a gateway at once) | none registered | the gateway that signed, or why the signature did not count; adding and revoking are *Setting changed* |
| A daily limit on AI requests for the site. | *AI requests per day for this site* | no limit | each refusal, reason *daily AI limit reached* |
| The one model the app calls itself, Atlassian-hosted Claude, for `OPEN` and `FILTERED` projects only, with its own daily limit. | *Draft lessons with Atlassian-hosted Claude (Forge LLM)* | off (20 calls a day once on) | *Forge LLM call* with the tokens, *Forge LLM call refused* with the reason |
| What it all came to: requests by day, client, project and purpose, denials by reason, and an estimate of tokens and cost for MCP clients — a lower bound, against prices the admin enters. | the **AI usage** tab; prices under *AI cost estimate* | no prices | it reads the audit log and adds nothing |

Every request from an AI client about a work item the asker can see is an audit log entry with the client, the level,
what was sent and its size, never the text (the exceptions are under *Audit gaps* in *Limitations of this version*); **Export** on the **Audit log** tab gives it as CSV, without account IDs.
If a stored site-wide AI setting cannot be read, every AI request is refused until an administrator sets it again: Lessonlock
does not guess. The panel, the rules and the gate never use AI, so none of these controls can stop a team's own work.

What has been seen on a site, and what only unit tests cover, is listed in
[How it works](docs/pitch/how-it-works.md) and dated in [the design record](docs/design/core-loop.md). Among these
rules, unit tests alone cover an override lapsing after 24 hours, two transitions racing for one override, the server's
own refusal of a person outside *Who may approve and send back* (the panel disables the buttons first, so a live run
sends no request) and a stored *Who may approve* value that cannot be read. Of the rules this version changed, unit
tests alone cover a proposer confirming another person's edit, a send-back that proposes no lesson and the Forge LLM
job refusing because the level changed after the press; a confirmation refused for an edit saved after the panel
loaded, the last editor's refusal, a send-back ending an expired approval and the expiry comment at `SEALED` were seen
on the development site on 2026-12-21, and **Retire** disabled for a Jira administrator outside the project's
*Administrators* role on production 4.6.0 the same day.

## No postmortem process? One sentence is enough

Lessonlock is often read as something for teams that already run postmortem reviews. It is not. What it needs from
an incident is **one sentence about what broke and what to do differently** — the rest of the machinery is about not
losing that sentence.

Three questions are the whole procedure. The panel asks them on an incident that is **closed** and that no lesson
has come out of yet — the case where a postmortem is most likely to be skipped. On an open incident, the sample of
step 7 included, it offers the shorter invitation to propose lessons from the description instead. The questions are
the same wherever you meet them: here, in the panel and in the optional Automation rule.

1. **What broke?** — in one sentence, in plain words.
2. **What would have caught it before the release?** — the check a person could have made.
3. **Which component must carry that check from now on?** — this is the one that turns the story into a rule.

The first two are in every postmortem template there is. The third is the one Lessonlock is built around: it binds
the answer to a Jira component, and from then on every change touching that component carries the check.

Lessonlock does not guess what an incident is, either: a work item counts when its type or a label contains
*incident*, *postmortem*, *post-mortem* or *post-incident*, and a team that names them otherwise lists its own types
and labels under **Settings** → *What counts as an incident*.

Where that sentence can come from:

- **Write a lesson** in the Lessonlock panel: type it, press **Propose**, someone else confirms it. No description,
  no sections, no document.
- **Propose lessons from description** reads the description, and it does need one line that marks where the
  lessons are: a heading, or simply a paragraph beginning *Lessons:*, *Lessons learned:*, *What we will do
  differently:*, *Action items:*, *Follow-ups:* or *Prevention:* (a *Root cause:* line becomes the rationale). A
  heading in another language is read when it carries the English name in parentheses, for example *Первопричина
  (Root cause)*, or on the other side of one slash (*Уроки / Lessons learned*). One
  line, not a document. Without it the button warns *No lesson sections found in the description* and stores
  nothing; with a heading but nothing written under it, it says that instead, so you know which of the two to fix.
  If your team writes plain prose, use **Write a lesson** or an AI client, which need no headings at all.
- **An AI client** — the Lessonlock agent on a site with Rovo, or your own assistant through MCP, including a model
  on your machine — reads the description **and the incident's comments** as they are, with no headings needed.
  Teams that never write postmortems still say something in the comments when they close an incident, and that is
  enough to draft from. Every draft is marked **Found in the postmortem** with the sentence it came from, or **Not
  in the postmortem**, and a person confirms it. (Drafting from comments is covered by unit tests; it has not yet
  been run live with Rovo.)
- **Send back…** on a review: the reason a reviewer types becomes a proposed lesson (when they may edit the work
  item), so a lesson can start from a review rather than from an incident.
- **A sentence selected on a Confluence page**, if your postmortems live there.

The check against the incident's text asks only that the quote **exist**, not that the text be good. A short
description with a sentence in it is checked like any other, and the lesson is marked *Not in the postmortem* if it
is not there; **Not checked against the postmortem** is for the case where there was nothing to check against — no
text, no sentence in it, or comments Lessonlock could not read — so a check that did not run is never reported as a
failed one.

**Never written a postmortem?** Admin page → **Load sample data** creates one: the sample incident's description is
a short postmortem — a summary, a root cause, two things the team will do differently, a timeline — and step 7 of
the walkthrough turns it into the three checks that then block the sample change (two attestations and the label
rule, as step 8 lists them). It is there as an example to copy,
not only as test data.

## Try it in ten minutes

You need a Jira Cloud site where you are a **Jira administrator** and a **company-managed** software project
(Lessonlock scopes lessons by Jira component, and Jira components exist only in company-managed projects). Rovo is
not needed.

These are the same steps as the guides for an administrator, told in one run on sample data:
[install](docs/guides/install.md), then [set up](docs/guides/setup-admin.md). The guides add what a walkthrough has
no room for — the sign that each step worked, including the signs that look like failures and are not — and
[running it afterwards](docs/guides/operate-admin.md) is the reference for the administrator from then on. An AI
assistant helping somebody through this has [its own guide](docs/guide-for-ai-assistants.md), with the boundary of
what it may do itself.

1. **Install.** Open the [installation link][install] (the same link is in the Devpost submission) → **Get app** →
   pick your site → **Install**. The installation page itself lists the permissions, in its *Permissions* section
   before you press **Get app**: *View Jira issue data*, *Create and manage issues* — that is the comments and the
   sample work items — and *Personal data reporting API*. The site picker lists only the sites where the account
   signed in to that page is an administrator ("This only lists sites that you are an admin of"); if your site is
   missing, the browser has the page open under another Atlassian account than the one that administers your site,
   so open the link in a private window and sign in with that one (seen on 2026-12-21). Installation takes about a
   minute; after "Installation successful" wait one more minute while the app sets up its database. The dialog may
   still say *Installing…* when the app is already there (seen on a demo site on 2026-12-09): after two minutes, go
   on to step 2. Opened in that minute, the admin page says *Lessonlock could not load*; opened **before** the
   install finishes, the address of step 2 is a plain Jira 404, which means the app is not there yet rather than
   broken.
2. **Open the Lessonlock admin page.** The surest way is its address — replace `<your-site>` with your site's name:
   `https://<your-site>.atlassian.net/jira/settings/apps/get-started/ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6/5025cf97-9360-4619-ab60-69f08ff25165`.
   The address needs only a Jira administrator. The way through the menus needs a site or organization
   administrator as well, which you are on a site of your own: Atlassian's documentation gives the *Connected apps*
   page to organization, site and unit admins, and says that an administrator of one app, Jira's included, has no
   access to Atlassian Administration (read on 2026-12-20; not tried with such an account).
   Through the menus, app management lives in Atlassian Administration, not in Jira itself: Jira **Settings** (⚙) →
   **Marketplace apps** (on older sites **Apps** → **Manage apps**) → the banner *App management has moved* →
   **Take me there**, which opens your site's **Connected apps** in a new tab → the row *Lessonlock for Jira* → **View
   app details** → the **Connections** tab → the row *Jira* → **⋯** → **Get Started** (also offered as **Configure**).
   Until December the ⋯ sat on the app's own row; on 2026-12-09, on three sites, it had moved to the *Jira* row of
   the **Connections** tab.
   (In Atlassian Administration's own menus, *Connected apps* sits under the site's **Site settings**, not under the
   organization's **Apps**.) The page is a checklist: press **Refresh the checklist** after each step below (it also
   refreshes when you return to its **Get started** tab). Keep it open.
3. **A project with a component.** Open the project and, from the **⋯** menu next to its name, choose **Space
   settings** (older sites call it *Project settings*) → **Components** → create one, for example `payments-db`.
   **No Components section there?** Then the project is team-managed, which has no components and which Lessonlock
   therefore cannot scope lessons by — the project picker on the admin page marks such a project *(KAN) —
   team-managed*, and the bottom of the **⋯** menu reads *Software space · Team-managed*. The project a new site
   creates for you by its first-run wizard is one of these, so make a company-managed one: in the sidebar,
   **Spaces** → **+** (*Create space*) → *Software development* → *Kanban* → **Use template** (**Try this
   template** on some sites) → *How your space is managed:* **Company-managed** (a list beside the name and the key
   on the first screen) → name it, for example `Payments` (any free name will do) → **Next**, and answer the
   screens that follow: keep the suggested configuration and press *I'll do this later* where it is offered. Some
   sites end on **Done**; on others *I'll do this later* on the last screen takes you straight to the new space's
   board (the number of screens differs too: three on two sites, five on another, on 2026-12-09 and 2026-12-21).
   **A site with only Jira Service Management** has no Jira Software yet: the first time you choose a software
   template there, Jira asks you to accept the Atlassian Customer Agreement to add Jira Software, takes you through a
   short wizard of its own and sets up a first project — team-managed, like every first-run project — in about two to
   three minutes (*Setting up your project… About 2 minutes left*, then *Welcome to Jira*; seen on 2026-12-21). Wait
   for it, then create the company-managed space as above.
4. **Add the gate to the workflow.** Jira does not let an app do this. **Space settings** (*Project settings* on
   older sites) → **Workflows** → edit the
   workflow → **Text** view (the editor opens in *Diagram* view; switch it to **Text**) → the transition to **Done**
   → **Rules** → **Validate details** → **+** → **Lessonlock gate** → **Select** → **Add** → **Update workflow**
   (the button itself, not the arrow beside it, whose only entry is *Save as new workflow*), the same path as on the
   admin page's checklist. *Workflow updated* is the sign it worked.
   The default *Software Simplified Workflow* works as it is. Jira does not let an app read which workflows carry the
   gate, so Lessonlock records where its gate actually ran: the admin page's **Get started** tab ends with *Where the
   gate has been seen*, one row per project with the transitions the gate ran on, a warning for a project where people
   approve or attest but the gate never ran, and *Not observed yet* where nothing happened; the panel on a work item
   that lessons apply to says so too while the gate has not run in its project.
5. **Who confirms and who approves — and testing alone.** The rule: the person who wrote a proposal as it stands —
   the one who edited it last, or its proposer if nobody else did — does not confirm it, and the assignee does not
   approve their own work item; the panel disables the button and says why. One switch makes the exception for a
   site with one person, and the audit log marks every self-confirmation and self-approval
   it lets through: admin page → **Settings** → *Allow one person to confirm their own proposals and approve their
   own work items (single-user sites)*, off by default. Testing alone, switch it on: steps 7 and 9 have you confirm
   what you proposed. The approval half you may not need: the sample change arrives **unassigned**, and a work item
   nobody is assigned to may be approved by anyone who may approve — it matters once you assign one to yourself. The
   rest of the rules: [Who may do what, and what AI may be told](#who-may-do-what-and-what-ai-may-be-told); to see them
   with two people, *With a second person* under *More to try*.
6. **Load sample data.** Admin page → **Get started** → choose the project and the component → **Load sample data**.
   Lessonlock creates an incident with a postmortem and a change, both with your component, labelled
   `lessonlock-sample`. No lessons are written: that is your part. (The sample incident counts as one because of its
   labels `incident` and `postmortem`; nothing needs setting. A team that names incidents otherwise lists its work item
   types and labels under **Settings** → *What counts as an incident*.)
7. **Propose and confirm lessons.** Open the sample incident. Jira shows an app's panel only where someone put it,
   so put it there: under the title, press the unlabelled icon whose tooltip reads *View app actions* → **Lessonlock**
   (there are two or three icons there, depending on the site: the middle of three on 2026-12-09, the first of two on
   2026-12-21; go by the tooltip). The panel appears at the **bottom** of the work item, below the fields and
   above *Activity*, not under the title where you pressed. Then open the panel's own menu (the ⋯ on its header) →
   **Show for all work items**: as a Jira administrator, which you are on your own site, that one click gives the
   panel to every work item of this project, the ones that already exist included — otherwise you would be adding it
   work item by work item. Nothing on screen confirms the click; the sign that it worked is that the same menu now
   offers **Hide from all work items**. Press **Propose lessons from description**: two proposed lessons appear, each
   with the root cause as its rationale and the description as its source. **Edit** one if you like, then **Confirm**
   both: the first **Confirm** reports `payments-db v1`, the second `payments-db v2`. Do not **Reject** them to see
   what happens: a rejected card stays on the incident as *Rejected*, and the same sentence is not proposed again from
   that incident (seen on a demo site on 2026-12-15; the second proposal's result is from the code, not tried on
   screen). If it happens, **Write a lesson** in other words, or use another incident.
8. **See the gate block, then clear it.** Open the sample change: its Lessonlock panel is there from step 7 and
   shows three open checks. The same status stands in the right-hand column of every work item, with nothing to
   add: the **Lessonlock** entry under *Apps* (in a Jira Service Management project, at the bottom of the right-hand
   column) says in one word what the gate does with it, *Blocked* here (*Ready*, *Expired*, *Passes once*; nothing
   where no lesson applies), and expanded it gives the reason code, the count of open checks, the approval's stamp
   hash once there is one, and a pointer to the panel. That one word is read when the work item loads: after a button
   of the panel it keeps the earlier word until you expand the entry or reload the work item, while the expanded
   entry follows the panel at once (the lag was seen on a demo site on 2026-12-15). Try to move it to **Done**: Jira refuses with
   *"Lessonlock: CHECKS_OPEN …"* naming the check and the lesson. On a transition without a screen, as in the default
   workflow, the refusal is a notice at the bottom left of the page — titled *Transition failed* on one site and *We
   couldn't move your work item* on another (both seen on 2026-12-21) — and Jira may cut a long message short there;
   the panel's banner has it whole (seen on a demo site on 2026-12-15). Before the notice the
   status may show **Done** for two or three seconds and then jump back: that is Jira showing the move before its
   validators have answered, not the gate letting it through, so read the status after the notice (seen on
   2026-12-21). First add the label `rollback-plan` to the work
   item — click the empty part of the **Labels** field, beside the label already there, so that its input opens
   (clicking a label itself opens a search for it instead), and type only once the input is open: with nothing
   focused, letters are Jira's keyboard shortcuts, and the *c* of `rollback-plan` opens *Create* (that check reads
   the work item live; which of the three it is depends on the order you confirmed the lessons in). Then, in the panel, **Attest…** the two attestation checks with a short note
   of evidence: the panel reads the work item again after each of its own
   actions, so the label check turns **Done** too (if the panel still shows it open, reload the work item). Press
   **Approve**: the panel shows **CLEARED**, the column *Ready* (once expanded or reloaded, if it still says
   *Blocked*), and the
   approval line carries the knowledge version
   and a stamp hash, for example `at payments-db v2 · stamp 3f9a1c2b4d5e`, and the lozenge **Current**. (The sample change is
   unassigned, so this is not a self-approval and nothing says it is; the note appears when the work item is
   assigned to the person approving it.) Leave the work item open for the next step.
9. **Watch the approval expire.** Back on the incident, **Write a lesson**, type for example *Check replica lag on
   payments-db before running a backfill.*, press **Propose**, then **Confirm** it: `payments-db v3`. Within seconds
   Lessonlock comments on the change. Reload the change, or open it again: a tab left open from step 8 can go on
   saying **CLEARED**, because Jira's newer work item view does not tell apps that a work item changed (see
   `SCOPE_CHANGED` under *More to try*; this is from the code and the record of 2026-12-11, not tried on this step).
   Its panel now shows the approval as **Expired** and the new lesson as **New since
   approval**, the right-hand column says *Expired*, and moving it to Done is refused with *"Lessonlock: KNOWLEDGE_CHANGED … (payments-db v2 → v3, stamp
   3f9a1c2b4d5e)"*. The
   comment names the expired approval by the stamp hash from step 8, and the audit log quotes the same hash: the old
   approval stays on record as what the team knew then. Attest the new check, **Approve again**, move to Done:
   allowed.
10. **Audit log.** Admin page → **Audit log** (press **Refresh** if the tab was already open): every proposal,
    confirmation, attestation (with its evidence), approval, expiry, setting change and AI request about a work item the
    asker can see, with who and when. Entries are never deleted; when Atlassian reports an account closed, its ID is
    erased from them. **Export** below the table gives the audit log of the last 7, 30, 90 or 365 days as CSV, or every
    lesson as JSON (state, components, checks, sources, replacements, knowledge versions), as text to copy into a file —
    for an auditor or a move to another site. People appear as roles (a person, the app, an AI client), never as
    accounts. An export holds at most 2000 audit entries or 500 lessons and says so when it is cut; each export is
    itself an audit entry.

**More to try.**

- `EVIDENCE_CHANGED`: on an approved change, **Withdraw** an attestation and **Attest…** it again; the approval no
  longer covers the evidence, so a new approval is needed.
- `SCOPE_CHANGED`: add to an approved change another component whose confirmed lessons are not in the approval
  already; a component whose lessons the stamp covers changes nothing. The panel reads the work item again after its
  own buttons and when Jira tells apps that the work item changed. Jira's newer work item view (an address with
  `/jira/browse/`) does not tell them at present, so there the panel keeps saying **CLEARED** until you reload the
  work item — the gate, which evaluates live, blocks the transition either way.
- On a second work item that counts as an incident (by its type or label) and shares the component,
  **Link an existing lesson…** adds that incident's own quote: paste a sentence of **its** description, at least 12
  characters and word for word, or Lessonlock refuses it. What it adds is the provenance — the lesson reads
  *Confirmed by 2 incidents* and shows that incident's sentence — and the panel says as much: *Its checks and every
  approval stay as they are*. While lessons apply across the site (the default) the lesson's checks were already on
  that work item through the shared component, so nothing on screen changes but the provenance. Linking does move a
  lesson where it did not apply before in one case only: when an admin set *Lessons apply* to the incident's own
  project, where the panel instead says *It applies in this project from now on …*.
- **Replace…** sits on the card of the incident a lesson was learned from, not on a linked one, where lessons are
  read-only. It proposes a new wording, and the old lesson keeps applying until you confirm the new one.
- Admin page → **Settings** → **AI controls** → turn off *AI assistants may use Lessonlock*: the Rovo agent and MCP
  clients are refused, and **AI usage** counts the denials.
- **What an AI client is told at `SEALED`**, with an MCP client connected as under [From ChatGPT, Claude or another
  MCP client](#from-chatgpt-claude-or-another-mcp-client-optional): **Settings** → **Privacy level per project** → the
  sample's project → `SEALED`, then ask the client for the sample change's status. `get-lessonlock-status` answers
  *Lessonlock does not share anything about PAY-5 with this AI assistant: …* (your change's key) and names the level,
  the Rovo agent would get the reason code and counts only, and the audit log has the request as *denied*. No second
  person is needed for this one. Set the level back afterwards (`FILTERED` unless you changed it).
- **With a second person (about five minutes).** Optional; it shows who may do what (the map:
  [Who may do what, and what AI may be told](#who-may-do-what-and-what-ai-may-be-told)). Start with the sample change
  out of Done (status menu → *In Progress*).
  1. **Make yourself a project administrator.** Steps 7 and 8 need *Administer projects* on the project (so does **Retire** on a
     confirmed lesson), and a site administrator does not always have it (on one of our sites the project's *Administrators* role was empty). In the
     sidebar, the **⋯** beside the space's name (*More actions for Payments*, for the space of step 3) → **Space
     settings** (*Project settings* on older sites) → **People** (an empty role list reads *Where's everybody? There
     is no one in this space.*) → **Add people** → in *Add people to Payments*: *Names or emails* → yourself, *Role* →
     **Administrators** → **Add 1 person** → *New people added*. The permission can take about 20 seconds to show.
  2. **Invite them.** Atlassian Administration → your organization → **Invite users**: their address, *Administrator
     access: None*, Jira *User*. They need no other right.
  3. **Sign them in apart from you:** a second browser profile or a private window, so the browser does not sign them
     in as you.
  4. **Switch off step 5 of the walkthrough:** **Settings** → *Allow one person to confirm their own proposals and
     approve their own work items (single-user sites)* off (*Self-confirmation and self-approval are no longer
     allowed.*).
  5. **The proposer does not confirm.** On the sample incident, you **Write a lesson** and **Propose** it (*Lesson
     proposed. Review and confirm it below.*, with the card below it): your **Confirm** is
     disabled, *You proposed this lesson, so another person confirms it. You can still edit or reject it.* The second
     person confirms it, and the sample change's approval expires as in step 9 of the walkthrough.
  6. **The assignee does not approve.** On the sample change, attest the new check and assign the change to yourself:
     your **Approve again** (the expired approval is still there) is disabled, with *You are the assignee, so another
     person approves this work item.*, and so are **Revoke approval** and **Send back…**. The second person presses
     **Approve again**. Then unassign it again.
  7. **Who may approve:** **Settings** → *Who may approve and send back* → *People with Administer projects on the
     work item*. The second person now finds **Approve**, **Revoke approval** and **Send back…** disabled, with *On
     this site only people with the Jira permission Administer projects on the work item may approve it, send it back
     or revoke its approval (a Lessonlock admin setting).* You see no such note, because step 1 gave you the
     permission: your **Revoke approval** stays enabled, while **Approve** and **Send back…** are disabled only
     because the work item is already approved. Without that role you would get the note too.
  8. **Override a block:** **Settings** → *Allow project admins to override a block* on. On the sample change press
     **Revoke approval** (the gate now blocks it), then **Override this block…** with a reason; **Override once**
     stays disabled until the reason has ten characters. The panel says *Passes once: a project admin overrode the
     block*, with `OVERRIDDEN` (and so does the right-hand column, once expanded or reloaded); the next
     move
     to Done passes and uses the override up (reload the work item to see it gone), and the audit log has *Block
     overridden* with your reason, then *Override used*. You cannot override a work item assigned to you while the
     switch of step 5 of the walkthrough is off.
  9. **Put things back:** *Who may approve and send back* → *Anyone who may edit the work item (default)*, overrides
     off, yourself out of the *Administrators* role if you were not in it (**Space settings** → **People** →
     **Remove**; Jira warns that you *won't be able to work on this space anymore*, but with Jira's default permission
     scheme you keep browsing and editing it as before), the switch of walkthrough step 5 on again if you go on
     testing alone, and **Approve** the sample change again.
- Admin page → **Lesson map**: what the lessons add up to by component (confirmed, retired, waiting; the incidents
  behind them; approvals current, expired or ended; overrides), lessons not exercised for 180 days by a definition
  printed next to the list, and lessons confirmed by one incident only. Every number says since when it counts on your
  site, an empty table is shown as empty, and the page says what is not counted: how often the gate refused a
  transition, which Lessonlock logs but does not count.

No Lessonlock panel on a work item? Usually it has not been put there yet: the apps icon under the title — the
unlabelled one whose tooltip reads *View app actions* — →
**Lessonlock** adds it to that one work item, and the panel's ⋯ menu → **Show for all work items** gives it to the
whole project at once (Jira administrators only; **Hide from all work items** takes it back, and is also how you
tell that the first click worked). The panel renders at the bottom of the work item, under its fields. Switching it on in one
project does not switch it on in another. If the panel is not offered there at all, an organization admin can block
apps in chosen projects with a data security policy (Atlassian Administration → **Security** → **Data protection** →
**Data security policy** → *Marketplace and custom app access*). In the projects it covers,
Lessonlock cannot read or change work items, its panel and the apps icon are gone, and Jira says *Some apps are
blocked by your admin in this space through a data security policy.* A transition that carries the *Lessonlock gate*
is refused there by Jira itself, before the gate is asked: *The transition failed because the app that provided
validator "Lessonlock gate" is not allowed to access this project.* So nothing passes unchecked there, and nothing
passes that transition at all until the policy lets apps into the project (seen on a production installation,
2026-12-09). No such rule exists on a new site; use a project the policy does not cover.

A transition refused with *Lessonlock cannot see … as an app*? The gate reads the work item as the app, because a
transition carries no user, and when Jira refuses that read the gate blocks the transition with
`CHECKS_UNVERIFIABLE` rather than letting a change through unchecked. Its message asks you to check that the
project's permission scheme gives the project role `atlassian-addons-project-access` *Browse projects* and that the
work item's security level includes that role, and says that a **data security policy** is not the cause: where one
blocks apps you do not get this far, because Jira refuses the transition in its own words and hides the panel, as
described above, and only an organization admin can change that. The Lessonlock
panel warns on a work item it cannot see as an app before anyone tries the transition, in the same words,
and a person who may edit it can send the request for access to the project
administrators, the Jira administrators or both from there: it is posted as that person's comment, naming what to
change. Default schemes on a new site need nothing, and the
two Jira-side causes are the ones we could not reproduce: in our own testing the app still read the work item both
with a permission scheme that gave its project role no *Browse projects* and with an issue security level that left
that role out.

[install]: https://developer.atlassian.com/console/install/ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6?signature=AYABeE6CJPwVFcysVUeQJit78qgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYHEt8yEwPiRE3n6fWU%2BwGwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDLO54PmSIvbIJDR4bQIBEIA7A6lnklJ37U1EQ35VEvEGlBNdTUUJa6clha92oo0ThZwbIvGdzjki7HbT%2BK5at7dMRrchqienkxxD1DcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEkc2qrf0KUd9ORteu7A8UOAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMsVpXgNF5TwxGeXCYAgEQgDt0ZYw00eilpspjsZh3P%2BqEdAu9g0oVlFtc3Rs%2Fakc%2F1i7g3Hy3UL9j2LfpflJKKbSxjBhR6WAY6xLbdwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAXwxj1MHR1L3k8oWij4l%2BS0AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwwd7Hr%2BKjBufP6wQUCARCAO%2FQIZlq3ZlOLR7r6BJ6MH3ysxPN7A1D%2FPCLELcwWT1HNNrolFwvyHtPkUUVOMFO9USIQurY1mfKt6mo3AgAAAAAMAAAQAAAAAAAAAAAAAAAAALhjoZmU0yii%2BcROPg7tpxL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLOcy6P6jU5UhoNBQEEsE2h3rt%2BsqsB%2BXaEAGVNwde4smZalRU3m4F0GeQhgeRIt3C9d231YS1Bwgp5Laq3h80L6O4%3D&product=jira
[install-bitbucket]: https://developer.atlassian.com/console/install/847fcc4d-4fce-4ad5-89c2-9905daa8b004?signature=AYABeEVjdosv%2FTkMWavMsD6G%2BscAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBVA10t8NVJBITUshS%2F44IVQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDDdJ93kVH7Yw2aawqwIBEIA7dKsvtvS6Mr6HlfIVDUVqIrssPXvUMMO%2Bw4Jm4UyLth6gJdk1pjzcVUyDd6V63k8LlfJSfy%2FjBD43nHAAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgF4YzZetwdSOi%2BzDD%2B2a%2F5UAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMUx4qy%2FeNRgu0e%2F5hAgEQgDuC1eVXT5BtIAXhMMgVNaKRy7ARuNrD%2BbggViKeqxaHB6BIC8fubfo39vzMSv4nRJvQQnqTYfaqwfzD3wAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAd2OwO1ENGIrbxfTh%2BvIf0gAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzuauAeeij2SqUNWhYCARCAO9%2FauAhwRuUxQx3qVu6OZGIN0hQMpkUEFfoh0xHubwz9zayNUL9sX9pN0x9mJS9GtnNPmHIIPsKzZY4oAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJy6Ky3%2B4KQjLh2MaEOWo%2Bv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJG6k3f8ec%2FFNnaHVn%2FqagsBX8Hs5H1JolYItHGm1acTa7QUg%2FP5nt4tbbWS1ojgIsVM8VkYCKRmImF5rePqveCUSM%3D&product=bitbucket

## With Rovo (optional)

If your site has Rovo: **Ask Rovo** opens the general *Rovo* agent, so choose the app's own: press the agent's name
at the top of the chat and, under *Switch to another agent*, type *Lessonlock* and pick it. A chat opened again may
come back on either agent — on the general one on a demo site on 2026-12-15, on the Lessonlock agent with the earlier
conversation on 2026-12-21 — so look at the name at the top before you ask. Then ask *"Why is PAY-5 blocked, and what is left to do?"* (use your change's key). On a work item with lessons the panel also shows
**Analyze in Rovo**. The agent calls the same evaluation the gate enforces, so it explains instead of guessing. How
much it is told depends on the project's privacy level (below). Ask the **Lessonlock** agent, not the general Rovo
chat: the general chat cannot call Lessonlock's evaluation, so it does not see the state of the gate and describes the
app from a generic picture of Forge apps; the agent answers from the data.

The agent can also draft lessons from an incident. Open the sample incident from step 6 and ask the Lessonlock agent
*"Draft lessons from this incident"* (one of its conversation starters; in a chat outside the work item, give its
key). The agent reads the postmortem and the incident's comments through the app (secrets removed, no author names),
writes one-sentence lessons — its prompt asks for at most five, and the app stores up to ten per call — shows them
and asks whether to save them. On your yes it calls
`draft-lessons`, a *create* action, so Rovo asks you to confirm it before it runs (a card *Please review* with
**Confirm selected**, seen on a demo site on 2026-12-15). The lessons then appear in the incident's Lessonlock panel as **Proposed · not verified**, with the incident
as their source *(drafted by the Lessonlock agent in Rovo, Atlassian-hosted model)*, and they are edited, confirmed
or rejected like any rule-based proposal — by somebody else, since asking the agent makes you the proposer and a
proposer does not confirm their own lesson unless an admin allowed it (step 5). Drafting is where the agent's power ends: it can propose, never attest, approve or confirm, and nothing it
drafts is a check until you confirm it. The same lesson drafted twice on the same incident is stored once.

Each drafted lesson is checked against the incident's own text. One found in the description or the comments (word
for word, or most of its words in one sentence) shows **Found in the postmortem: "…"** with that sentence; one the AI
wrote itself shows **Not in the postmortem**, so you know which ones to check against the incident before confirming.
A quote counts only if the whole sentence it sits in agrees with the lesson — not merely if the lesson's words occur
there. The sentence has to keep the lesson's negations, its numbers, versions and identifiers, and its words of
direction: *never* against *always*, *30 seconds* against *5 seconds*, *after the deploy* against *before the
deploy*, are each another lesson, and *"Run migrations without lock_timeout"* is not found inside *"Never run
migrations without lock_timeout."* Beyond those, Lessonlock compares words and not meaning, so a paraphrase that
reverses the sense some other way can still pass, and a sentence that agrees but adds a negation of its own (*before
the deploy, not after*) is marked *Not in the postmortem*. When Lessonlock could not read the incident's text, the lesson
shows **Not checked against the postmortem** instead: a check that did not run is never reported as "not found". A
mark is given once, when the draft is stored, and is not recomputed later — a lesson stored before this sentence rule
(2026-11-17) carries the mark it was given then.

- **For Jira administrators:** ask the Lessonlock agent *"What is still missing in my Lessonlock setup?"*. It calls
  `get-lessonlock-setup-status`, a read-only view of what the admin page shows: the *Get started* checklist, *Where
  the gate has been seen* per project (with the page's own words for what Lessonlock cannot know), the settings, the
  privacy levels, how many gateways are registered and whether the Bitbucket companion is paired, and counts of
  lessons and approvals; no account IDs, no work item or lesson text. It lists every project with its name and level
  whatever the AI access table says for that project, and a *Bypassed* note there names the last work item key. It
  answers Jira administrators only (anyone else
  gets `NOT_ADMIN` and nothing more), it counts against the AI controls like every AI request, and every change is
  still made on the admin page.

## From ChatGPT, Claude or another MCP client (optional)

**Lessonlock calls no external AI provider; bring your own model.** There is no endpoint to configure and no token to
paste, because the app asks no model outside Atlassian anything — it proposes lessons with rules, and AI reaches it as
a client you already have. The one exception is optional and off by default: an administrator may let Lessonlock draft
with Claude hosted by Atlassian (see *Optional: draft with Atlassian-hosted Claude* below). Three ways in, all
optional and all with a person confirming whatever is drafted:

- an **MCP client** — Codex, Claude, ChatGPT or any other that speaks MCP — at Atlassian's Forge MCP endpoint for
  this app, signing in with your own Atlassian account;
- **a model on your own machine**, through the signed gateway in this repository, which is also how a request is
  answered as local rather than as any other external client;
- **the Lessonlock agent** on a site that has Rovo, which runs on Atlassian's own model.

Four tools are available to MCP clients: `get-lessonlock-status`, the same evaluation the gate enforces, and, for
projects where the AI access settings give your kind of client the incident text (by default those at **OPEN**; see
*Privacy levels*),
`read-incident-postmortem` and `propose-lessons`: the incident's postmortem and comments as text (the tool reads any
work item you can see in such a project and says whether it counts as an incident), and the
lessons your assistant drafts from them, stored as proposals for a person to confirm; and, for Jira administrators,
`get-lessonlock-setup-status` (below).

- First, the project's privacy level: the two drafting tools answer only for **OPEN** projects, and a project starts at
  the default level, `FILTERED` unless the admin changed it. Admin page → **Settings** → **Privacy level per project**
  → the sample's project → `OPEN`. (Or, without changing the level, give the kind of client you use *Code + names +
  text* for that project in its **AI access** column; see *Privacy levels*.)
- Site admin: **Atlassian Administration** → your site's **Connected apps** (README step 2) → *Lessonlock for Jira* →
  **View app details** → the **Details** tab → at its bottom, the section **Tools**: *Expose tools to MCP-compatible
  apps* → **Enable tools** → **Enable**. The tools are off on a new installation, and until they are on, Atlassian's
  sign-in for the MCP endpoint does not list the site. (Seen on 2026-12-09 on a fresh installation; in November the
  same switch sat on a tab of its own.)
- In the client: add `https://mcp.atlassian.com/forge/ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6` as a remote MCP server and
  sign in with your Atlassian account. The consent screen asks for **Read, Write and Search**: that scope set is fixed
  by Atlassian's MCP server for every Forge app; three of the Lessonlock tools only read, and `propose-lessons` writes
  proposals, never checks. The tools answer only about work items you can see in Jira; `propose-lessons` also needs
  your permission to edit the incident.
- A client that starts only local (stdio) servers reaches the endpoint through `mcp-remote`; give it the protocol
  version as a header:

  ```bash
  npx -y mcp-remote@0.18.1 https://mcp.atlassian.com/forge/ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6 --header MCP-Protocol-Version:2025-03-26
  ```

  Without the header the endpoint refuses `mcp-remote` 0.16.8 and later with HTTP 400, *Protocol or method header
  mismatch* (seen since 2026-12-11): they send the `Mcp-Method` header without `MCP-Protocol-Version`. A client that
  connects to remote servers itself is not affected (Claude Code's `--transport http`, checked on 2026-12-11).
- **Re-checked on 2026-12-21: the sign-in through `mcp-remote` completes.** The pinned command above, with the header,
  opened a consent screen that read *MCP CLI Proxy is requesting access to Lessonlock for Jira*, with *Read, Write, and
  Search* and a site picker; after **Accept**, `tools/list` returned the four tools and `get-lessonlock-status`
  answered, on production 4.5.0 on a demo site. `mcp-remote` still asks for every scope the endpoint's metadata lists
  (about twenty: Jira, Confluence, Compass, Teamwork Graph); that no longer stood in the way. If it stops with *Another
  instance is running the sign-in for this server*, an earlier `mcp-remote` still holds its callback port: stop it, or
  give a free port after the URL (`… ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6 21499 --header …`). On 2026-12-16 the same
  command had not completed on one demo site: the consent screen named the Atlassian account rather than Lessonlock,
  six times in a row, and no token was stored, while a client that asked only for
  `read:me read:account offline_access email read:jira-work write:jira-work` with the resource
  `https://mcp.atlassian.com/forge/<app ID>` signed in; the cause was not established and nothing in the app changed
  between the two days. **What to do if your client's sign-in does not complete:** the gate, the panel, the admin page
  and the Lessonlock agent in Rovo do not use MCP, so the ten steps of *Try it in ten minutes* do not wait for it (only
  the optional MCP items under *More to try* do); a client that connects to remote servers itself and asks only for
  the app's scopes is the route that worked on 2026-12-16.
- **For Jira administrators:** `get-lessonlock-setup-status` takes no input and only reads: the same setup view the
  Lessonlock agent gives (*With Rovo* above), for a Jira administrator only (anyone else gets `NOT_ADMIN`). It is
  allowed only while both the Lessonlock agent and external AI clients are switched on, because Lessonlock cannot tell
  which of the two is asking; changes are made on the admin page.
- Each of the three work item tools also takes three optional inputs that the client fills in: `model`, the model doing the work as the
  client names it (for example `qwen2.5:7b-instruct`); `route`, where that model runs: `vendor-api`, `openrouter`,
  `huggingface`, `org-internal` or `host-local`. The route decides, not the model family: an open model reached through
  OpenRouter or Hugging Face leaves your organisation like any vendor's API. A missing or unknown route counts as
  external, and the panel and the audit log say *route not declared*. And `attestation`, titled *Gateway signature*,
  which a client fills in only through the gateway below. Lessonlock cannot check what a client says about itself, so
  the audit log and the panel show the model and the route as **declared, not verified**, and neither changes what
  the client receives: only a call signed by a local AI gateway the admin registered is answered as a model on the
  user's machine or inside the organisation (see *Through the Lessonlock gateway* below and *Privacy levels*).

### Draft lessons with your own model

The MCP tools run with your account, and the model runs wherever your client runs. So a local model can draft lessons
with no AI provider on Atlassian's side: Lessonlock hands the incident text to Atlassian's MCP server, the server to
your client, your client to the model. Any MCP client that connects to remote servers with OAuth 2.1 works, for
example a terminal client over Ollama (`ollmcp`), LibreChat or Goose. The flow: `read-incident-postmortem` with the
incident key → the model writes one-sentence lessons in the imperative, concrete enough to be checked before a
release, naming the component when it matters and taking from the comments only what the team agreed to do
differently, at most ten of which are stored (ask it for five) → it shows them to the person and, on a yes, calls
`propose-lessons` with them one per line and the root cause as the optional `rationale` → the proposals appear in the
incident's Lessonlock panel as **Proposed · not verified**, source *(drafted through an MCP client ·
qwen2.5:7b-instruct, on
the user's machine — declared, not verified)* or *(… · model not declared)*, and a person
**Edits**, **Confirms** or **Rejects** them. Each proposal is marked **Found in the postmortem** (with the sentence it
came from) or **Not in the postmortem**, as for the Rovo agent: a small local model tends to add lessons of its own.
By default only OPEN projects (the AI access settings may allow more or less; see *Privacy levels*): a FILTERED
project keeps its text for the Rovo agent, which stays on Atlassian, and a SEALED project keeps it for people. Every call about an incident you can see is in the audit log as an external AI client request, with the
decision and the size, never the text.

**Through the Lessonlock gateway.** A route a client declares widens nothing by itself: Lessonlock cannot see where a
model runs, and a small model declares whatever it is told. To have a model answered on the *Models on the user's
machine* or *Models inside your organisation* row of **AI access**, run its client through the gateway in
`tools/lessonlock-gateway/` of this repository: a small MCP proxy (Node 24, no dependencies) that the client starts in
place of `mcp-remote` and that starts `mcp-remote` itself. For the three Lessonlock tools it hides the inputs
`attestation`, `route` and `model` from the model, fills route and model from its own configuration (whatever the
model sends is replaced) and signs each call with its own Ed25519 private key; every other message passes unchanged.
Lessonlock keeps only the public key, so it holds no secret of the gateway. A valid signature proves that the request
passed through a gateway the admin registered, like an API key, not where the hardware stands. A call without a valid
signature is answered as an external client's, never refused.

1. Make the gateway's key pair, on the machine it will run on:

   ```bash
   node tools/lessonlock-gateway/bin/lessonlock-gateway.js keygen --out gateway-key.pem
   ```

   The private key goes into `gateway-key.pem`, readable by you only; it never leaves the machine and is never
   printed. The command prints the public key (43 characters). An existing file is replaced only with `--force`.
2. Admin page → **Settings** → **Local AI gateways** (right after the **AI access** table): a **Name**, **Where it
   runs** (*On the user's machine* or *Inside your organisation*), the **Public key**, **Add gateway**. The list shows
   the gateway's ID.
3. Next to the key file, `gateway.json` with that ID, the key file, the route and the model:

   ```json
   { "gatewayId": "<from the admin page>", "privateKeyFile": "gateway-key.pem", "route": "host-local", "model": "qwen2.5:7b-instruct" }
   ```

   `route` matches **Where it runs**: `host-local` for *On the user's machine*, `org-internal` for *Inside your
   organisation*; `model` is the name the audit log and the panel show. The access follows how the admin registered
   the gateway; the route only labels the request in the audit log. A relative `privateKeyFile` is taken from the
   folder of `gateway.json`. The private key is read from its file only, never from the command line; the gateway
   warns if others can read it (`chmod 600 gateway-key.pem`).
4. Point the client at the gateway, with the upstream command after `--`. For `ollmcp`, `servers.json`:

   ```json
   { "mcpServers": { "lessonlock": { "command": "node",
       "args": ["<repository>/tools/lessonlock-gateway/bin/lessonlock-gateway.js", "--config", "<path>/gateway.json",
                "--", "npx", "-y", "mcp-remote@0.18.1", "https://mcp.atlassian.com/forge/ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6",
                "--header", "MCP-Protocol-Version:2025-03-26"] } } }
   ```

   ```bash
   uvx ollmcp --servers-json servers.json --model qwen2.5:7b-instruct-q4_K_M
   ```

   The path may also come from the `LESSONLOCK_GATEWAY_CONFIG` environment variable. If the client hides what the
   gateway prints, sign in once by running the upstream command alone, with the same arguments (`npx -y
   mcp-remote@0.18.1 … --header MCP-Protocol-Version:2025-03-26`): it prints the consent URL and keeps the tokens for
   the gateway's later runs. `mcp-remote` keeps tokens per server URL and headers, so a sign-in made without the header
   is not reused with it. The gateway warns when `mcp-remote` is started without the header (see above). If that sign-in does not complete, see the note of 2026-12-21 above.

Registering a gateway proves who signed; it grants nothing by itself. Out of the box the rows *Models on the user's
machine* and *Models inside your organisation* are set to follow external clients, so a signed request is answered
exactly as an unsigned one until an administrator presses **Set its own levels** for that row and chooses what it
may have (*Privacy levels* below).

Each signature covers the gateway, the time, a one-time random value, the tool, the work item key, the route and the
model, so it cannot be moved to another call or replayed; Lessonlock accepts it within five minutes of its own clock.
The audit log says which: *signed by gateway "\<name\>" (on the user's machine)*, *attestation missing: decided as an
external client*, or *attestation invalid (…): decided as an external client* with the reason (unknown gateway,
gateway revoked, older than 5 minutes, signature does not match, used before, …). The list of gateways shows when each
last signed a request. Anyone holding the private key file can sign: keep it like a password, and **Revoke** the
gateway if it leaks; its signatures stop counting at once. A new key pair (`keygen --force`) needs a new gateway on the
admin page, and the old one revoked.

## Optional: draft with Atlassian-hosted Claude

Off by default. With it on, the panel of an incident in an **OPEN** or **FILTERED** project gets a second button next
to **Propose lessons from description**: **Draft with Forge LLM**. Lessonlock then asks Claude Haiku 4.5, hosted by
Atlassian and reached through the Forge LLM API, to draft lessons from the incident, and stores them as proposals for a
person to confirm, exactly like a draft of the Rovo agent.

- **Switch it on:** admin page → **Settings** → **Draft lessons with Atlassian-hosted Claude (Forge LLM)** → the
  toggle. **Forge LLM calls per day for this site** limits the calls (20 by default, `0` for no limit); each call also
  counts against **AI requests per day** in *AI controls*, and the main switch **AI assistants may use Lessonlock**
  off stops it too.
- **What it costs, and whom:** each call is billed to the developer of this app, per token (Atlassian lists $1 per
  1M input and $5 per 1M output tokens for Haiku 4.5, with no free quota), not to your organisation and not in Rovo
  credits. A call reads a few thousand tokens and answers in at most 1024. The app uses Haiku 4.5, and falls back to
  Claude Sonnet 4.6 only if the platform says Haiku is not available (it makes that one call instead, never a rate
  limit's or a timeout's retry); Sonnet costs three times as much per token (Atlassian lists $3 per 1M input and $15
  per 1M output tokens for its Sonnet tier). The **AI usage** tab shows the month's calls with the tokens the model
  reported and an estimated cost (*Forge LLM calls: N, tokens in/out, estimated cost*), each call priced by the model
  it used; a price for `claude-haiku-4-5-20251001` or `claude-sonnet-4-6` in the **AI cost estimate** table replaces
  that model's list price there.
- **What reaches the model:** the incident's summary, its description and its comments as the person who pressed the
  button can see them, cut to the same lengths as for the Rovo agent, with every secret replaced by *[secret
  removed]*, and its component names. Nothing else: no lessons of other incidents, no account IDs, no names from Jira
  profiles. **SEALED** projects never send it, and the button says why; a project's AI access adjustments do not
  widen this, nor narrow it: drafting with Forge LLM follows the privacy level and the AI switches, not the AI access
  table. The level is read when the button is pressed and again when the queued job runs, for the project the
  incident is in then and the one it was in at the press, and the stricter decides: if it is SEALED, or the app cannot
  read the incident, no call is made and the audit log has a *Forge LLM call refused* entry. The places the press took
  in the daily limits are not given back.
- **What comes back:** the press answers at once, and the job runs on a queue: the proposals appear in the panel
  within a minute (reload the work item). They go through the same scan as everything else (a lesson with a secret is
  not stored, personal data is flagged), each is marked **Found in the postmortem** or **Not in the postmortem**, and
  they have no proposer, so anyone who may edit the incident edits or rejects them, and anyone but the person who
  edited one last confirms it. An answer that is not in the expected form, or a failed call, stores nothing;
  **Propose lessons from description** (rules only) always works.
- **Audit:** every call is a *Forge LLM call* entry with the model it used (and, after a fallback, that Haiku was not
  available), the tokens in and out, the time it took and the outcome, never the text; every refusal is a *Forge LLM call refused* entry with the reason (switched off, SEALED,
  daily limit). Both are in the CSV export, without account IDs.
- **Runs on Atlassian:** the model runs on Atlassian's platform, so the app still makes no call outside Atlassian and
  keeps its *Runs on Atlassian* eligibility. Adding the feature made a major version of the app (4.0.0, 2026-12-03).
  The sites that already had the app were moved to it by the developer's bulk upgrade, and Atlassian did not ask their
  administrators to approve it again: the version adds no scope and no outside call. A site that installs the app now
  gets the feature with the first install, switched off. Atlassian's documentation says administrators are told during
  installation that the app uses Forge LLMs; on a fresh install on 2026-12-09 neither the installation page nor its
  dialog said so. It is said after installing: Atlassian Administration → **Connected apps** → *Lessonlock for Jira* →
  **View app details** → **AI Models** reads *Access to Atlassian-hosted AI models: Enabled* (Anthropic Claude), with
  *Disable access to AI models*, which, the page says, prevents the app from using AI-powered features (not tried).

## From a Confluence postmortem (optional)

If your team writes postmortems in Confluence, a sentence on the page can become a lesson without copying it by hand.
Select the text on the page, open **⋯** in the toolbar that appears over the selection and choose **Propose as Lessonlock
lesson**. Select ordinary text of the page: inside a coloured panel (the panel macro) Confluence shows no selection menu. Type the incident's key in Jira → **Find**, adjust the lesson's wording and its components → **Propose
lesson**. The selection is stored verbatim as the lesson's quote, with the page as its source, and the lesson waits as
**Proposed** in the Lessonlock panel on the incident, where another person confirms it as for any lesson. Lessonlock
reads nothing of the page but the selection, needs no extra permission, and no AI is involved.

- **Setup:** Confluence is an optional part of the same app. A site admin connects it once: Atlassian Administration →
  your site → **Connected apps** → *Lessonlock for Jira* → **View app details** → **Connections** → the row *Confluence* →
  **Connect**. Until then the menu entry does not
  appear, and nothing else changes.
- **Who may propose:** a person who can edit the incident in Jira; anyone else is told so, and nothing is stored.
- **Who sees it:** the quote goes to everyone who can see the incident in Jira and its Lessonlock panel, whatever
  the page's own restrictions. And the lesson's wording starts as the text you selected, so once the lesson is
  confirmed it is read by everyone who can see a work item with one of its components — reword it if the page is
  restricted. Until it is confirmed, its title is hidden from people who cannot see the incident. The dialog says
  all of this next to the button.
- **With MCP clients on the same site:** while Confluence is connected, Atlassian's MCP endpoint may refuse Lessonlock's
  tools (*"… is not allowed to expose its tools over the external MCP endpoint on this site"*), an issue Atlassian
  acknowledged on 2026-11-05 (not re-checked since). Enable the tools before connecting Confluence, or, after connecting, switch
  *Expose tools to MCP-compatible apps* off and on again.
- **For judges:** Confluence is optional. Nothing in *Try it in ten minutes* needs it, and the app works the same on a
  site without Confluence.

## With Bitbucket (optional)

**Lessonlock for Bitbucket** is a companion Forge app for Bitbucket Cloud with its own [installation link][install-bitbucket].
It brings the same gate to pull requests and learns from Jira only the **reason code** of a work item, never lesson,
check or component names, at every privacy level, and shows that code to everyone who can see the pull request, whether
or not they may see the work item in Jira; every request Jira answers with a code is in the Jira audit log, except one
whose evaluation failed outright — that one is answered `CHECKS_UNVERIFIABLE` and leaves no entry. A request Jira
refuses (an unknown or removed key, a bad signature, a stale time, a nonce used before) is answered 401 or 400 and
appears only in the app's function log, not on the admin page.

1. **Install it.** Open the companion's [installation link][install-bitbucket], choose your Bitbucket workspace and
   install it. The installation page lists the app's scopes and one domain outside Atlassian it shares data with: the
   Jira app's web trigger (`*.webtrigger.atlassian.app`), the only address the companion calls.
2. **Pair it.** Lessonlock admin page in Jira → **Bitbucket** tab: copy the address. In Bitbucket: **Workspace
   settings** → **Forge apps** → **Lessonlock** → paste the address → **Save address** → **Create key pair** → copy the
   public key. Back in Jira, on the same tab: paste the public key, name it after the workspace → **Add companion key**,
   and check that both pages show the same fingerprint. Then **Test connection** in Bitbucket; the Jira tab shows the
   workspace's last request. The companion signs every request with its private key, which never leaves Bitbucket;
   Jira keeps only the public key, so the two sites share no secret. **Revoke** on the Jira tab cuts a companion off at
   once.
3. **Try it first (optional).** On the companion's settings page, **Dry run**: pick a repository and see what the
   check would say about its ten most recently updated open pull requests. Nothing is written in Bitbucket; in Jira, each work item it asks about is
   a companion request in the audit log.
4. **Add the merge check.** **Workspace settings** → **Workflow** → **Custom merge checks** → **Enable**; then in the
   repository → **Repository settings** → **Custom merge checks** → **Add check** → *Lessonlock clearance* → branch
   **Main branch** → **Save** (on Free and Standard the workspace-level *Add check* is disabled; the repository-level
   one works). The check runs on every push to a pull request and at merge time, and the pull request's checks panel
   has a **Rerun** button. It passes only when every Jira work item the pull request names (`PAY-48` in the source
   branch, title, description or a commit message) is `CLEARED` or has no lessons; otherwise its message names each
   blocked item and says why in words — *PAY-5: checks are open* — while the reason codes themselves are on the
   **Lessonlock** card and in the dry run. It fails closed when it cannot see the whole pull request: more than 50
   commits, or commits it could not read, give *Not cleared* with the reason, and beyond 20 work items it checks the
   first 20, says so, and does not clear the pull request even when those 20 are cleared, because an unchecked work
   item could hide there. A pull request that names no work item passes, unless the companion's
   settings page says *When a pull request names no Jira work item* → *Fail: every pull request must name a Jira work
   item*. A word that only looks like a key — `SHA-256` in a title, `CVE-2024-1234` in the description, a branch
   `release-1` — is asked about like any key, and when your Jira has no project of that key the Jira app answers
   `UNKNOWN_PROJECT`: the check names the word as *not a work item* and nothing is blocked by it, while a mistyped key
   of a project that does exist (`PAY-99999`) still blocks as *not found*, and so does a key of a project that a
   data security policy hides from apps. On Bitbucket Premium you can tick
   *Required*; on Free and Standard custom checks only warn.
5. **Open a pull request.** In a repository of the workspace (none yet? **Create** → **Repository**, with a README),
   commit a change to a new branch and open a pull request whose title or source branch carries the key of the sample
   change from step 6 of *Try it in ten minutes*, for example `PAY-5 Backfill payments`. The check and the card now
   report that work item's code: the check fails while the work item is blocked in Jira and passes once it is
   `CLEARED`.
6. **A real gate on any plan.** **Repository settings** → **Branch restrictions** → the protected branch → *Merge
   access via pull requests* → only **Lessonlock for Bitbucket**. The Merge button disappears for everyone; people
   merge through **Merge with Lessonlock** in the pull request's ⋯ menu, and the app merges only when the check
   passes: every work item the pull request names is cleared or has no lessons, or — with the default setting — it
   names none at all. Keep an admin in the list if you want a bypass.
7. **See it.** The **Lessonlock** card on the pull request lists the work items with their codes and points to the
   Lessonlock panel in Jira for the details. This walkthrough was followed end to end on a fresh Free workspace with
   the production apps on 2026-11-07 (`docs/spikes/06-companion-channel.md`), but under the shared-code pairing that
   step 2 has since replaced. On the current protocol, pairing by public key, the check and the card on a blocked
   work item and *Merge with Lessonlock* once it was cleared were seen with the production apps on a Free workspace
   on 2026-12-16 (the table *What was checked live* in [the design record](docs/design/core-loop.md#what-was-checked-live)); the dry run was exercised
   on a development workspace on 2026-11-08
   ([docs/design/bitbucket-companion.md](docs/design/bitbucket-companion.md)).

How the two apps talk, and why only a code crosses: [docs/design/bitbucket-companion.md](docs/design/bitbucket-companion.md).

## With Jira Automation (optional)

No code, and nothing to install: [docs/automation/](docs/automation/README.md) has four Jira Automation rules to
import.

- **An approval expired** (step 9 of *Try it in ten minutes*): adds `lessonlock-expired` and mentions the assignee.
- **A reviewer sent a work item back**: adds `lessonlock-sent-back`.
- **A project admin overrode a block**: adds `lessonlock-overridden` and, if you give it an address, sends a web
  request to a chat channel. Its payload names the work item, its project and a link — not the written reason, which
  can hold personal data and stays in Jira unless you add it yourself.
- **An incident labelled as one reaches a status in the *Done* category** (the category, not a status called Done;
  the rule goes by the label, not the work item type): asks for a postmortem in the three questions quoted under
  *No postmortem process? One sentence is enough* above — the same words the panel uses. The answers belong in the
  incident's **description**, which is what *Propose lessons from description* reads, under one of the headings it
  looks for; an answer left as a comment is read only by an AI client drafting lessons. Asked once per work item.

Automation cannot see a Lessonlock decision: a refused transition, a confirmed lesson and an expiring approval are
not Jira events. The first three rules therefore match the opening words of a comment, and only the expiry comment is
posted by the app, so only its rule can also check the author. The postmortem rule needs none of that: a work item
reaching Done is Jira's own event. The page explains what that costs. No rule moves a work item:
where the gate is in the workflow it already blocks the release transition and checks it live, whether a rule is on
or not — and where it is not there yet (*Install now, gate later*, below), Lessonlock writes the same comments, so
these rules work from the first day. Importing takes a Jira
global administrator (**Jira settings** → **System** → **Automation** → **Global automation** → **⋯** → **Import
flows**); imported rules start disabled. All four were imported on a development site, the expiry rule on
2026-11-09 and the rest on 2026-11-17. Three came through intact; the fourth was accepted with the body of its web
request silently dropped, which is how we learned that the documented field names for that action are not the ones
the importer reads. The page records both the failure and the fix.

## Install now, gate later

Adding *Lessonlock gate* to a workflow is a step a Jira administrator takes by hand (step 4 above); Jira gives an app
no way to do it. That is usually described as a limitation, and it is also a way to start: **until the gate is in a
workflow, nothing Lessonlock does can stop a transition.** A team can install the app, work with it for a few weeks,
and add the validator when it is ready to be held to the lessons it has confirmed.

What works before the gate is added:

- lessons are proposed from postmortems, confirmed by people, and become checks;
- the panel on every work item lists the checks its components bring, which of them are done, and who attested what;
- approvals and *Send back…* work as they do later, with the knowledge version and the stamp;
- confirming a new lesson still expires the approvals it touches, still comments on those work items, and the panel
  still shows the approval as **Expired** with what is new since it — the comment comes from the app, not from the
  gate;
- the audit log, the exports, the Rovo agent and the MCP tools are unaffected;
- the Bitbucket companion, if you install it, asks Jira for the same reason codes, so a pull request can be held
  back even while a Jira transition is not.

What you do not get:

- **nothing is blocked.** A work item with open checks and no approval moves to Done like any other, and no
  Lessonlock message appears in the transition dialog;
- the panel says so on a work item lessons apply to: *Jira will not block its transitions and the checks here are
  advice only*;
- *Where the gate has been seen* on the admin page reports the project as not covered, and which of the two it says
  depends on what has happened there: **Not observed yet** while nothing has, and **Gate not seen** — a warning —
  from the moment someone approves or attests, since Lessonlock is being used there and the gate has still never
  run. Both are truthful for an advisory project, and that warning is the honest one: the checks are being answered
  and nothing is enforcing them. Nothing is ever shown as covered without a recorded run of the gate.

The way back is the same step in reverse: remove *Lessonlock gate* from the transition's **Validate details** rules,
and the app returns to advising. **Remove the rule, not the app** — if the app is uninstalled while the rule is still
in a workflow, Jira keeps the rule as an *Unavailable rule* and every transition through it fails until an
administrator deletes it (we saw this on a throwaway site on 2026-11-07; reinstalling the app by the same link
revives the rule by itself).

There is no switch and no mode to turn on: this is simply what Lessonlock does before a workflow carries its gate.

## Fitting Lessonlock into an existing Jira

The walkthrough above uses a fresh project. A Jira that is already set up for a team behaves the same, with these
things to know (the reasoning and the sources are in
[docs/design/fit-into-existing-setups.md](docs/design/fit-into-existing-setups.md); running the app day to day, tab by
tab of the admin page, is in [docs/guides/operate-admin.md](docs/guides/operate-admin.md)):

- **The gate lives in the workflow, not in the project.** Add *Lessonlock gate* to the transition that ships a change
  in **every** workflow whose work items should be checked: a work item type mapped to another workflow is not gated,
  and a workflow shared by several projects gates all of them. In the default Kanban workflow that transition is
  **Done**; in your own workflow pick the last transition before the change is live (*Ready for release*, *Deploy*,
  …). After a change of workflow scheme, check that the gate is still there.
- **Other validators on the same transition** (Jira's own, ScriptRunner, other apps) are evaluated together, and the
  transition dialog lists every one that fails; Lessonlock's messages are the ones that start with `Lessonlock:` and
  a reason code. Conditions run before validators, post functions after them, so a post function that sets the
  resolution or assigns runs only once the gate has passed.
- **The app must be able to see the work item.** The gate reads it as the app, because a transition carries no user.
  If Jira refuses that read, the work item is blocked with `CHECKS_UNVERIFIABLE` instead of passing unchecked, the
  message says so, and the panel lets a person send the request for access to the project or Jira administrators (see
  *Try it in ten minutes*, after the data security policy note). Jira puts the project role
  `atlassian-addons-project-access` into your permission scheme when the app is installed, and we would leave it
  there — the expiry comment needs *Add comments* — but we could not make Jira hide a work item from the app by
  taking that role out of *Browse projects*, or by an issue security level that leaves it out: in both cases the app
  still read the work item. A data security policy that blocks apps in a project is a different case: there Jira
  refuses the gated transition itself, in its own words, before the gate is asked (*Try it in ten minutes*, the note
  on the panel).
- **Component names are compared across the whole site.** A lesson for `backend` learned in one project applies to
  every work item with a `backend` component in any project, and the knowledge version of `backend` is one counter for
  the site. Name components so that the same name means the same thing, or keep lessons to names that are specific.
  Renaming a component detaches it from its lessons.
- **Jira Service Management.** Lessonlock works in company-managed service projects: the panel is in the agent view,
  and the gate goes on an agent transition of the workflow (*Mark as done*, the implementation step of a change),
  never on a transition a customer makes from the portal: a Forge validator cannot run for a portal customer, so the
  gate would block them. A
  service project comes with components and with JSM's default security scheme; JSM puts the app user into the
  project role *Service Desk Team*. Lessonlock's **Approve** is a review of the checks, not a JSM approval: use both
  or either. Lessonlock's comments in a service project are internal, so customers do not see them on the portal.
- **Sub-tasks and parents** are judged on their own components; nothing is inherited. If a story's sub-tasks should
  not need approvals of their own, turn the gate off for sub-tasks (*Settings* → *Sub-tasks*).
- **Who may approve** is an admin setting (*Settings* → *Who may approve and send back*): anyone who may edit the work
  item, or only people with one Jira permission on it, so your permission scheme decides who the reviewers are. The
  same people may send a work item back and revoke an approval. The lesson a send-back proposes needs *Edit issues*
  as well; without it the work item is sent back with no lesson.
- **Where lessons apply** is an admin setting too (*Settings* → *Where lessons apply*): across the site (the default),
  or only in the project of the incident a lesson came from, for teams that share component names but not their
  lessons. A lesson applies in another project once a person links an incident of that project to it.
- **Is the gate really in every workflow?** Jira does not let an app read that, so Lessonlock watches its own work:
  the admin page's *Where the gate has been seen* lists, per project, the transitions the gate ran on (*Gate seen*),
  the projects where people approve or attest but the gate never ran (*Gate not seen*, a warning), and the projects
  with nothing observed, which are never shown as covered. With *Detect transitions that bypass the gate* switched on
  (*Settings*, off by default), a status change of a work item that lessons apply to into a done-category status (the
  transition that closes it), with no run of the gate on that transition, is recorded as *Bypassed*: the workflow lacks
  the gate there; other status changes are only counted. The detector costs one function invocation
  per status change on the site, so while it is off it only counts them, and the admin page shows the count for today
  and the month before you switch it on.
- **Automation and notifications.** The expiry comment is an ordinary comment by *Lessonlock for Jira*, so your
  *Work item commented* rules and your notification scheme react to it, and one confirmed lesson can expire many
  approvals at once. Rules of your own that transition a gated work item are refused like a person would be.
- **Sandboxes and new sites.** Lessonlock's data stays on the site it was created on: a sandbox copy carries the gate
  in its workflows but not the app, so install Lessonlock there too, or remove the gate from the sandbox's workflows
  (until then the rule shows as unavailable and blocks the transition).
- **Bitbucket.** Your other merge checks and required builds still apply to *Merge with Lessonlock*: the companion
  merges as the app, and Bitbucket applies its rules to that merge as to any other.

## Reason codes

The gate, the panel, the Rovo agent and the MCP tool share one evaluation, so the rule behind the codes is the same
everywhere. What each of them sees can differ, because each reads as whoever asked: the panel shows a person only the
links they may see, while the gate reads as the app and sees them all. First match wins — with two codes that sit
outside the order: `CHECKS_UNVERIFIABLE` is decided **before** any of it, when the data could not be read at all,
and `OVERRIDDEN` is not a step but what a standing override turns one of the five blocks into.

| Code | Meaning | Transition |
|---|---|---|
| `NO_LESSONS` | No confirmed lesson shares a component with the work item. A lesson never applies to the work item it was learned from, so that incident is not blocked by its own lesson; another incident that a person later linked to the same lesson (*Confirmed by 2 incidents*) **is** checked against it, which is what linking means. Unrelated work is never blocked. A sub-task passes this way too when an admin turned the gate off for sub-tasks (*Settings* → *Sub-tasks*; on by default), and its message says so. By default a lesson applies across the site; an admin may keep lessons in the project of the incident they came from (*Settings* → *Where lessons apply*), and then a lesson from another project does not count here unless a person linked an incident of this project to it. | allowed |
| `KNOWLEDGE_CHANGED` | A lesson applies to the work item that the approval does not cover, on a component the approval stamped. Usually that means a lesson was confirmed after the approval, which is what the message says; the same code also appears when a lesson starts applying for another reason — an admin widened *Where lessons apply*, or a person linked this component's lesson to another incident. The approval has expired either way. | blocked |
| `SCOPE_CHANGED` | A component with lessons was added to the work item after the approval. | blocked |
| `CHECKS_OPEN` | An applicable check is not done. | blocked |
| `APPROVAL_MISSING` | Every check passes, but nobody has approved. | blocked |
| `EVIDENCE_CHANGED` | A check was attested again after the approval. | blocked |
| `CLEARED` | Every check passes and the approval is current. | allowed |
| `OVERRIDDEN` | One of the five blocks above, overridden by a project admin with a written reason (off by default: *Settings* → *Overrides by project admins*). The checks and the approval do not change; the next transition that the gate would otherwise block uses the override up — one that passes on its own does not spend it — and it lapses after 24 hours or when a lesson is confirmed for one of the work item's components. In Bitbucket the pull request stays blocked. | allowed once |
| `CHECKS_UNVERIFIABLE` | The data could not be read, or Jira refused the app's own read of the work item (the message then says so). The gate fails closed. | blocked |

Retiring a lesson removes its checks but does not expire approvals: an approval given under the stricter rule is
still sound.

What a team member does about each code, button by button, is in the user's guide,
[`docs/guides/operate-user.md`](docs/guides/operate-user.md).

## What the gate checks, and what it does not

A ticked box proves that someone ticked it. Lessonlock does not pretend otherwise; it records who, when and on what
grounds, and it keeps that record honest over time.

- **An attestation is a person's statement.** Any person who may edit the work item attests, not only its assignee,
  and may withdraw an attestation the same way; the attestation records who did it and when, with the evidence they
  typed (a link or a short note). Lessonlock does not verify the evidence. It shows it in the panel and the audit log, and it puts the
  attestation into the approval's stamp, so an approval can later be read as "these people said these things, at this
  point of the team's knowledge".
- **A field rule is checked by the machine**, live, on every evaluation: the label is present, or a field is not empty
  (in the lesson form, *Required field*: text, paragraph, number, date, date and time, single or multiple choice,
  person, people or versions; 0 counts as filled, and an empty paragraph, text of invisible characters only or a list
  whose every entry is empty as empty). It is a fact about the work item, not a judgement. A field the work
  item does not have — not in its project and type, or not on its screens — is not taken for an empty one: the check
  stays open and the panel and the gate message say that the field is not available there. A field rule can also
  require a link (*Required link*): the work item is linked by a given link type, in a given direction, to a work
  item of a given type, say *has rollback plan* to a *Rollback plan*. A link type whose two directions read the same
  (*relates to*) counts either way, and the work item at the other end may be left as *Any type*. The gate decides
  about the work item as the transition leaves it: a field, a label or a component set or cleared on the transition
  screen counts, and a link added there counts too — a screen can add links, not remove them.
- **An approval is a reviewer's judgement** over the checks as they were. A person can end it directly —
  **Revoke approval** in the panel, which anyone who may approve can press, or a newer approval that supersedes it —
  and three things expire it on their own: a component with
  lessons added to the work item (`SCOPE_CHANGED`), a check attested again after the approval (`EVIDENCE_CHANGED`),
  and the one this app is built around — the team learned something (`KNOWLEDGE_CHANGED`): a person confirmed a
  lesson from an incident for one of its components after the approval. That one confirmation reaches every open work
  item on the component, not just one. An expired approval is not deleted. It stays in the history as what the team
  knew then (the panel shows the approval that stands, an expired one marked *Expired* until someone approves again
  or sends the work item back; after that the earlier one is in the comment the expiry posted, in the audit log and in
  the admin page's counts, not in the panel — seen on a demo site on 2026-12-15); it just no longer lets the change through while the cause stands — and because every reason is evaluated
  live, taking the cause away (the component removed, the lesson retired) makes the same approval count again, unless
  a reviewer sent the work item back in the meantime: a send-back ends an expired approval.
  Who may approve, send a work item back from review and revoke its approval is an admin setting
  (*Settings* → *Who may approve and send back*): anyone who may edit the work item (the default), or only people with
  one Jira permission on it — *Resolve issues*, *Close issues*, *Transition issues* or *Administer projects* — as the
  project's permission scheme grants it, edit or not; only the lesson a send-back proposes needs *Edit issues* too.
  The assignee does not approve their own work item, or revoke its approval, either way, unless self-approval is
  allowed.
- **Code and pull requests are not read by the Jira app.** It never inspects diffs, tests or build results. The
  Bitbucket companion carries the same reason codes to pull requests ("With Bitbucket" above), and nothing more.
- **Lessonlock never approves on its own**, never marks a check done without a person or a live field, and never lets
  a transition through when it cannot read the data (`CHECKS_UNVERIFIABLE`). The one way past a block without an
  approval is a project admin's **override** (`OVERRIDDEN`), off by default: one transition, a written reason posted
  as their comment and kept in the audit log, and nothing marked done.

## Privacy levels

A Jira administrator sets a level per project on the admin page (**Settings** tab). A project without a level of its
own follows **Projects without a level**, which is `FILTERED` until the administrator changes it; the table marks
those projects *Follows the default*, and a change of the default is an audit log entry. The level of an answer is the
most restrictive of the work item's project and the projects of the incidents its lessons came from — the project an
incident was in when its lesson was stored: a lesson whose incident is moved to another project later keeps the
earlier project's level. The same level words the expiry comment: at `SEALED`, and when Lessonlock cannot read the
level, it names no lesson and no check, only the component with its version change and the stamp, and sends the
reader to the panel.

What an AI assistant gets from a project is set on the same tab, in two places. The **AI access** table gives each
level its defaults: one row per kind of client, one column per level, and in each cell one of *Off*, *Code only* (a
summary without names), *Code + names* (the full status: lessons, checks, components, approval), *Code + text* (the
summary, and the incident text to draft lessons a person confirms) or *Code + names + text*. Names and text are
granted separately, and both need access; the incident text comes with the incident's component names. On a fresh
installation it reads:

| AI client | `OPEN` | `FILTERED` | `SEALED` |
|---|---|---|---|
| **Lessonlock agent in Rovo** (AI on Atlassian) | Code + names + text | Code + names + text | Code only |
| **External AI clients** (ChatGPT, Claude, OpenRouter, Hugging Face — and every request without a valid signature from a registered gateway, whatever route it declares) | Code + names + text | Code only | Off |
| **Models inside your organisation** (requests signed by a gateway registered as inside your organisation) | same as external | same as external | same as external |
| **Models on the user's machine** (requests signed by a gateway registered as on the user's machine) | same as external | same as external | same as external |

Within its level a project can then be adjusted, client by client, without changing the level: the **AI access**
column of **Privacy level per project** has one choice per kind of client, *Follows SEALED: Code only* (or whatever
the level gives) until the administrator picks another combination for this project, and **Back to the level's
defaults** drops the adjustments. Changing the project's level, or the default level it follows, resets them to the
new level's defaults, with an audit log entry such as *AI access of PAY reset to the SEALED defaults*. When an answer
draws on several projects (a lesson learned in one applies to a work item in another), the client gets, flag by flag,
what every one of them allows; a project that cannot be read allows nothing.

A summary without names says whether the transition is allowed, the reason code, the approval's state, the reason it
expired and its stamp hash, and three counts (lessons, open checks, new since the approval); it names no lesson,
check, component or person. Where the incident text is not granted the drafting tools are refused, the refusal is in
the audit log, and the panel's **Propose lessons from description** (rules only) is the way to propose.

An administrator may give each kind of client more or less, with limits the page and the server both keep, in the
table and in every project's adjustments: at `SEALED` the Rovo agent and external clients get the code at most, a
model inside the organisation may also get the names, and only a model on the user's machine may get the incident
text. A client that is *Off* at every level and in every project is switched off — the Rovo agent too —
before Lessonlock reads anything; *Off* in one project refuses its requests about that project, with the reason in the
audit log. The two rows for models inside the organisation and on the user's machine follow the external row until the
administrator gives them levels of their own (**Set its own levels**; **Same as external AI clients** goes back), and
they answer only requests signed by a **local AI gateway** the administrator registered on the same tab (see *Through
the Lessonlock gateway* above). A route the client declares counts for nothing there: Lessonlock cannot check it, text
the model has read — a postmortem, a comment — can tell it what to declare, and in a test run a model on the user's
machine declared OpenRouter on its own. A request without a valid signature is answered as an external client's,
never refused; a gateway's signature counts for its registered kind, whatever route it signs. Every request's audit
entry names what the client got and where it came from (the level's defaults or the project's adjustments) and, for an
MCP client, the gateway that signed it or why the signature did not count; a request that got more than its baseline —
a gateway's row more than an external client, a project's adjustments more than the level — is marked; every change
is a *Setting changed* entry; **AI usage** counts such requests apart. An
installation from before keeps what its older settings said: the first version of the table (cells *Full status* and
*Full + drafts*) reads as *Code + names* and *Code + names + text*, and an AI client switched off by the old switches
is a row of *Off*.

The Bitbucket companion is not an AI client and is outside this table: it receives only the reason code of a work item
(or that the item was not found), at every level, and each of its requests that Jira accepts is an audit log entry with
the workspace, repository and pull request it named.

Every request from an AI client about a work item the asker can see is an audit log entry with the client, the level,
what was sent and its size — for a draft, how many lessons were stored, how many were already there and how many were
found in the postmortem (the exceptions are under *Audit gaps* in *Limitations of this version*). The app itself makes
no call outside Atlassian, and calls no AI model unless an administrator
switches on drafting with Atlassian-hosted Claude (off by default; OPEN and FILTERED projects only, see *Optional:
draft with Atlassian-hosted Claude*): lessons are proposed by rules from the postmortem text, or drafted by the
Lessonlock agent in Rovo, by an MCP client or by that hosted model at a person's request.
What an MCP client receives leaves Atlassian with that client, which is why by default it gets the same as the Rovo
agent at `OPEN` and less at `FILTERED` and `SEALED`; only the AI access settings change that.

The admin page's **AI usage** tab counts these requests for the last 30 days (UTC days): by day, by client, by
project and by purpose, each split into full status, code and counts, and denied, with the characters sent, and
today's figures on their own. Denials are grouped by reason. It reads the audit log and records nothing new.

The same tab estimates the **tokens and cost of the current month** (UTC) for requests from MCP clients. Lessonlock
never sees a model's answer, so the tokens are an estimate from characters (4 characters a token): in, what Lessonlock
sent; out, the lessons and root cause a client handed back. That is a lower bound — the client's own prompts, tool
definitions and reasoning are not seen. A request Lessonlock refused (the daily limit, a switch or the project's AI
access said no) is counted apart as refused and adds no tokens and no cost: the client got the refusal, no project
data. The cost comes from a price table the administrator keeps on the **Settings** tab (**AI cost estimate**: model
name as the client declares it → US dollars per 1M input and output tokens; empty at first, Lessonlock ships no
prices). A request whose model is not declared or not in the table is priced at the highest price in the table, so the
estimate errs high, and the tab shows how much of the total rests on that ceiling. An optional monthly budget shows a
warning from 80 %; it never refuses a request (the daily limit below does). Each price or budget change is a *Setting
changed* entry.

The Rovo agent's requests are counted, not priced: Atlassian charges Rovo credits for them to the organisation
(Atlassian Administration → Meters → Rovo credits). What we measured on our sites on 2026-11-09: about 10 credits for
each message to the agent in chat, whether or not that message calls Lessonlock, and none for calls of the MCP tools.
Atlassian sets these prices; check your own usage page.

### AI controls

Before a privacy level applies, the administrator decides whether AI assistants may ask at all. On the **Settings**
tab this is three sections of its own — **AI controls** holds the main switch and the daily limit, while **AI access**
and **Local AI gateways** stand separately:

- **AI assistants may use Lessonlock** — the main switch. Off: every request of the Rovo agent and of every external
  MCP client is refused with *"AI assistants are disabled by the Jira administrator. The Lessonlock panel on the
  work item in Jira works without AI."*, before Lessonlock reads any work item; when one kind of client is switched
  off instead, the refusal names it (*"… by the Jira administrator for the Lessonlock agent in Rovo."*).
- **AI access** — what each kind of AI client gets at each privacy level, adjustable per project (see *Privacy
  levels*). A row of *Off* switches that client off, for an organisation that allows Atlassian's own AI but not ChatGPT
  or Claude, or the other way round; *Off* in one project's AI access keeps that project's data from that client.
- **Local AI gateways** — the gateways whose signed requests count as a model on the user's machine or inside the
  organisation: **Add gateway** registers a gateway's public key (the gateway keeps its private key; Lessonlock stores
  no secret) and gives its ID, **Revoke** stops its signatures at once; the list shows each gateway's ID, public key
  and when it last signed a request. Adding and revoking are *Setting changed* entries.
- **AI requests per day for this site** — a limit per UTC day, `0` for no limit. A request takes its place before
  Lessonlock reads anything, and the place is taken by a single conditional update, so requests arriving at the same
  moment cannot exceed the limit; a
  request the main switch or a client switched off everywhere refuses takes no place. The page shows how many places were taken today (requests that then
  named a work item the client cannot see count too); above the limit, requests are refused until 00:00 UTC.

The main switch is on, the AI access table has the defaults above and there is no limit on a fresh installation. If a
stored switch, limit or AI access table cannot be read or is not a valid value (a cell outside the limits above
included), Lessonlock refuses every AI request rather than guess, shows the admin page's AI controls with a red
note naming the setting, and records each refusal with reason *an AI setting is not valid*; setting it again on the
page ends it (for the table: **Reset the AI access table to its defaults**). A project's stored adjustments that are
not valid refuse the requests about that project only, with a red note in its row, until **Back to the level's
defaults**. A refusal is an audit log entry like any other AI request (decision *denied*, reason *switched off by an
admin*, *daily AI limit reached* or *an AI setting is not valid*), and every change of a control is a *Setting
changed* entry. The panel, the rules and the workflow gate never use AI and keep working whatever
the controls say.

## What the app stores, and where

Everything lives in Forge SQL, one database per site, under your site's data residency. The app stores lessons,
checks, attestations, approvals and the audit log, with the Atlassian account IDs of the people who acted; the
reasons people type when they send a work item back from review or override a block, and the quotes they paste when
a further incident confirms a lesson, each with the ID of the person who did it; its settings, the registered local
AI gateways and, in a table of their own, the public keys of paired Bitbucket companions; where its gate ran, which
status changes bypassed it and its daily counters of AI requests and trigger invocations, by project, transition and
work item key, without account IDs; and for a lesson proposed from a Confluence page, the selected text as its quote
and the page's ID, type and space key. It copies no names or e-mail addresses out of Jira profiles, keeps account IDs
out of its logs, and reports stored IDs to Atlassian's personal data API in a daily job that reports each ID at
least once every seven days and erases the IDs of closed accounts. It makes no calls outside
Atlassian. With drafting by Atlassian-hosted Claude switched on, the incident text a person sends for drafting passes
through a Forge queue to the job that asks the model, on Atlassian's platform, and is not kept afterwards; only the
proposals that come back are stored. The Bitbucket companion keeps its pairing and options in Forge storage on the Bitbucket side. Details:
[PRIVACY.md](PRIVACY.md) and [TERMS.md](TERMS.md).

## Repository

```
jira-app/               the Forge app (manifest, source, tests)
  src/core/             pure logic, no Forge imports: extraction, drafting, evaluation, notices, privacy, personal data
  src/store/            Forge SQL: migrations and queries
  src/resolvers/        issue panel, admin page and Confluence dialog resolvers
  src/frontend/         UI Kit: the issue panel, the gate's status in the right-hand column, the admin page and the
                        Confluence dialog
  src/service.js        one evaluation for every surface, and the reads it needs from Jira (src/jira.js)
  src/gate.js           the workflow validator
  src/contextstatus.js  the one word beside the right-hand column's Lessonlock entry, as the gate would answer
  src/rovo.js           the actions behind the Rovo agent and the MCP tools: status, incident postmortem, draft lessons
  src/answerlevel.js    the privacy level of an answer about a work item, for the AI answers and the expiry comment
  src/setup.js          the setup status for the Rovo agent and the MCP tool, read-only
  src/forgellm.js       drafting with Atlassian-hosted Claude, and its queue consumer (src/forgellmjob.js)
  src/lifecycle.js      the migrations, run on install and upgrade
  src/companion.js      the static web trigger the Bitbucket companion asks for a reason code
  src/detector.js       the trigger that counts status changes and finds the ones that bypassed the gate
  src/expiry.js         the expiry notice job
  src/personal.js       personal data reporting
  skills/               the Rovo agent's three skills, one SKILL.md each:
    lessonlock/         preparing a change for the gate
    lessonlock-setup/   setting the app up after installing it, or finding why a setup does not work
    lessonlock-admin/   where each admin setting is and what it changes (reads the setup, changes nothing)
  test/                 unit tests (node --test)
docs/guides/            install, set up, and use Lessonlock: for an administrator and for the team
docs/guide-for-ai-assistants.md  the boundary between an assistant and the person, the setup order, diagnosis by symptom
docs/judge-checklist.md  an optional checklist of every part to test, with the sign that it worked
docs/support.md          the support page: contact, where to look, what to include in a report
docs/pitch/product-value.md  what the app is worth to a team, and the limits that are part of it
docs/pitch/how-it-works.md   the mechanics end to end, with what has been exercised live and what has not
docs/design/core-loop.md  data model, gate rules, and the table of what was checked live
docs/design/            further designs: fitting into existing setups, Forge LLM drafting, the companion and its keys
docs/spikes/            platform experiments with their results
docs/measurements/      measurements of the rule-based extractor and of grounding (scripts/measure-extractor.mjs)
docs/personal-data.md   what Atlassian requires from an app that stores account IDs
docs/automation/        optional Jira Automation rules: an expiry, a send-back, an override, a postmortem ask
bitbucket-app/          Lessonlock for Bitbucket: merge check, pull request card, "Merge with Lessonlock", pairing page
tools/lessonlock-gateway/  the local MCP gateway that signs a self-hosted model's calls (Ed25519; Node 24, no dependencies)
PRIVACY.md, TERMS.md    the privacy policy and the end user terms
llms.txt                a map of these documents for an AI assistant
```

The site with the privacy policy, terms, support page, guides and `llms.txt` is built from these files; the links on
the app's installation page point to it.

Development: Node 24 and the Forge CLI; `cd jira-app && npm ci && npm test && npm run lint && forge lint`, the same in
`bitbucket-app`; `cd tools/lessonlock-gateway && npm test` for the gateway. See [jira-app/README.md](jira-app/README.md) and [bitbucket-app/README.md](bitbucket-app/README.md).

License: [Apache License 2.0](LICENSE).

## Limitations of this version

- Company-managed projects only: lessons are scoped by Jira component, and Jira components exist only in
  company-managed projects. The Forge workflow validator itself can be enabled for team-managed workflows
  (JRACLOUD-85534, fixed 2025-12-08), so this is a product choice, not a platform limit; see
  `docs/spikes/07-team-managed.md`.
- Lessons are scoped by Jira component *names*; renaming a component in Jira detaches it from its lessons.
- Two kinds of check: attestation with evidence, and a field rule (a label is present, a field is not empty, or a link
  to a work item of a given type exists). Field types such as the change management fields of Jira Service Management come in
  a later version; checkboxes and other fields that hold several options are offered as *multiple choice*. A link rule checks that the link exists, not the state of the work item
  it points to; removing the link after the transition is not prevented. The panel shows only the links its reader may
  see, while the gate sees them all, so the panel may show a link check as open that the gate counts as done.
- The validator must be added to the workflow by hand; Jira offers no API for it, and reading where it is attached
  would need a permission the app does not ask for. Lessonlock records where its gate ran instead (*Where the gate has
  been seen* on the admin page) and warns where Lessonlock is used but the gate never ran; a project with nothing
  observed is shown as not measured, never as covered. The optional detector of transitions that bypassed the gate
  reports a status change after the fact; it does not block it, it cannot tell whether lessons apply to a work item
  the app cannot read, and Jira sends it no event for a work item under a security level that leaves out the app's
  role.
- In Jira Service Management projects Lessonlock's comments (reasons, expiry notices) are internal: customers do not
  see them on the portal.
- An override is used up when the gate lets the transition through; if another validator on the same transition then
  refuses it, the override is gone and a new one is needed.
- Jira does not pass every field of a transition screen to the validator: Summary, Due date and Environment, and the
  Affected services and Approver groups of Jira Service Management, set on the transition screen are not seen by the
  gate, which then reads the value stored before the transition. The gate checks the transition only: clearing a
  field after the work item has moved on is not prevented.
- Signing in to the MCP endpoint through `mcp-remote` did not complete on one demo site on 2026-12-16 (a consent screen
  that did not name Lessonlock, then no token); on 2026-12-21 the same command signed in and the tools answered. The
  sign-in is Atlassian's and the cause of the earlier failure is not established; the details are in *From ChatGPT,
  Claude or another MCP client*. The gate, the panel, the admin page and the Lessonlock agent in Rovo do not depend on
  it.
- Lessons are proposed by rules from postmortem headings, typed by a person, proposed from a send-back's reason, by a
  person from a sentence selected on a Confluence page, or
  drafted by the Rovo agent on a site with Rovo or by an MCP client where the AI access settings allow it (by default
  OPEN projects); a whole Confluence page is not imported. Lessonlock calls no external AI provider, and that is a
  decision rather than an omission: a team brings its own model instead, through an MCP client or the
  signed local gateway, and nothing the app asks for leaves Atlassian. The only model the app can call itself is Claude
  hosted by Atlassian through Forge LLM, optional and off by default, billed to the developer of the app; an external
  provider or the customer's own model server would mean outbound requests, so that design stays on the shelf.
- The Bitbucket companion finds work items by their keys in the pull request's text, as Bitbucket does; on Free and
  Standard workspaces its merge check can only warn, and the gate comes from branch restrictions plus *Merge with
  Lessonlock*. It checks at most 20 work items and reads at most 50 commits per pull request, and beyond that reports
  *Not cleared*. A knowledge change in Jira reaches an open pull request at the next push or merge attempt.
- **Known gaps of the scans, written down as tests** (the eight *todo* tests). The secret scan misses a key wrapped
  onto a second line within its first 12 characters, a private key's body pasted without its `BEGIN` line, a password
  in a URL that itself contains `@`, and a card number with double spaces or dots between its groups. The personal
  data flag misses phone numbers written as `555-123-4567`, `555.123.4567` or `8 (800) 555-35-35`, and flags an SSH
  remote (`git@bitbucket.org:…`) as an email address. Grounding marks a sentence that agrees but adds a negation of its
  own (*before the deploy, not after*) as *Not in the postmortem*. A gateway's signed route is not compared with the
  kind of gateway it was registered as, so the audit entry can show a route that differs from the row that decided
  the request (the row is always the registered kind's).

**Found by a review of the code on 2026-12-21.** We read the code against its own rules, looking for ways around
them. Five of the findings were fixed in this version (who confirms an edited
proposal and which version, retiring, the expiry comment at `SEALED`, the Forge LLM level, sending back); what those
fixes leave, and the rest, are written down here rather than changed at the last moment. Apart from the cases under *Values set through the REST API* and *Linking an existing lesson*, none of
them lets a transition through the gate while a check is open or an approval is out of date; they are about who may do what, what
is recorded, and what reaches AI.

- **The two-person rules are checked at the moment of the act.** The assignee does not approve their own work item,
  but one who unassigns themselves, approves and assigns themselves again keeps that approval; the same holds for
  overriding, sending back and revoking. A proposal's card names the first proposer only; who edited it is in the
  audit log. Lessonlock reads the last editor from there, so an edit whose audit entry could not be written leaves the
  proposal unconfirmable until someone edits it again (it fails closed).
- **Retiring a lesson is a project administrator's act.** **Retire** needs *Administer Projects* on the project of the
  lesson's incident; anyone else who may edit the incident proposes a replacement with **Replace…**, which another
  person confirms. A project administrator still retires alone, also one who is the assignee of a change the lesson
  blocks; its checks then stop applying everywhere, and an approval it had expired counts again, unless the work item
  was sent back since. Every retirement is in the audit log.
- **Sending back.** The lesson a send-back proposes takes the work item itself as its source, and a lesson never
  applies to the work item it was learned from: once confirmed, it applies to the other work items on those
  components, not to the one sent back.
- **Lesson and check titles in Jira comments.** Where the privacy level of the answer about a work item is `OPEN` or
  `FILTERED`, the expiry comment names the new lesson and its open checks, as designed, in an ordinary Jira comment.
  Lessonlock's privacy levels govern what its own agent and its MCP tools tell an AI client; Atlassian's own AI that
  reads Jira comments (the general Rovo chat, Atlassian's Rovo MCP server) reads that comment like any other. A
  comment keeps the words it was posted with: one posted before this version names them at `SEALED` too, and raising
  a project to `SEALED` later does not edit earlier comments.
- **Privacy level at the time of the act.** A lesson keeps the level of the project its incident was in when the
  lesson was stored, also after the incident is moved.
- **The bypass detector (off by default) can be wrong both ways.** A status change between two statuses of the done
  category (*Resolved → Closed*, common in Jira Service Management) is recorded as *Bypassed*. A transition without
  the gate made within 60 seconds after a refused run of the gate between the same two statuses is not recorded, and
  a later run of the gate on that pair marks a recorded bypass as seen. An event that reaches the app more than 60
  seconds after the gate ran is recorded as *Bypassed*, and an event the detector could not process is not retried.
- **Values set through the REST API.** A transition screen's components given by ID only, or a field given in an
  edit-style `set` shape, may not be read by the gate the way the screen's own values are; this was found in the code
  and not tried against Jira. Removing a component before the transition and adding it back afterwards is the
  plainer way to the same result for anyone who may edit the work item; the gate's decisions are in the app's log and
  in *Where the gate has been seen*, not in the audit log.
- **Bitbucket keys.** A key joined to a word in front of it by an underscore (`feature_PAY-48`) is read as another
  key in the branch name, and not at all in a title or description; a pull request that then names no work item passes unless the companion's settings say *Fail*.
- **Linking an existing lesson** with *Lessons apply: only in the incident's project* makes it apply in the linker's
  project and expires approvals there without an expiry comment and without voiding an override; the server does not
  check that the person can see the incident the lesson came from.
- **Audit gaps.** No *Approval expired* entry is written when no comment is posted (a done work item, beyond 500
  work items, or when the job could not be queued); a drafting call with no lessons in it, or one that failed with
  an error, leaves no entry; a failed audit write does not undo the act it records.
- **Two dead ends.** A lesson whose incident was deleted, or is visible to nobody, cannot be retired or replaced from
  the app, so its checks keep applying (it fails closed). The admin page's audit log and exports show the quotes and
  evidence of work items the administrator may not be able to browse.
