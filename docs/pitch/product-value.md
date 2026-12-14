# Lessonlock for Jira — product value

Draft 2, 2026-11-16 (draft 1 the same day, corrected after an evidence audit of every claim against the code and the
live records). Update 2026-12-02: kept in step with the code and the live records since, most recently on this date.
Update 2026-12-09: *What is actually different* gained a dated paragraph after a second reading of the field.
Update 2026-12-11: in *What is actually different*, control over people and AI is the second difference, points 4
to 6, ahead of provenance; the points were renumbered.
Sources: `docs/design/core-loop.md` (the rules and the dated *Verified …* runs),
`docs/design/fit-into-existing-setups.md` (including what did **not** reproduce), `README.md`, the manifest and the
unit tests. English, for judges and for the Devpost fields.

submission itself. A claim that is not backed by the code or by a dated live record is a defect of this
document; where the record says "unit tests only", so does this document.

---

## One line

**Lessons from past incidents become required checks on the next Jira change. An approval expires when the team
learns something new, and you decide who may approve and what each AI may be told.**

## The problem

A team has an incident. Someone writes a good postmortem. The team agrees on what it will do differently. Six weeks
later the same mistake ships, because nothing connected that lesson to the next change touching the same component.
The postmortem was a document; the change was a Jira transition; the two never met.

The usual answers do not close that gap:

- **A decision log or a wiki** records the lesson where nobody reads it before a release.
- **A policy gate** blocks on rules an administrator wrote, not on what this team learned from its own outage.
- **A checklist** proves that someone ticked a box, and keeps proving it long after the box stopped being the right
  question.
- **Action items in a tracker** close one follow-up ticket. They do not touch the next hundred changes to the same
  component.

## What Lessonlock does about it

**The team is reminded of what it has already learned, at the moment that knowledge matters** — on the change that
touches the component the last incident taught them about, in the words they themselves confirmed, before the change
ships rather than in a retrospective afterwards.

The mechanism is deliberately blunt, because a reminder nobody has to act on is the problem we started from: a lesson
from an incident becomes a **check** on every work item sharing a Jira component with it, and the transition that
ships a change is **blocked** until those checks pass and a reviewer approves. Nothing is advisory once the gate is
in the workflow, and nothing fails quietly. The approval is not a timestamp: it is stamped with the **knowledge
version** of each component — how many lessons the team has ever confirmed for it — and with a short hash of that
stamp.

When a person confirms a new lesson for a component, every approval stamped at an older version of it stops letting
changes through. The panel lists exactly what is new since the approval, and the gate blocks the transition again with
the reason code `KNOWLEDGE_CHANGED` until someone reviews the new check and re-approves. Lessonlock also comments on
the work items concerned — at most the 500 most recently approved ones on those components, skipping those already
done — but the comment is only a courtesy to people: the gate blocks every expired approval whether or not the
comment arrived.

That is the whole product, and it is deliberately small: incident → confirmed lesson → check on a component → gate on
a transition → approval with a stamp → new lesson → expiry → re-review.

**And it asks for less than it looks.** Lessonlock reads as something for teams who already run postmortem reviews;
what it needs from an incident is one sentence about what broke and what to do differently. A person can type that
sentence in the panel (**Write a lesson**) with no description at all; an AI client — the agent in Rovo, or the
team's own assistant through MCP — reads the description **and the incident's comments** as they are, which is
where a team without postmortems does write something; a reviewer's **Send back…** reason becomes a proposal, so a
lesson can start from a review instead of an incident. The rule-based button is the one path with a condition: it
needs a line marking where the lessons are (*Lessons:*, *Action items:*, *What we will do differently:* …) and says
so when there is none. And the sample data ships a short postmortem, so a team that has never written one has an
example to copy rather than a blank page.

A team does not have to take it all on the first day either. The gate is a validator a Jira administrator adds to a
workflow by hand, so until that step is taken nothing Lessonlock does can stop a transition: the lessons, the
checks, the
approvals, the expiry and its comment all work, and the panel says plainly that its checks are advice until the
workflow has the gate. Install it, see which past incidents speak to the changes in flight, and add the gate when the
team is ready to be held to what it confirmed. The admin page never reports such a project as covered: *Not observed
yet* while nothing has happened there, and *Gate not seen* — a warning — once people start approving and attesting
while the gate still has not run. That warning is the right one to get in this state, and it is the same honesty the
rest of the design rests on.

## Who it is for

Software and service teams who already track incidents and changes in Jira Cloud, in **company-managed** projects
(Lessonlock scopes lessons by Jira component, and components exist only in company-managed projects). It works in
Jira Service Management company-managed projects too, on an agent transition. It needs no Rovo, no AI provider and no
service outside Atlassian; Rovo, MCP clients, drafting with Atlassian-hosted Claude, Confluence and the Bitbucket
companion are all optional and all off or absent until someone turns them on.

The people it changes work for:

- **The engineer shipping a change** sees, on the work item, what past incidents on this component require of them —
  before a reviewer asks.
- **The reviewer** approves a state of knowledge, not a feeling. If they would rather not approve, **Send back…**
  records why, posts it as their own comment, and offers the reason as a proposed lesson, so what a review catches is
  not lost.
- **The person who ran the incident review** gets something better than a document: confirming a lesson is the act
  that changes what the next change must satisfy, and it reaches every open approval on that component at once.
- **The Jira administrator** decides, on one settings tab, who may confirm, approve, send back, revoke and override,
  and what each AI client may be told about each project — each rule starting at its cautious value — and reads every
  act and every AI request back in the audit log, with an estimate of what AI requests cost.
- **The auditor or the team lead** can read an approval months later as "these people stated these things, at this
  point of the team's knowledge", and can match the panel, the gate message, the expiry comment, the audit log and
  the AI answers to one stored approval by its stamp hash.

## What is actually different

sample, not the whole field: about twenty build some form of decision memory, about eight build a release or merge
gate, and **at least five invalidate an approval when something changes**. Shipped apps do it too, and so does
compliance tooling, where a policy version bump triggers re-attestation. "Approvals expire" is therefore not a
differentiator, and we do not pitch it as one.

READMEs and manifests of the twelve closest to this idea, the rest by their descriptions. Two more things are no
check in Bitbucket. So "a gate that uses past incidents" and "Jira plus Bitbucket" are not differentiators either,
and we do not pitch them as such. What we still did not find in any entry we read: a lesson that is a check a person
confirmed, with its provenance, rather than a score over raw history (points 7 and 8 below); an approval with a
stamp that lapses because the team confirmed a lesson, and stays in the history (points 1 to 3); privacy levels that
decide what an AI client may be told, with the requests in the audit log (point 5); and a signed gateway for a local
model (point 6). The short form: approvals expire because the team learned something.

What we did not find elsewhere is, first, the **cause** and the **reach** of an expiry (points 1 to 3), and second,
**control**: who may do what on a lesson or a change, and what each AI client may be told (points 4 to 6). The rest
holds those two up:

1. **An approval lapses for three reasons, and the first one is ours.** A component with lessons added to the work
   item (`SCOPE_CHANGED`) and a check attested again after the approval (`EVIDENCE_CHANGED`) also end it — they are
   elsewhere is `KNOWLEDGE_CHANGED`: **a person confirmed a lesson learned from an incident**, and from that moment
   every approval stamped at an older knowledge version of that component stops letting changes through. Not a
   timer, and not a document someone edited: an act of the team learning something.
2. **That one confirmation reaches every change on the component**, not the work item in front of you. Reach alone
   is not unique either — what we have not found anywhere else is the pair: this cause with this reach.
3. **The expired approval is not deleted.** It stays in the history as what the team knew then; it just no longer
   lets the change through while the cause stands — and because the gate computes this live rather than writing the
   approval off, removing the cause (the component taken off the work item, the lesson retired) makes the same
   approval count again. The same holds for lessons: a confirmed lesson is immutable, and
   **Replace…** proposes better wording while the old lesson keeps applying until the replacement is confirmed — so
   there is no window in which the check is absent, and the panel then reads *Previously: "…", retired \<date\>*.
4. **Who may do what is the administrator's decision, and the audit log has every act.** The person who proposed a
   lesson does not confirm it, and the assignee does not approve their own work item, send it back or revoke its
   approval; on a single-user site one switch, off by default, allows both, and every self-confirmation and
   self-approval is marked in the audit log. *Who may approve and send back* is anyone who may edit the work item, or
   only the holders of one Jira permission on it (*Resolve issues*, *Close issues*, *Transition issues* or
   *Administer projects*), asked of Jira as that person, so the project's permission scheme decides who the reviewers
   are; a stored value that cannot be read falls back to the strictest choice. The one way past a block without an
   approval is a project administrator's **override**: off by default, with a written reason posted as their comment
   and kept word for word in the audit log, for one transition, at most 24 hours, void as soon as the team confirms a
   lesson for one of the work item's components, never for `CHECKS_UNVERIFIABLE`, never for a pull request, and not
   by an administrator who is the work item's assignee unless self-approval is allowed. The admin page answers Jira
   administrators only, and every setting change is an audit entry with the person who made it. No AI client can take
   any of these steps (point 8). The README maps both sides, people and AI (points 5 and 6), each rule with its
   setting, default and audit entry: [Who may do what, and what AI may be
   told](../../README.md#who-may-do-what-and-what-ai-may-be-told).
5. **A Jira administrator decides what each kind of AI client may be told, per project.** A privacy level
   (`OPEN` / `FILTERED` / `SEALED`, default `FILTERED`) gives defaults; within the level the admin may adjust each
   client — the Lessonlock agent in Rovo, external clients such as ChatGPT or Claude, and models behind a gateway
   the administrator registered as inside the organisation or as on the user's machine — and grant names and
   incident text separately. An answer
   that draws on several projects gets only what every one of them allows, and a project that cannot be read allows
   nothing. Above the table sit a main switch for every AI client and a daily limit that refuses, and a stored AI
   setting that cannot be read refuses every AI request rather than guess. Among the Codegeist entries we read, no
   other had per-project privacy levels for AI.
6. **A declared route buys nothing; a signature does.** An MCP call carries no client identity, and in a live run a
   model running on our own machine declared OpenRouter on its own when it was not told what to say. So "my model is
   local" is treated as an attestation, not a fact: the panel and the audit log say **declared, not verified**. To be
   answered on the local or internal row, a client runs through a small MCP gateway from this repository that signs
   each call with an Ed25519 key; the admin registers only the gateway's **public** key, so the app stores no secret.
   A valid signature proves the request passed through a gateway the admin registered — not where the hardware
   stands, and we say exactly that.
7. **Lessons come from incidents, with provenance.** A lesson the rules extracted, or one an AI client drafted and
   the app could locate, carries the sentence of the incident it came from **word for word**, cut from the
   incident's own text rather than from what anyone typed; a lesson written by hand carries its own words, and an AI
   draft that could not be located carries no quote and says so. When a second incident teaches the same thing,
   linking it stores that incident's sentence as the description actually has it — a quote typed in other case or
   spacing is corrected to the source, a quote that is not in the description is refused — and the lesson reads
   *Confirmed by 2 incidents*.
8. **AI proposes; a person confirms — and the app says which drafts it could find in the postmortem.** Rules, the
   Rovo agent, an MCP client (including a model on the user's own machine) or a sentence selected on a Confluence
   page can all propose a lesson — the Confluence path seen live inside Lessonlock on the development site on
   2026-11-21, not yet on the production build. None of them can confirm, attest or approve anything: the app exposes
   seven actions
   and not one of them writes an approval or a check. Each AI-drafted lesson is matched back against the incident's
   own text and marked **Found in the postmortem** with the quote, **Not in the postmortem**, or **Not checked
   against the postmortem** when the text could not be read — a check that did not run is never reported as "not
   found". The matcher was built against its own failures, twice: word overlap alone had accepted *never* for
   *always* and *30 seconds* for *5 seconds*, and a lesson found word for word inside a longer sentence ignored what
   the rest of that sentence said. Now the sentence a quote sits in has to agree with the lesson — its polarity,
   every number, version and identifier, and every word of direction such as *before* or *until* — so
   *"Run migrations without lock_timeout"* is not found inside *"Never run migrations without lock_timeout."*
9. **Nothing the app asks for leaves Atlassian, and the customer decides who may ask.** Its manifest asks for three
   scopes — reading Jira work items, writing them (comments and the sample data) and reporting stored account IDs to
   Atlassian's personal data API — and declares no external permission of any kind, not one address. (The optional
   Bitbucket companion is a separate app, and it does declare one address: the Jira app's web trigger.) There is no
   outbound endpoint to point at a provider and no egress to configure: lessons are extracted by rules, or drafted by
   an assistant the customer already has, under their own account and their own cost. One model the app does call
   itself, on Atlassian's own platform and off by default: **Draft with Forge LLM** asks Atlassian-hosted Claude for
   drafts in an OPEN or FILTERED project, never at SEALED, with every secret replaced before the text leaves the app,
   each call counted against both daily limits and audited with its tokens, and the bill going to this app's
   developer rather than to the customer. Switching it on is the customer's choice; nothing else about the app
   changes with it. Apart from that one model, whose bill this app's developer pays, the
   cost of AI is the customer's own, and the admin page shows it: a daily cap on AI requests that actually
   refuses (measured: at a cap of eight, the ninth request refused), an estimate of tokens and dollars for MCP
   clients against prices the admin keeps, marked as a lower bound because the client's own prompts are not visible,
   and a monthly budget that warns and never refuses.

## The differentiator we did not expect: it does not claim coverage it has not observed

Lessonlock's gate is a workflow validator that a Jira administrator adds by hand, and Jira does not let an app read
which workflows carry it — that would need a permission this app deliberately does not ask for. An app that wanted to
look good would stay quiet about that. Instead the admin page reports **where the gate has actually been seen**, from
the app's own work, in four states:

- **Gate seen** — the gate ran here, on these transitions, this many times. It is a record of runs, not a proof
  that the transition which ships a change carries the gate: the row lists the transitions it was seen on, and a
  project gated on one transition but not on another reads *Gate seen* until the detector below finds the gap.
- **Gate not seen** — Lessonlock is used in this project (people approve or attest) but the gate has never run, or
  people kept approving for more than seven days after it last ran. A warning.
- **Not observed yet** — nothing happened here. Not measured, and never shown as covered.
- **Bypassed** — a status change of a work item that lessons apply to went through with no run of the gate on that
  transition. Shown first, as a failure, and closed as history once the gate runs there again.

Both tables start empty on the version that added them, so after an upgrade a project that **is** gated reads
*Not observed yet*, or *Gate not seen* if people approved or attested since, until the gate next runs there. We saw
both on our own sites. Nothing is ever shown as covered
without a recorded run of the gate, which is the guarantee we are willing to make; it is not a guarantee that the
release transition is gated, and the text above says which is which.

One more thing belongs next to that honesty rather than in a list of limitations further down: because lessons are
scoped by component **name**, renaming a component in Jira detaches it from its lessons, and the gate then answers
`NO_LESSONS` — truthfully, since no lesson applies any more, but silently. It is the one way the checks stop applying
without anyone deciding so. The cost was accepted knowingly: names, not IDs, are what let a lesson learned in the
incident's project apply to a change in another one, where the same component has a different ID. Taking component
IDs as a second key is written down for after the judging.

The detector behind *Bypassed* is off by default, because it costs one function invocation per status change on the
site; while it is off it only counts those invocations, and the admin page shows the count for today and the month so
an administrator can judge the cost before switching it on. And it has a blind spot we name rather than hide: Jira
delivers no update event for a work item under an issue security level that leaves out the app's role, although the
gate still reads such a work item as the app — reading as the app and event delivery are limited differently
(one work item, watched for ten minutes). A missed bypass there, never a false one. The detector matches an event to
a gate run within a minute either way; the delays we observed were 3 to 16 seconds on five events, and Atlassian
documents no upper bound, so a delivery slower than a minute would report a gated transition as bypassed.

For a product whose whole value is that an approval can be trusted, "I do not present the unobserved as covered" is
not a disclaimer. It is the same discipline as the rest, and it runs down to the smallest decisions in the code: an
unknown check kind or rule type **blocks** rather than passing silently; a stored setting that cannot be read always
falls to the stricter side (an unreadable choice of who may approve falls back to *Administer projects*, an unknown
privacy value reads as `SEALED`); an AI setting that cannot be parsed refuses every AI request instead of guessing a
default; and a proposal is never a check. Where the gate's own tables are missing — a fresh installation while its
database is still being created — it blocks with `CHECKS_UNVERIFIABLE`; tables added by later migrations are read
behind a schema check and deliberately never stop the gate.

## What it does not claim

- **An attestation is a person's statement, not a machine check.** Lessonlock records who attested, when, and the
  evidence they typed, puts the attestation into the approval's stamp, and does not verify the evidence.
- **Field and link rules are machine-checked**, live, on every evaluation: a label is present, a field is not empty,
  a link of a given type and direction exists. A field the work item does not have is not treated as an empty one.
  Three honest limits. Jira does not pass every transition-screen field to a validator — Summary, Due date,
  Environment and JSM's Affected services and Approver groups, by Atlassian's documentation of the event, which we
  have not tried live; there the stored value counts. The panel reads links as the person while the gate reads them
  as the app, so the panel can show a link check open that the gate counts as done. And the gate judges the
  transition and nothing after it: a field cleared or a link removed once the work item has moved on is not
  prevented, and a link rule asks that the link exists, not what state the work item at its other end is in.
- **Code, diffs, tests and build results are not read by the Jira app.** The optional Bitbucket companion carries the
  same reason codes to pull requests and nothing more — and because it is a separate app that learns only a code, that
  code is visible to everyone who can see the pull request, whether or not they may see the work item in Jira. The
  privacy levels do not apply to it; the admin page and the README say so. A knowledge change in Jira reaches an open
  pull request at its next push, rerun or merge attempt, not immediately.
- **Lessonlock never approves on its own.** The only way past a block without an approval is a project admin's
  **override**, off by default: one transition, a written reason posted as their own comment, and only for a block
  that stands when it is granted — it is void as soon as a lesson is confirmed for one of the work item's components,
  so nothing can be carried past knowledge that arrived after it. A pull request stays blocked either way.
- **Team-managed projects are out of scope in this version**, because lessons are scoped by Jira component. Renaming
  a component in Jira detaches it from its lessons. The gate module itself is an Atlassian **Preview** module, enabled
  for company-managed projects by default.
- **On Bitbucket Free and Standard a custom merge check can only warn.** The companion's real gate there is a branch
  restriction plus *Merge with Lessonlock*.
- **One safeguard is unproven in a live Jira.** When Jira refuses the app's own read of a work item, the gate fails
  closed and names the cause, and the panel lets a person request access. We built both configurations that should
  trigger it — an issue security level that leaves out the app's project role (2026-11-09, and again in a project
  built for the purpose on 2026-11-16) and a permission scheme giving that role neither *Browse Projects* nor
  *Administer Projects* (2026-11-16) — and in every case the app still read the work item. That code path is covered
  by unit tests only, and the README says only what was observed.

## Impact, stated as narrowly as it is true

Lessonlock does not measure fewer incidents; nobody can, in a hackathon. What it changes is mechanical and
observable:

- The step at which a lesson becomes binding moves from "somebody remembers" to "a person presses Confirm", and that
  step is auditable, attributable, and reaches every open approval on the component at once.
- The step at which a change is stopped moves from a review conversation into the Jira workflow, with a reason code
  and the lesson responsible named in the dialog.
- The record of why a change was allowed survives: an approval, its stamp, the lessons and attestations it covered,
  and — where the expiry notice ran, which is the knowledge-change path — the audit entry of the moment it stopped
  counting; exportable as CSV and JSON with roles instead of account IDs. Expiry itself is computed at the gate, so
  an approval ended by a component added or a check re-attested is visible in the panel and the gate's answer rather
  than as an entry of its own.

For teams who answer to auditors, the knowledge version is the familiar idea that you re-attest when the policy
version changes — moved out of a compliance tool and into the engineering flow where the change actually happens.

### An incentive to write incidents down, and what we have not measured

There is a third effect we think the design produces, and we separate how it is built from what we can claim.

**How it is built**, which anyone can check in the code: a check cannot exist without a recorded incident. Every
lesson carries the work item it came from; a lesson an AI client drafts is matched against that work item's own
text and marked when it cannot be found there; and the gate makes a confirmed lesson a consequence rather than a
note, on every later change to the component. And the questions whose answers become a lesson are the ones the
product asks, in the same words in the panel, in the optional Automation template and here:

1. **What broke?** — in one sentence, in plain words.
2. **What would have caught it before the release?** — the check a person could have made.
3. **Which component must carry that check from now on?** — this is the one that turns the story into a rule.

The panel has always invited a person to propose lessons from the description; what is new is that the invitation
names these three questions instead of pointing at postmortem section titles. The first two belong to every
postmortem template; the third is the one that makes a story into a rule bound to a component.

**What we expect**, stated as an expectation: that this makes the next incident worth writing down more carefully,
because the sentence a team writes is what the gate will later hold it to, and because a thin incident yields a
lesson nobody can locate in it.

**What we have not measured**: whether a team's habits actually change. We have no customer, the app was started in
November 2026, and nothing in it records whether postmortems got better. The app ships the procedure, not the habit
— three questions in three places and an incentive visible in the data model — and the measurement of whether the
habit follows is missing. That is the kind of statement we would rather be held to than a promise that punctures at the
first "did you measure it?".

## Category, and why

**Apps for Software Teams.** The whole loop lives where a software team already works: an incident work item, a Jira
component, a workflow transition, a pull request. Nothing asks the team to adopt a new place to write things down.

Bonus target: **Best Agents** — the Lessonlock agent in Rovo explains any block from the same evaluation the gate
enforces, so it has no separate opinion to be wrong about — though its wording is a language model's, and in one
recorded turn it answered a question about a source incident from its instructions without asking the app at all. It
can also draft lessons from an incident, with every secret the scan recognises removed before the text leaves the
app, grounding checked afterwards, and a person confirming. The same tools — four of them, one only for a Jira
administrator reading the setup back — are available to any
MCP client, including a model on the user's own machine, under the administrator's AI access settings; a `rovo:skill`
teaches an agent how to prepare a change for the gate.
