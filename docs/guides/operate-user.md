# Working with Lessonlock on a work item

For team members who open, change, review and close work items in Jira: not for the Jira administrator who installs
and configures the app (that is the admin's guide), and not for the AI assistant that explains the gate (that is
`jira-app/skills/lessonlock/SKILL.md`, the same facts in the form a Rovo agent reads). The ten-minute walkthrough in
the [README](../../README.md#try-it-in-ten-minutes) runs through one sample; this guide is the reference for what the
panel shows and what each button does, so a person who meets Lessonlock on a real work item can act without the sample.

Conventions. Text in bold names a button, a label or a lozenge of the Lessonlock panel, spelled as the panel spells it.
*Italics* name Jira's own screens and fields. A code in capitals, `CHECKS_OPEN` say, is a reason code of the gate; the codes are explained
once, in the [README](../../README.md#reason-codes), and the table at the end of this guide says what to do about each.
Every statement here was read back from the panel's code and from the live-check records in
`docs/design/core-loop.md`; what was never seen on a live site is listed at the end under *Not verified live*.

## What you see on a work item

The Lessonlock panel sits at the bottom of the work item, under its fields and above *Activity*. If a work item has no
panel, it has not been put there yet; the README's *No Lessonlock panel on a work item?* says how (a Jira
administrator can give it to the whole project at once).

The panel opens with a banner that is the gate's decision for this work item, the same evaluation the workflow gate
runs at the transition:

| Banner title | Lozenge | What it means |
|---|---|---|
| **No lessons apply to this work item** | none | No confirmed lesson shares a component with this work item, so the gate lets it pass. The text says why: *Lessons apply through components, and this work item has none.*, or no confirmed lesson names its components, or the lessons learned from this very work item apply to other work items, not to the incident they came from. A sub-task says that the gate does not apply to sub-tasks on this site when an admin turned that off. |
| **Ready: every check passes and the approval is current** | `CLEARED` | The transition is allowed. |
| **Blocked: checks are open** | `CHECKS_OPEN` | At least one check below is **Open**. |
| **Blocked: waiting for approval** | `APPROVAL_MISSING` | Every check is **Done**; a reviewer has to press **Approve**. |
| **Blocked: the approval expired — the team learned something new** | `KNOWLEDGE_CHANGED` | A lesson was confirmed for one of this work item's components after the approval. |
| **Blocked: the approval expired — the components changed** | `SCOPE_CHANGED` | A component with lessons was added after the approval. |
| **Blocked: the approval expired — evidence changed** | `EVIDENCE_CHANGED` | A check was attested again after the approval. |
| **Passes once: a project admin overrode the block** | `OVERRIDDEN` | The next gated transition goes through once; nothing is approved. |

Under the banner the lozenge carries the code and the text is the gate's message without its leading *Lessonlock:
CODE.* When a transition is refused Jira shows the same message; on a transition without a screen it is a notice at
the bottom left of the page, titled *Transition failed* or *We couldn't move your work item* depending on the site
(both seen on 2026-12-21), where a long message may be cut short, and the panel has it whole (seen on a demo site on
2026-12-15).

The same decision stands in the right-hand column of every work item, under *Apps* (in a Jira Service Management project at the
bottom of the column, under *Automation*), whether or not the panel was
put there: while it is collapsed, the entry *Lessonlock* carries one word for what the gate would do with the work
item now, read as the app as the gate reads it: *Ready* for `CLEARED`; *Blocked* for `CHECKS_OPEN`, `APPROVAL_MISSING`
and `CHECKS_UNVERIFIABLE`; *Expired* for `KNOWLEDGE_CHANGED`, `SCOPE_CHANGED` and `EVIDENCE_CHANGED`; *Passes once* for
`OVERRIDDEN`. Where no lesson applies there is no word, so nothing in the column can be taken for an approval.
Expanded, the entry shows the reason code and the banner title, how many lessons apply and how many of
their checks are open, the approval with its stamp hash (or *Not approved yet.*), each of the two notices below as one
line, and where the details are. It names no lesson and no check and has no buttons of its own but *Refresh*:
everything is done in the panel. The expanded entry reloads after each button of the panel on the same page and when
Jira reports a change of the work item, which Jira's newer work item view does not do at present (see the panel
below). The one word of the collapsed entry is read when the work item loads: after a button of the panel it keeps the
earlier word until you expand the entry or reload the work item (seen on a demo site on 2026-12-15).

Two notices may stand under the banner:

- **The gate has not run in this project yet**: lessons apply to this work item, but Lessonlock has not seen its gate
  run at a transition in this project. That is observed from the gate's own runs, not read from the workflow. If the
  workflow has no *Lessonlock gate*, Jira will not block the transitions and the checks here are advice only, until a
  Jira administrator adds it; if the gate is there and no transition has met it yet, the first one is checked. The
  notice goes when the work item is loaded again after the gate's first run in the project.
- **Lessonlock cannot see this work item as an app**: Jira refused the app's own read of the work item. Where the
  workflow has the gate, every gated transition of this work item is refused with `CHECKS_UNVERIFIABLE` until that
  changes. The notice names what to check; if you may edit the work item, choose whom to ask
  (the project administrators, the Jira administrators or both) and press **Ask for access**: the request is posted as
  a comment of yours on the work item, and the panel answers *Request posted as your comment*.

Then come the sections. **Checks** lists each lesson that applies, with *Applies through* and the component's knowledge
version (`payments-db v2`), where it was learned from (*Learned from PAY-4*, or *Confirmed by 2 incidents*), and one
row per check with **Done** or **Open**. A lesson the current approval does not cover carries **New since approval**.
A box *N proposed lessons for payments-db await confirmation* lists proposals waiting for a person on this work item's
components; they are not checks and do not block anything. **Approval** holds the approval's state and the reviewer's
buttons. **Analyze in Rovo** appears when the site has Rovo and lessons apply. **Lessons from this work item** is for
incidents: what was learned here, and the buttons that propose more.

The panel shows the server's state as of its last load. It reloads after every one of its own buttons, and a
button's notice appears together with what it reports, such as the card of a lesson just proposed. It also reloads
when the work item is opened again, and when Jira tells apps that the work item changed: a field, a transition, a
comment. Jira's older work item view tells them; its newer view, at an address with `/jira/browse/`, does not at
present. There, after adding a label, a component or a link, or after a transition, reload the work item to see the
check or the banner move. The gate itself reads the work item live at the transition, so the transition is decided
correctly either way.

## Close a check

A lesson's checks are of two kinds, and only one of them is done in the panel.

An attestation (a check whose row offers **Attest…**). It is a person's statement that the thing was done, with
evidence. Press **Attest…**; the row opens a field **Evidence: a link or a short note that shows it is done**; type the
link or the note and press **Attest** (or **Cancel**). The row then reads **Done**, *Attested by* you and
the evidence as you typed it, and offers **Withdraw**; the time is in the audit log. Anyone who may edit the work item attests, not only its
assignee; a person who may not edit it is refused with *You need permission to edit this work item to do this.* What
the panel says under the field is true: *Lessonlock records your statement and the evidence as you typed it; it does
not open the link or read any document.* Evidence that looks like a secret (a key, a token, a password) is refused and
nothing is stored; evidence that looks like personal data is stored and marked **Possible personal data**, because
everyone who can see the work item sees it and the audit log keeps it. **Withdraw** removes the attestation and the
check is **Open** again; attesting again after an approval expires that approval (`EVIDENCE_CHANGED`).

A field rule (a check with no button). Lessonlock reads a fact about the work item itself, and you meet it in Jira,
not in the panel. The row says which fact:

- *Add the label "rollback-plan" to this work item; the check reads it live.* Add it to the work item's *Labels*.
- *Fill in the field Rollback plan; the check reads it live.* Fill that field in on the work item; any non-empty value
  counts, 0 included.
- *Add a "has rollback plan" link to this work item; the check reads the links live.* Link the work item by that
  link type, in that direction, and when the row names a type, to a work item of that type.
- *The field … is not available on this work item (not on its screens, or not in its project and type), so this
  check cannot pass here.* Nothing you do on the work item fills it. An administrator adds the field to the project
  and type, or the lesson is replaced; tell the person who owns the lesson.

The gate reads these as the transition leaves them, so a label, a field, a component or a link set on the transition
screen counts. The panel shows them as **Done** after its next load: after one of its own buttons, or when you reload
the work item.

## Approve, send back, revoke

Who may approve is set by the Jira administrator: by default anyone who may edit the work item; or only people with one
Jira permission on it, in which case a person who lacks it finds the buttons disabled and reads under the approval
line *On this site only people with the Jira permission Resolve issues on the work item may approve it, send it back
or revoke its approval (a Lessonlock admin setting).*; a person who holds it sees no note. Either way the assignee does not approve their own work item, and the panel tells them: *You are
the assignee, so another person approves this work item.* A work item nobody is assigned to can be approved by anyone
who may approve. A single-user site turns the assignee rule off in the admin's settings, and every such approval is
marked **self-approved** in the panel and the audit log.

**Approve** is enabled once every check is **Done**; until then the panel says *Approval opens once every check is done
(2 open)*. Press it. The panel answers *Approved at payments-db v2; stamp 3f9a1c2b4d5e. The same stamp appears in the
audit log and in every message about this approval.*, the banner turns to `CLEARED`, and the approval line reads
*Approved by* you *on* the time *at payments-db v2 · stamp 3f9a1c2b4d5e* with the lozenge **Current**. The knowledge
version (`v2`) is how many lessons have ever been confirmed for a component of that name across the whole site,
retired ones included (a component `backend` in two projects shares one counter); the stamp hash is a fingerprint
of what the approval covered (the components with their versions, the lessons, the attestations). Quote it when you
talk about an approval: the gate's message, the expiry comment, the audit log and the AI assistants quote the same one.

An approval expires on its own for three reasons, and the panel says which under the approval line, with the lozenge
**Expired**:

- *It expired because a new lesson was confirmed for a component of this work item.* (`KNOWLEDGE_CHANGED`). This is
  the one Lessonlock is built around. Lessonlock also posts a comment on each open work item whose approval it expired,
  naming the expired approval by its stamp and listing what is new since it (*New since the approval:* with each
  lesson and its checks). Where the work item's privacy level is SEALED (the strictest of its project and the
  projects of the incidents its lessons came from), the comment names no lesson and no check: it says a new lesson
  was confirmed for the component, with its version change (`payments-db v2 → v3`) and the stamp, and sends you to
  this panel.
- *It expired because a component with lessons was added to this work item.* (`SCOPE_CHANGED`).
- *It expired because a check was attested again after the approval.* (`EVIDENCE_CHANGED`).

An expired approval is not deleted. Until someone approves again or sends the work item back its line stays in the
panel, marked **Expired** with the reason; after **Approve again** the panel shows the new approval only, and the
earlier one remains in the expiry comment, which quotes its stamp, in the audit log and in the admin page's counts
(seen on a demo site on 2026-12-15). It is the record of what the team knew then. Do the new checks (they carry **New
since approval**) and press **Approve again**; the new approval gets a new stamp. Every reason is evaluated live, so
taking the cause away (the component removed again) makes the same approval count again, unless the work item was
sent back in the meantime.

**Revoke approval** ends the approval now; the banner goes back to `APPROVAL_MISSING` and the line reads *Not approved
yet.* Whoever may approve may revoke, and the assignee does not revoke the approval of their own work item either. An
approval given again with nothing changed carries the same stamp, since nothing it covers has changed.

**Send back…** is for a reviewer who would rather not approve. It is offered while there is no current approval, open
checks or not. It opens *Why it goes back (at least 10 characters; posted as your comment on the work item)* and a
box *Propose this as a lesson for the work item's components (another person confirms it)*, ticked by default. Press
**Send back**. The reason is posted as your comment (*Sent back in Lessonlock: …*), the approval section shows
**Sent back** *by* you with the reason until the next approval, and, if the box was ticked and you may edit the work
item, the reason appears under **Lessons from this work item** as a proposed lesson for another person to confirm. If
you may approve but not edit (an admin chose a Jira permission for *Who may approve*), the work item is still sent
back and the panel says *No lesson was proposed: you may not edit this work item.* An approval that has already
expired ends with the send-back (*The expired approval has ended.*), and the line then reads *Not approved yet.*:
retiring the lesson that expired it no longer brings that approval back. The gate does not change: the work item
stays where it was.

## Lessons from an incident

Lessons come from incidents. A work item counts as an incident when its type or a label contains *incident*,
*postmortem*, *post-mortem* or *post-incident*. Where the Jira administrator listed types and labels of their own
(*Settings* → *What counts as an incident*), only a work item whose type or label is on that list counts, by its whole
name, and the four default words no longer do. On an
incident the panel leads with **Propose lessons from description**; on a closed incident that no lesson came out of,
it asks the three postmortem questions first (what broke, what would have caught it, which component must carry the
check). Lessons never apply to the incident they were learned from.

### Propose lessons from description

Press **Propose lessons from description**. Lessonlock reads the work item's description by its headings and proposes
one lesson per line it finds. Headings that hold lessons: *Lessons learned*, *Lessons*, *What we will do differently*,
*Action items*, *Follow-ups*, *Follow up actions*, *Prevention*. Headings read as the rationale: *Root cause*, *Root
causes*, *Contributing factors*; what stands under them becomes *Why: …* on every lesson of this press, never a lesson
of its own. A heading can be a Jira heading or a paragraph that begins with the name and a colon (*Lessons:*); a
heading in another language is read when the English name stands in parentheses after it or on the other side of one
slash. Under a lesson heading every list item is a lesson; a section without a list makes every paragraph one. Any
other heading ends the section. At most 10 lessons are stored per press; a line proposed before is not proposed
again; a line that looks like a secret is not stored and the panel says so.

When nothing is stored the panel says which of three things to fix: *No lesson sections found in the description*
(add a heading from the list), *The description has the sections Lessonlock reads, but no lesson lines under them*
(write a line under it), or *The description has only a root cause section* (add a lesson heading). The components
of the proposals are the incident's components; an incident with none gets the note that each lesson needs one with
**Edit** before confirming.

### Write a lesson

Press **Write a lesson**, type one sentence into **Lesson**, press **Propose**. The panel answers *Lesson proposed.
Review and confirm it below.* The proposal gets one attestation check with the sentence as its title, and a required
label when the sentence names one (*label `rollback-plan`*). The same sentence written twice on the same work item is
refused as already written.

### Draft with Forge LLM

When the Jira administrator switched it on, an incident's panel shows **Draft with Forge LLM** next to **Propose
lessons from description**. It is shown but disabled, with the reason, when the project's privacy level is SEALED, a
daily limit is used up, or the administrator switched AI off for the site. Press it: the panel answers at once that the proposals appear within a minute, and you reload
the work item to see them. They have no proposer (*by Lessonlock, on a person's request*), so anyone who may edit the
incident confirms them, except the person who edited one last. If the project was set to SEALED, or the incident was
moved into a SEALED project, after you pressed, no call is made, no proposals appear, and the audit log has the
refusal. Every AI-drafted lesson carries one of three marks: **Found in the postmortem** with the
sentence it came from, **Not in the postmortem** (the model wrote it; check it against the incident before
confirming), or **Not checked against the postmortem** (there was no text to check against). The Lessonlock agent in
Rovo drafts from the same text and its lessons carry the same three marks, with one difference: a lesson the agent
saved names the person who asked as its proposer, so that person's **Confirm** is disabled as on any proposal of their
own (seen on a demo site on 2026-12-15). The README's *With Rovo* has that recipe.

### Confirm, edit, reject

A proposal is a card marked **Proposed · not verified** with its title, the lesson, *Components:*, its checks (*Attest:*
or *Rule:*), *Why:* when there is a rationale, and *Source:* with how it was proposed (*written by hand*, *from a
review*, *drafted through an MCP client*, …) and by whom. Nothing on it is a check yet.

- **Edit** opens *Edit proposed lesson*: **Title**, **Lesson**, **Components** (comma-separated Jira component names),
  **Check to attest**, **Required label**, **Required field** (a field of this site that must not be empty), **Required
  link** (a link type, and optionally the type of the work item at its other end). **Save**. If someone else saved an
  edit meanwhile, yours is refused and you reopen the form to see theirs. A proposal's check to attest starts as the
  lesson's own words; while it still is, it follows the **Lesson** as you rewrite it (*Follows the Lesson text until
  you edit this field.*), and once you edit the check it stays as you wrote it.
- **Confirm** turns the proposal into checks on every work item that shares a component with it. It needs at least
  one component and at least one check. The person who wrote the proposal as it stands does not confirm it: the one
  who edited it last, or, if nobody else edited it, the one who proposed it. Their card says *You edited this
  proposal last, so another person confirms it. You can still edit or reject it.* or *You proposed this lesson, so
  another person confirms it. You can still edit or reject it.* (a single-user site turns this off in the admin's
  settings). When someone else made the last edit of your proposal, you may confirm it. **Confirm** confirms the
  version on your screen: if someone saved an edit after your panel loaded, it is refused (*Someone edited this
  proposal after the panel showed it to you, so it was not confirmed. The panel now shows their version: read it, and
  confirm it if it is right.*) and the panel shows their version. A card that says *The last edit of this proposal is
  not in the audit log, so nobody can confirm it yet. Reload the panel in a moment; if this stays, edit and save it
  again.* needs a reload, or one more edit. A proposal with no proposer, drafted through MCP or Forge LLM, is
  confirmed by anyone who may edit the incident except the person who edited it last; one the Rovo agent saved has
  the person who asked as its proposer. The panel answers *Lesson confirmed. Knowledge versions now: payments-db v3.*
  and, when the lesson expires approvals of open work items, that those work items get a Lessonlock comment.
- **Reject** withdraws it; rejecting your own proposal is always allowed. A rejected card is not deleted: it stays on the
  incident marked *Rejected*, and the same sentence is not proposed again from that incident (the same words written by hand are
  refused as *This lesson was already written on this work item.*; other words, or another incident, are accepted).

Whoever may edit the incident may propose, edit and reject its lessons; confirming takes a person other than the one
who wrote the proposal as it stands, and retiring takes a project administrator.

### Replace or retire a confirmed lesson

A confirmed lesson never changes. On its card, on the incident it was learned from, **Replace…** opens *Replace a
confirmed lesson*: write the better wording and press **Propose replacement**. The check to attest follows the new
wording as in the edit form; a check someone wrote carries over as it is, and the form asks you to change it if the
new wording changes what has to be confirmed. The current lesson keeps applying until
someone confirms the replacement; its card says so (*Replaces "…" once confirmed; until then that lesson keeps
applying.*). Confirming the replacement retires the old lesson in the same step, raises the knowledge version, and
the new card shows *Previously: …* with the retired wording. **Retire**, for a person who administers the incident's
project (*Administer Projects*), removes a lesson's checks from every work item; it does not expire approvals, since
an approval given under the stricter rule still holds. For anyone else it is disabled with *Only a person who
administers this project (Administer Projects) can retire a lesson. You can still propose a replacement with
Replace.* Only one replacement can be proposed at a time.

### Link an existing lesson

When another incident teaches a lesson the team already confirmed, open that incident and press **Link an existing
lesson…**. The button is offered on an incident (or a work item lessons were learned from) when a confirmed lesson
shares a component with it. Choose the lesson, paste a sentence of *this* work item's description word for word, at
least 12 characters, into **Quote from this work item's description, word for word**, and press **Link**. A quote not
found in the description is refused.

What linking gives: provenance. The lesson now reads *Confirmed by 2 incidents: PAY-4, PAY-9* with both quotes, and
this incident's panel lists it under **Lessons this work item confirms**, read-only. What it does not give: while
lessons apply across the site (the default), the lesson's checks were already on every work item with that component,
so the panel says *Its checks and every approval stay as they are* and nothing else on screen changes. Only when the
administrator set lessons to apply in the incident's own project does a link move a lesson into a project where it did
not apply, and the panel then says *It applies in this project from now on*.

## The reason code and what you do

| Code | What you do |
|---|---|
| `NO_LESSONS` | Nothing. The gate lets the work item through. This is not an approval, and nothing says it is. |
| `CHECKS_OPEN` | Open the panel, find the rows marked **Open**: **Attest…** each attestation with evidence; set the label, field or link on the work item for each field rule; reload the work item. A field that is not available on the work item needs an administrator or a replaced lesson. |
| `APPROVAL_MISSING` | Ask someone who may approve to press **Approve**: not the assignee, unless the admin allows self-approval. |
| `KNOWLEDGE_CHANGED` | Do the checks of the lessons marked **New since approval**, then a reviewer presses **Approve again**. The earlier approval stays in the history: in the Jira comment, the audit log and the admin page's counts; the panel shows the one that stands. |
| `SCOPE_CHANGED` | The same, for the component added after the approval; or remove the component again if it was added by mistake. |
| `EVIDENCE_CHANGED` | A reviewer looks at the new evidence and presses **Approve again**. |
| `CLEARED` | Nothing. Move the work item; quote the stamp hash if anyone asks what was approved. |
| `OVERRIDDEN` | Nothing, once: the next gated transition goes through. The checks and the approval are unchanged, so the work item is not approved, and a pull request in Bitbucket stays blocked. |
| `CHECKS_UNVERIFIABLE` | Lessonlock could not read the work item. If the message says *Try again in a minute*, do that; if it says *Lessonlock cannot see … as an app*, press **Ask for access** in the panel or ask an administrator. No check and no approval helps here, and no override does either. |

## Blocked and you cannot clear it

A block that no check and no approval can clear in time, say a hotfix while a reviewer is away, is for a project
administrator, and only when the Jira administrator allowed overrides (off by default). Ask them. They see
**Override this block…** in the panel, write a reason of at least 10 characters, which is posted as their comment and
kept in the audit log, and press **Override once**. A project administrator who is the work item's assignee is not
offered the override unless the administrator allowed self-approval. The banner then reads **Passes once: a project admin overrode the
block** with `OVERRIDDEN`, and the approval section shows **Block overridden** with the reason. The next gated
transition goes through and uses it up; it lapses after 24 hours, or as soon as a lesson is confirmed for one of the
work item's components, and the project admin can take it back with **Revoke override**. It is not an approval:
nothing is marked done, and in Bitbucket the pull request stays blocked. A block that Lessonlock cannot read
(`CHECKS_UNVERIFIABLE`) cannot be overridden.

## Not verified live

Everything above was read from the panel's code; these parts were not seen on a live site when this guide was written,
and the records in `docs/design/core-loop.md` say so:

- In the right-hand column, its reload after a change of the work item's fields. For the panel it was seen on
  2026-12-11: it reloaded after an internal note in a Jira Service Management project (Jira's older view), and
  after nothing in Jira's newer view, which sends apps no change event at present. *Ready*, *Blocked*, *Expired*,
  *Passes once*, no word on an incident and the expanded view were seen (2026-12-10); the expanded view follows the
  panel's buttons, while the collapsed word keeps its old value until the entry is expanded or the page is reloaded.
- **Revoke approval** and **Send back…** under an admin-chosen Jira permission by a person without *Edit issues*.
  An editor without the chosen permission was seen on 2026-12-15: the buttons are disabled with the sentence above;
  the server's own refusal behind them is covered by unit tests only, and so is the send-back of such a person, which
  proposes no lesson.
- What this version changed, covered by unit tests: the card of a proposal whose last edit is not in the audit log,
  and a proposer confirming another person's edit. **Confirm** refused after an edit saved since the panel loaded,
  the last editor's note, a send-back ending an expired approval and the expiry comment at SEALED were seen on the
  development site on 2026-12-21, and **Retire** disabled for a person without *Administer Projects* on production
  4.6.0 the same day.
- An override lapsing after 24 hours (its revocation and its use by a transition were seen).
- The Rovo agent drafting from an incident's comments (drafting from the description was seen; the comments are
  covered by unit tests).
- **Not checked against the postmortem** on screen (the text is in the deployed panel; no lesson on the sites was in
  that state).
- The warning **Lessonlock cannot see this work item as an app** and **Ask for access** on screen: no work item on
  the sites was hidden from the app.
