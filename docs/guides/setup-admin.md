# Set Lessonlock up, as the Jira administrator

The app is installed ([install.md](install.md)) and its admin page is open. This page takes you through what to
decide and in which order, with **the sign each step worked** on your own screen. Nothing here is urgent: every
setting has a default, and the defaults are the cautious ones.

Keep the admin page's **Get started** tab open — it is the same checklist, with a **Refresh the checklist** button
to press after each step.

## 1. A component to hang lessons on

Lessonlock scopes a lesson by Jira **component**, so a project needs at least one.

Open the project → the **⋯** menu next to its name → **Space settings** (older sites call it
*Project settings*) → **Components** → create one, for example `payments-db`.

**The sign it worked:** the component is in that list, and the admin page's *Get started* tab offers it in the
component picker once you choose the project there — again, if it was already chosen: **Refresh the checklist** does
not reload the component list.

**No Components section at all?** The project is team-managed, and team-managed projects have none — the picker
marks such a project *(KAN) — team-managed*, and the foot of the **⋯** menu reads *Software space · Team-managed*.
Make a company-managed project instead: sidebar **Spaces** → **+** (*Create space*) → *Software development* →
*Kanban* → **Use template** (**Try this template** on some sites) → *How your space is managed:* **Company-managed**.
On a site that has only Jira Service Management, the first software template asks you to accept the Atlassian
Customer Agreement to add Jira Software and sets up a team-managed first project of its own, in about two to three
minutes (seen on 2026-12-21); wait for it, then create the company-managed space.

**Name components so that the same name means the same thing.** By default a lesson applies to every work item with
that component name anywhere on the site, and the knowledge version of `backend` is one counter for the whole site.
Renaming a component in Jira detaches it from its lessons — the gate then answers `NO_LESSONS`, truthfully and
silently, which is the one way checks stop applying without anyone deciding so.

## 2. The gate in the workflow — the step only you can take

Jira gives an app no way to add a workflow rule, and no way to read where one is attached. So this is by hand, and
afterwards the app can only report where it has *seen* its gate run.

**Space settings** → **Workflows** → edit the workflow → **Text** view (the editor opens in *Diagram* view) → the
transition that ships a change → **Rules** → **Validate details** → **+** → **Lessonlock gate** → **Select** → **Add**
→ **Update workflow** (the button itself, not the arrow beside it, whose only entry is *Save as new workflow*).

- In the default *Software Simplified Workflow* that transition is **Done**; in your own workflow pick the last
  transition before the change is live (*Ready for release*, *Deploy*, …).
- Add it in **every** workflow whose work items should be checked: a work item type mapped to another workflow is not
  gated, and a workflow shared by several projects gates all of them.
- Other validators on the same transition — Jira's own, ScriptRunner, other apps — are evaluated together, and the
  dialog lists every one that fails. Lessonlock's messages are the ones that begin with `Lessonlock:` and a reason
  code. On a transition without a screen, as in the default workflow, Jira shows the refusal as a notice *Transition
  failed* at the bottom left of the page; it may cut a long message short, and the panel's banner has it whole (seen
  on a demo site on 2026-12-15).

**The sign it worked:** the rule is listed under that transition in the editor. Then, the first time anybody moves a
work item through it, the admin page's *Where the gate has been seen* moves that project from **Not observed yet**
to **Gate seen**, with the transition named.

**Until then,** Lessonlock advises and blocks nothing: the panel shows the checks and says they are advice only,
approvals and the expiry comment work, and nothing stops a transition. That is a deliberate way to start — install
it, live with it, add the gate when the team is ready to be held to what it confirmed (README, *Install now, gate
later*).

## 3. The settings, in the order they matter

Admin page → **Settings**. Every change shows a notice on the page **and** writes an entry in the **Audit log**
tab — that pair is the sign it took effect. Defaults are in brackets.

Two of the three groups below are the rules a team will ask about first, and the ones that set Lessonlock apart after
the expiry of approvals: **who may do what** on a lesson or a change, and **what AI clients may be told**. Each starts
at its cautious value, and each act it allows or refuses is in the audit log; the README maps both on one page
([*Who may do what, and what AI may be told*](../../README.md#who-may-do-what-and-what-ai-may-be-told)), and
[running it afterwards](operate-admin.md#who-may-do-what-and-what-ai-may-be-told) has a section on each setting.

### Who may do what

- **Allow one person to confirm their own proposals and approve their own work items (single-user sites)** [off].
  Normally the person who wrote a proposal as it stands (its last editor, or its proposer if nobody else edited it)
  does not confirm it, and the assignee does not approve their own change.
  Alone on a site you need the first half; the second only matters for a work item assigned to you. A lesson the
  Rovo agent saved counts as proposed by the person who asked it; a draft through an MCP client names no proposer.
  The switch does not open **Retire**: only a person with *Administer Projects* on the incident's project retires a
  lesson.
- **Who may approve and send back** [*Anyone who may edit the work item*]. The same people may revoke an approval.
  The choice applies as soon as it is selected; there is no Save button.
  The alternative is the holders of one Jira permission on it — *Resolve issues*, *Close issues*, *Transition issues*
  or *Administer projects* — so your permission scheme decides who the reviewers are. Attesting checks and proposing
  or confirming lessons still need permission to edit, and so does the lesson a send-back proposes: a reviewer
  without it sends the work item back with no lesson.
- **Allow project admins to override a block** [off]. On, a project administrator can let one work item through one
  gated transition with a written reason: 24 hours, used up by the first transition it lets through, and void as soon
  as a lesson is confirmed for one of that work item's components. A project administrator who is the assignee does
  not override their own work item unless self-approval is allowed. It is recorded as `OVERRIDDEN`, posted as their
  own comment, and a pull request stays blocked.

### What the gate covers

- **Lessons apply** [*Across the site (default)*]. The other choice is *Only in the project of the incident they came
  from*, for teams that share component names but not their lessons. A lesson reaches another project then only when
  somebody links an incident of that project to it.
- **Apply the gate to sub-tasks** [on]. Off, a sub-task gets no applicable lessons whatever its components, and says
  so in its panel.
- **What counts as an incident** [the words *incident*, *postmortem*, *post-mortem*, *post-incident* in the type or a
  label]. You can list your own work item types and labels instead. This decides where the panel offers to propose
  lessons — never what the gate checks.
- **Detect transitions that bypass the gate** [off]. While off, the app only counts status changes on the site and
  shows that count, so you can judge the cost before switching it on: it is one function invocation per status
  change. On, a status change into a status of the *Done* category of a work item that lessons apply to, with no run
  of the gate on that transition within a minute, is recorded as **Bypassed**; other status changes are only counted. It blocks nothing after the fact, and it receives no event at all for a work item
  under an issue security level that leaves out the app's role.

### What AI clients may be told

- **Privacy level per project** [*Projects without a level*: `FILTERED`]. `OPEN`, `FILTERED` or `SEALED` per project.
  This is Lessonlock's own setting — not Jira's issue security level and not Jira's data classification.
- **AI access** — a table of what each kind of client gets at each level, adjustable per project without changing the
  level. Out of the box: the Lessonlock agent in Rovo gets the full status and the incident text at `OPEN` and
  `FILTERED` and the reason code only at `SEALED`; clients outside Atlassian get everything at `OPEN`, the code and
  counts at `FILTERED`, nothing at `SEALED`; the two rows for models inside your organisation and on a user's machine
  follow the external row until you give them levels of their own, and they answer only requests signed by a gateway
  you registered.
- **AI assistants may use Lessonlock** [on] and **AI requests per day for this site** [no limit]. The main switch and
  a daily cap on requests to Lessonlock (not on money or Rovo credits); a refusal names no work item and no data,
  only that the administrator switched AI off or that the daily limit is used up, and is audited.
- **Draft lessons with Atlassian-hosted Claude (Forge LLM)** [off] and **Forge LLM calls per day for this site**
  [20]. This is the one model the app calls itself, on Atlassian's platform, for `OPEN` and `FILTERED` projects and
  never for `SEALED`. Each call is billed to the **developer of this app**, not to your organisation and not in Rovo
  credits; each call and each refusal is in the audit log with the tokens it used. Leave it off unless you want it.
- **Local AI gateways** — register a gateway by its **public** key to have its signed requests answered as a model
  inside your organisation or on a user's machine. A model or route a client merely *declares* changes nothing, and
  a valid signature proves that the request passed through a gateway you registered, not where the model runs.
- Two switches are Atlassian's, not on this page. MCP clients reach the app only after Atlassian Administration →
  **Connected apps** → *Lessonlock for Jira* → **View app details** → **Details** → *Tools: Expose tools to
  MCP-compatible apps* → **Enable tools** (off on a new installation). *Propose as Lessonlock lesson* appears in
  Confluence only after **View app details** → **Connections** → the row *Confluence* → **Connect**.

Once these are set, your own AI assistant can **read the result back** rather than ask you: the action
`get-lessonlock-setup-status` returns what the site is set up with and what is still missing, and Lessonlock answers
it only to a Jira administrator (anyone else gets `NOT_ADMIN`). It changes nothing — every setting on this page is
changed by a person — and it needs both the Rovo row and the external row of the **AI access** table switched on,
because the app cannot tell the Rovo agent from an MCP client; it also takes one slot of the daily AI limit. The
guide for such an assistant is [guide-for-ai-assistants.md](../guide-for-ai-assistants.md).

**The sign for all of these:** the notice on the page, and the matching entry in the audit log. If a stored AI
setting cannot be read, the page says so in red and every AI request is refused until you set it again — the app does
not guess a default. A stored *Who may approve* that cannot be read falls back to the strictest choice (*Administer
projects*), and an incident rule that cannot be read to the default words, each with a warning on the page.

## 4. Something to look at: sample data

Admin page → **Get started** → choose the project and the component → **Load sample data**.

**The sign it worked:** two work items, an incident with a short postmortem and a change, both labelled
`lessonlock-sample`. The button is always offered; pressing it for a project that already has its samples returns
those rather than making more, and the page lists any it finds elsewhere on the site.

No lessons are written. Proposing and confirming them is the part a person does, and it is where the app starts
being itself.

## 5. The panel, where people will use it

Jira shows an app's panel only where somebody has put it.

On a work item: the apps icon under the title — the unlabelled one whose tooltip reads *View app actions*; there are
two or three icons there depending on the site, so go by the tooltip — → **Lessonlock**. The panel appears at the
**bottom** of the work item, below the fields and above
*Activity*.

To give it to a whole project at once, open the panel's own **⋯** menu → **Show for all work items**. You can do
this because you are a Jira administrator; others do not see the item.

**The sign it worked:** nothing is announced. The sign is that the same menu now offers **Hide from all work items**.
Switching it on in one project does not switch it on in another.

## 6. Then hand it over

What is left belongs to the team, not to you: propose lessons from an incident's postmortem, confirm them (somebody
other than the person who wrote the proposal as it stands), attest the checks with evidence, approve, and watch an
approval expire when the next lesson is confirmed. Their guide is [operate-user.md](operate-user.md), the README's
*Try it in ten minutes* walks it through on the sample data, and [guide-for-ai-assistants.md](../guide-for-ai-assistants.md)
is the same ground for an AI assistant helping someone. Your own work from here on — what each tab shows, what to watch, and what to do when
the gate blocks for a reason that is not a check — is [operate-admin.md](operate-admin.md).

Two things to tell the team:

- **An approval is a statement about what was known.** Confirming a new lesson for a component expires the approvals
  stamped at an older version of it; the expired approval stays in the history with its stamp hash.
- **The audit log and the exports are there** (admin page → *Audit log* → **Export**): the log of the last 7, 30, 90
  or 365 days as CSV, or the lessons as JSON, with roles instead of account IDs.

## If something is wrong

| What you see | What it means | What to do |
|---|---|---|
| A transition passes when it should not | that workflow has no *Lessonlock gate* on that transition, or no confirmed lesson shares a component with the work item | check the editor; `NO_LESSONS` in the panel means the second |
| *Where the gate has been seen* says **Gate not seen** for a project people work in | Lessonlock is used there but its gate has never run, or people kept approving for more than seven days after it last ran | add the gate to that project's workflow, or check it is still there |
| Both coverage tables look empty on a site that has been using the app | they start empty on the version that added them | they fill from the next gated transition onwards |
| `CHECKS_UNVERIFIABLE` and *Lessonlock cannot see … as an app* | Jira refuses the app's own read of that work item | the message names what to check: the project's permission scheme and the work item's security level; a data security policy is not this case (next row) |
| No Lessonlock panel and no apps icon, and a gated transition fails with *the app that provided validator "Lessonlock gate" is not allowed to access this project* | a data security policy blocks apps in that project; Jira answers there, not the gate | an organization admin: Atlassian Administration → **Security** → **Data protection** → **Data security policy** |
| The panel still says **CLEARED** after you changed a field in Jira | it reads the work item when it opens, after its own buttons and when Jira reports a change, which Jira's newer work item view (`/jira/browse/…`) does not do at present | reload the work item; the gate evaluates live either way |
| An AI client reports it is refused | the main switch, that client's row, the project's adjustment, or the daily cap | the *AI usage* tab groups refusals by reason |
