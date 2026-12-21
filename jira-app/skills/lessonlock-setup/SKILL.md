---
name: lessonlock-setup
description: Set up Lessonlock for Jira after it has been installed, or diagnose a setup that is not working. Use when asked how to configure Lessonlock, what its admin settings mean, why its panel or its gate does not appear, what a judge or a new administrator has to do first, or who may do which step.
license: Apache-2.0
---

# Set up Lessonlock after installing it

Lessonlock turns a team's confirmed lessons from past incidents into required checks on every Jira work item that
shares a component with the lesson. A reviewer approves a work item once its checks pass; the approval is stamped
with each component's knowledge version and a short hash, and it expires when the team confirms a new lesson for one
of those components. A workflow validator blocks the release transition until the checks pass and the approval is
current. The administrator decides who may approve and override, and what each AI client may be told about a
project; every act and every refusal is in the audit log.

This skill is the order of setting it up and the sign that each step worked. You have no tools here: every step
below is pressed by a person. Say who does what, and never report a step as done because you suggested it.

## Who does what

Only a person can accept the installation, add the gate rule to a workflow, confirm a lesson, attest a check,
approve or send back a work item, override a block, or change an admin setting. An AI client — through Lessonlock's
MCP tools, outside this skill — can read a work item's status, read an incident's postmortem where the AI access
settings allow it, and store drafted lessons as proposals. Nothing an AI client does becomes a check.

## The order, with the sign it worked

1. **Install.** The link is in the repository's README. The installation page itself lists the permissions, before
   *Get app*: *View Jira issue data*, *Create and manage issues* and *Personal data reporting API*. Its site picker
   lists only the sites where the account signed in to that page is an administrator; if the site is missing, the
   person opens the link in a private window with the account that administers the site.
   **Sign:** "Installation successful", then the admin page opens. Before the install finishes its short address is a
   plain Jira 404; for about a minute after it, the page says *Lessonlock could not load* while the database is
   created. Both are normal.
2. **Find the admin page.** It lives in Atlassian Administration, not in Jira's menus: *Jira Settings* (⚙) →
   *Marketplace apps* → the banner *App management has moved* → *Take me there* → *Connected apps* → *Lessonlock for
   Jira* → *View app details* → *Connections* → the row *Jira* → ⋯ → *Get Started*, or the page's own address
   (README step 2).
   **Sign:** a checklist with a *Refresh the checklist* button.
3. **A company-managed project with a component.** *Space settings* (older sites: *Project settings*) →
   *Components* → create one, for example `payments-db`.
   **Sign:** the component is in the list and in the component picker on the admin page's *Get started* tab. **No
   Components section at all** means the project is team-managed, which has no components; Lessonlock cannot scope
   lessons there, so a company-managed project is needed. On a site with only Jira Service Management, the first
   software space asks the person to accept the Atlassian Customer Agreement to add Jira Software, then sets up a
   team-managed first project in about two to three minutes; accepting the agreement is theirs.
4. **The gate in the workflow**, by hand — Jira offers an app no API for this. *Space settings* → *Workflows* → edit
   the workflow → *Text* view → the transition that ships a change → *Rules* → *Validate details* → **+** →
   *Lessonlock gate* → *Select* → *Add* → *Update workflow*. The editor opens in *Diagram* view, and *Update
   workflow* is the button itself, not the arrow beside it (*Save as new workflow*).
   **Sign:** the rule is listed under that transition. Later, the admin page's *Where the gate has been seen* moves
   the project from *Not observed yet* to *Gate seen* the first time the gate runs. Neither the app nor you can read
   which workflows carry the rule; the app reports only what it has seen.
5. **The settings worth deciding first** (admin page → *Settings*). Ask; do not choose for the person. Each change
   shows a notice and writes an entry in the *Audit log* tab, which is the sign it took effect.
   - *Allow one person to confirm their own proposals and approve their own work items (single-user sites)* — off by
     default. Alone on a site, the first half is what lets someone confirm a lesson they proposed.
   - *Who may approve and send back* — anyone who may edit the work item (default), or holders of one Jira
     permission on it.
   - *Lessons apply* — across the site (default), or only in the project of the incident a lesson came from.
   - *Apply the gate to sub-tasks* — on by default.
   - *Allow project admins to override a block* — off by default.
   - *Detect transitions that bypass the gate* — off by default; while off it only counts status changes, and the
     page shows that count so the cost can be judged first.
   - *Privacy level per project* and the *AI access* table — what each kind of AI client may be told. Defaults: a
     client outside Atlassian gets the full status at OPEN, the reason code and counts at FILTERED, nothing at
     SEALED.
   - *Draft lessons with Atlassian-hosted Claude (Forge LLM)* — off by default; the one model the app calls itself,
     on Atlassian's platform, each call billed to the app's developer and never made for a SEALED project.
   - *AI assistants may use Lessonlock* and *AI requests per day for this site* — the main switch and the daily cap.
6. **Sample data**, to have something to look at: admin page → *Get started* → choose the project and the component →
   *Load sample data*.
   **Sign:** an incident with a short postmortem and a change, both labelled `lessonlock-sample`. No lessons are
   written — proposing and confirming them is the person's part.
7. **The panel.** Jira shows an app's panel only where someone put it: on the work item, the apps icon under the
   title — the unlabelled one whose tooltip reads *View app actions*; two or three icons sit there depending on the
   site, so go by the tooltip — → *Lessonlock*. The panel then appears
   at the bottom of the work item. A Jira administrator can give it to the whole project from the panel's ⋯ menu →
   *Show for all work items*.
   **Sign:** nothing is announced; the menu now offers *Hide from all work items*.
8. **The first lesson and the first block.** On the incident, *Propose lessons from description* (rules, no AI), then
   another person presses *Confirm*.
   **Sign:** the panel reports the knowledge version, for example `payments-db v2`, and the change that shares the
   component now lists open checks and refuses its release transition with `CHECKS_OPEN`. Clearing it is the same
   person's work: *Attest…* each attestation with evidence they type, set whatever a field rule names, then
   *Approve*.

## Diagnosis by symptom

- **No Lessonlock panel on a work item:** nobody added it (step 7). If the panel is not offered at all, an
  organization data security policy can block apps in a project — Atlassian Administration → *Security* → *Data
  protection* → *Data security policy*. There Jira itself refuses a gated transition (*the app that provided validator
  "Lessonlock gate" is not allowed to access this project*); the gate is not asked, and only an organization admin
  can change it.
- **A transition passes when it should not:** the workflow has no *Lessonlock gate* on that transition (step 4), or
  no confirmed lesson shares a component with the work item (`NO_LESSONS` is the honest answer then).
- **`CHECKS_UNVERIFIABLE` with *cannot see … as an app*:** Jira refuses the app's own read of that work item. The
  message names what to check — the project's permission scheme and the work item's security level — and says that
  a data security policy is not the cause; a person who may edit the work item can send the request for access from
  the panel.
- **The panel still says `CLEARED` after a field changed in Jira:** it reads the work item when it opens and after
  its own buttons. Reload the work item; the gate evaluates live either way.
- **An AI client is refused:** *AI assistants are disabled by the Jira administrator* (the main switch or that kind
  of client, off), the daily cap used up until 00:00 UTC, or the project's AI access not granting that client what it
  asked for. Only an administrator can change any of these.
- **A person cannot confirm a lesson:** the person who wrote the proposal as it stands does not confirm it — the one
  who edited it last or, if nobody else edited it, the one who proposed it. Another person confirms it (after B edits
  A's proposal, A may), or an administrator allows self-confirmation on a single-user site. If the panel says the
  last edit is not in the audit log, edit and save the proposal again.
- **A person cannot retire a lesson:** only a person who administers the incident's project (*Administer Projects*)
  retires one. Anyone who may edit the incident can propose a replacement with *Replace…*; another person confirms
  it, and that retires the old lesson.

## Rules

- Never say a step is done because it was suggested; name the sign and ask what the person sees.
- Never offer to confirm, attest, approve or change a setting yourself: there is no tool for it, by design.
- `NO_LESSONS` means no lesson applies, not that a change is good.
- The privacy level is this app's setting, per project, on its admin page — not Jira's issue security level and not
  Jira's data classification.
- Nothing the app asks for leaves Atlassian. The one model it calls itself runs on Atlassian's platform, is off by
  default and is never used for a SEALED project.
