# Fitting Lessonlock into an existing Jira and Bitbucket

Status: review, 2026-11-09. Question: how does Lessonlock behave in a company whose Atlassian products are already
configured for its own way of working: several workflows, other apps' validators, components used differently or not
at all, Jira Service Management, strict permission schemes, issue security, Automation rules, Atlassian Guard, several
sites, an existing Bitbucket setup. For each situation: what happens today (code read on 2026-11-09), the risk for a
judge (**J**) and for a real company (**C**), and a proposal with its version kind (**minor** keeps the frozen scopes
and Runs on Atlassian; **major** needs a new scope) and its timing (**before the feature freeze of 2026-12-10**, or
**after the judging ends on 2027-02-03**).

The review below is left as written on 2026-11-09, proposals included. What was built from it is summarised at the end
("What was built"); what was checked live is in the dated sections headed "Checked on the development site", with the
sources read for the platform facts, dated.

Already covered elsewhere and not repeated: the validator after uninstall and reinstall
([platform facts](../public-guide.md#platform-facts-worth-knowing-before-you-change-something)), team-managed projects (`docs/spikes/07-team-managed.md`), fields set on the transition screen and the
fields Jira does not pass (`docs/design/core-loop.md`, README "Limitations"), data security policies that block apps
(README), the Automation template (`docs/automation/README.md`).

## 1. Workflows

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| A project has several workflows (one per work item type) or one workflow per project in a shared scheme. | The gate is a rule on one transition of one workflow. A work item type mapped to another workflow has no gate, whatever its components; its transitions pass silently. The app cannot see where the gate is attached: reading workflow rules needs *Administer Jira* and the scope `manage:jira-project` (Jira REST, read 2026-11-09), which the app does not have. | J: the sample change is a Task on the default workflow, so the walkthrough holds. C: a Bug or a Change with its own workflow bypasses the gate, and nobody is told. | README: "add the gate to every workflow whose transition ships a change; a work item type on another workflow is not gated" (text, before the freeze). Reading which workflows carry the rule needs `manage:jira-project`: **major, after the judging**. Until then, **observed coverage** (decision S7, built 2026-11-09): the gate records every run (project, transition, outcome), the admin page shows *Where the gate has been seen* per project and warns where Lessonlock is used but the gate never ran; nothing observed is "not measured", never "covered". |
| Other validators on the same transition (ScriptRunner, Jira Misc Workflow Extensions, ChangeGuard, Jira's own). | **Checked live 2026-11-09** (development site, JSM project LJC, the new transition dialog): with Jira's own *Validate a field* (Description not empty) added first and the Lessonlock gate second on the transition *Pending*, the dialog showed **both** messages at once, the built-in one and `Lessonlock: CHECKS_OPEN …`, so the gate ran and was reported although an earlier validator had failed. The 2021 behaviour "first failure only" (JRACLOUD-71672, closed *Won't Fix*) does not hold in the new transition dialog; the order of the rules stays the order they were added. | J: none. C: low: a team sees every validator's complaint together; each Lessonlock message starts with `Lessonlock:` and a reason code, so it is told apart from the others. | Nothing to build. README: one sentence that Lessonlock's messages are the ones starting with `Lessonlock:` when several validators complain (text, before the freeze). |
| Conditions and post functions on the same transition. | Order is conditions → validators → post functions (Atlassian, *Configure advanced issue workflows*). A condition that hides the transition hides the gate with it. A post function that sets the resolution, assigns, or fires an event runs only after the gate passed. A post function that transitions the work item again (JMWE, Automation) runs the next transition's own rules; if the gate is there too, it is evaluated again, live. | None beyond what Jira does. | Nothing. |
| A transition screen. | Handled: the gate reads the work item as the transition leaves it (`modifiedFields`); Summary, Due date, Environment, JSM's Affected services and Approver groups are not passed by Jira (README "Limitations"). | Known. | Nothing new. |
| "Done" is reached through a post function that sets the resolution, or through several Done-category statuses (Released, Closed). | The gate does not look at resolutions or status categories; it blocks the transition it is attached to. The expiry notice skips work items whose status category is *done* (`core/notice.js`), so a work item in *Released* (done category) gets no comment, while one in *Deploying* (in-progress category, past the gate) does. | C: an approval of a change that already shipped "expires" with a comment, because the gated transition was not the last one. Noise, not a wrong block: the gate never re-checks a transition the work item already took. | Minor, cheap: the gate already knows `transition.to`; record on a `CLEARED` pass the status the work item was let through to, and let the expiry job skip work items that passed the gate after their approval and have not come back before it. **After the judging** (it needs a table and a careful rule); until then a README sentence: "Expiry comments go to open work items; put the gate on the last transition before release, or expect a notice on work items past it." |
| One workflow shared by many projects; a change of workflow scheme; drafts and publishing. | Adding the gate to a shared workflow gates every project on it (Jira warns about the projects a published draft touches). Moving a project to a scheme without the gate removes the gate silently; the app cannot notice (same scope as above). Editing an active workflow makes a draft; the gate works once the draft is published. | C: a project gated by accident (it shares component names: see section 2), or a project that lost its gate without anyone knowing. | README: "the gate lives in the workflow, not in the project; check it after a scheme change" (text, before the freeze). Coverage line: major, after the judging. |
| The release transition is called differently everywhere (Deploy, Ship, Ready for release, Done). | The README names "the transition to Done" because the default workflow has no other. The gate works on any transition. | J: a judge with a richer template may put the gate on the wrong transition and see it block too early or never. | README wording: "the transition that ships a change: in the default Kanban workflow that is **Done**; in your own workflow pick the last transition before the change is live (Ready for release, Deploy, …)". Text, before the freeze. |
| Jira Automation's own *Transition work item* action, bulk transitions, REST transitions. | All go through the validator; a refused transition fails with the gate's message in the rule's audit log or the REST error body. Automation's actor is the rule actor, not the person; the message still names the work item and the reason. | C: an Automation rule that moves work to Done at a schedule fails on gated items and keeps failing; a bulk transition of many items evaluates one by one and reports each refusal. | README sentence under Automation: rules that transition gated work items are refused like people are. Text, before the freeze. Not verified: a bulk transition of hundreds of items against the Forge SQL per-minute budget (section 9). |

## 2. The scope key: components

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| The company does not use Jira components (labels, a Team or Service field, epics instead). | Lessons apply through component names only (`core/components.js`, rule 4 of the core loop). Without components nothing applies, every transition passes with `NO_LESSONS`, the panel says "Lessons apply through components, and this work item has none." | J: covered by the README (a component is step 3). C: a team that groups work by a custom field cannot use Lessonlock without adding components to its work items. | Decided 2026-11-07 (spike 07, option C deferred as **C1**): labels as a second scope key, minor, after the judging. A custom field as scope key is the same work plus a picker; same timing. Nothing before the freeze beyond the README's reason ("lessons are scoped by Jira component"). |
| The same component name means different things in different projects (every project has a `backend`, an `api`, a `database`). | Names are compared after normalisation across the whole site, by design, so an incident in OPS can protect a change in PAY. The flip side: a lesson for `backend` learned in one team applies to every project with a `backend` component, and the knowledge version of `backend` is one site-wide counter. | J: the walkthrough uses one project. C: **high**. Big sites reuse generic names; a lesson from one team blocks another team's unrelated change, and the other team cannot see why it should attest to it. | **Decision needed.** Minor options, in rising cost: (a) README warning and a panel line "applies through `backend`, learned in OPS-12" (already shown as the source); (b) an admin setting "lessons apply: across the site (default) / only in the project the incident belongs to", read in `applicableLessons` and the expiry job; (c) per-lesson "applies in projects …" in the lesson form. (b) is about a day with tests and fits **before the freeze**; (c) after the judging. |
| Compass components instead of Jira components. | Compass components "appear in the issue's Components field" (Atlassian, *Link Jira issues to components*, read 2026-11-09); a site admin may make them the default for new spaces. If the REST `components` field carries them with their names, Lessonlock works unchanged, and Compass names are catalogued once per site, which suits the cross-project scope. Not verified: the field's shape for a Compass-backed project. | J: a judge whose site defaults to Compass components may not find *Project settings → Components* as the README describes it. C: unknown shape. | A live check on a site with Compass connected (none of the test sites has Compass). README: "Compass components are expected to work through the same field; not yet verified" (text, before the freeze). |
| Archived components. | Jira Cloud has no archive flag for components (a request exists, JSWCLOUD-20833); the Marketplace offers apps that fake it by renaming to `[Archived] …`. A renamed component detaches from its lessons (README "Limitations"). | C: an app-style archive renames the component and silently detaches its lessons, which keep applying to nothing. | Nothing to build. README: note that renaming detaches (already there). Component IDs as a second key: after the judging, if ever (IDs differ per project, which is why names were chosen). |
| Component leads and default assignees. | Not used. The reviewer is any editor who is not the assignee (section 4). | C: a company that already names an owner per component would expect that person to be the reviewer. | After the judging: an option "the component lead may approve" (the lead is in `GET /project/{id}/components`, `read:jira-work`, already called by the admin page). Minor. |
| A work item with many components; components added on the transition screen. | Handled: all components count, and components set on the screen too (`applyTransition`); `SCOPE_CHANGED` when a component with lessons is added after the approval. | Known. | Nothing. |

## 3. Work item types and hierarchy

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| What counts as an incident: JSM *Incident*, *Post-incident review*, a `postmortem` label, a Bug used as an incident. | By default a type or label containing *incident*, *postmortem*, *post-mortem* or *post-incident* (`core/incident.js`); an admin may list the site's types and labels instead (verified live 2026-11-08). JSM's *Incident* and *Post-incident review* match by default. A Bug is not an incident unless listed. The classification decides the panel's emphasis and the AI drafting actions' note only; **Propose lessons from description** and **Write a lesson** are offered on every work item. | J: none. C: a team whose incidents are Bugs with a `sev1` label lists them once. | Nothing to build. README already says where to set it. |
| Sub-tasks. | Sub-tasks are work items with their own components (if the field is on their screens) and their own transitions. The gate does not know a sub-task from its parent: a sub-task with a gated component needs its own attestations and its own approval, and a sub-task without components passes with `NO_LESSONS` while its parent is blocked. | C: a story split into five sub-tasks on the same component needs five approvals, or none if the sub-tasks carry no components. Surprising either way. | **Decision needed.** Minor, cheap: an admin setting "The gate applies to sub-tasks: yes (default today) / no" using `issuetype.subtask` from the work item read (`src/jira.js` reads `issuetype` already). Possible **before the freeze**; the default stays as it is. A sub-task that inherits its parent's approval is more (after the judging). |
| Epics, Advanced Roadmaps hierarchy (initiatives). | Components do not flow down the hierarchy. An epic with a gated component is gated on its own transition; its children are judged on their own fields. | C: a company that puts components on epics only has nothing on the stories, so nothing is gated where the work is. | Nothing to build; README sentence "components on the work item that takes the gated transition count, not the parent's" (text). Inheriting the parent's components: after the judging, if asked. |
| Jira Service Management: company-managed service projects, agents, customers. | The issue panel module works in JSM (Forge reference, updated 2026-10-09). The validator module is for company-managed projects, which JSM projects are; the Forge workflow module is **not available to unlicensed users** (JSM customers), who cannot invoke the function (Atlassian, *Access to Forge apps for unlicensed JSM users*; ECO-1662; community 2025-09). The Lessonlock gate belongs on an agent's transition (Implementing, Deploy), never on a transition a customer triggers in the portal. Sample data in a JSM project creates a JSM *Incident* (type named like an incident) and a Task. **Not verified live** on a service project. | J: a judge who tests in a JSM project is off the README path. C: medium; JSM change management is where many incident→change teams live. | A live check in a throwaway JSM project on the development site. README: "JSM: put the gate on an agent transition of the change workflow, not on a customer-facing one" (text, before the freeze). |
| JSM change requests with their own approvals, CAB, risk assessment. | Independent of Lessonlock: JSM approvals belong to statuses, Lessonlock's approval to the work item's components and knowledge. Both can be required: the JSM approval step first, the Lessonlock gate on the transition out of *Awaiting implementation*. A field rule can already require *Approvers* to be filled (a people field). | C: two "approvals" in one workflow confuse; the panel's **Approve** is not the JSM approval. | README wording in the JSM paragraph: "Lessonlock's approval is a review of the checks, not a JSM approval; use both or either." Text, before the freeze. Reading the JSM approval status itself: after the judging (JSM API, scope). |

## 4. Permissions and roles

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| A custom permission scheme that does not grant the app role `atlassian-addons-project-access` *Browse projects* or *Add comments*. | The gate reads the work item **as the app** (validators carry no user). With no *Browse projects* for the app role, the read returns 403 or 404, `readItem` returns `null`, and the gate blocks **every** transition it is on with `CHECKS_UNVERIFIABLE … Try again in a minute` (`src/gate.js`). The panel, which reads as the user, looks normal. Without *Add comments* the expiry comment fails and the job retries three times, then gives up; the gate is unaffected. Jira adds the role to every permission on install and re-adds it on upgrades (Atlassian KB, updated 2026-10-30; JRACLOUD-81601), so most sites are fine; a hardened scheme is not. | J: none (default scheme). C: **high and misleading**: a permanent block with a message that says "try again in a minute". | **Minor, before the freeze**: when the app's read of the work item returns 403/404 (not a thrown error), block with a message that names the cause: "Lessonlock cannot see this work item as an app: give the project role *atlassian-addons-project-access* Browse projects in the permission scheme, and add it to the work item's security level." Add the same warning to the panel (one `asApp` read, shown to editors only) so people see it before they try. |
| Issue security levels on the work item. | Same path: a security level whose members do not include the app role hides the work item from the app → `CHECKS_UNVERIFIABLE` on the gate, `NOT_READABLE` (skipped silently) in the expiry job. Community reports since 2021 that a Forge app sees secured issues once `atlassian-addons-project-access` is added to the level (and an app post-function vendor documents the same fix). The panel and the AI actions read as the user, so they show or hide the work item as Jira does (spike 02, question 7). | C: **high** for teams that use security levels on changes. Not verified live: the development site has no company-managed security scheme. | Same fix as above, plus a **live check** with a one-off security scheme on the development site (it changes project configuration). README "Fitting into an existing Jira": name both settings. |
| Who may attest, approve, send back, confirm. | Any person with *Edit issues* on the work item (`userCanEdit`); the reviewer must not be the assignee unless the self-approval switch is on; the person who proposed a lesson does not confirm it (decision O). No role, group or permission beyond that. | C: medium. Companies have reviewers who may transition but not edit (release managers), and editors who should not approve (every developer). "Anyone who can edit may approve" is weaker than their existing release process. | **Decision needed.** Minor, cheap, **before the freeze**: an admin setting "Who may approve: anyone who can edit the work item (default) / people with this Jira permission on it", choosing from a short list of permissions the scheme already assigns (*Resolve issues*, *Close issues*, *Transition issues*, *Administer projects*), checked with `GET /rest/api/3/mypermissions` as the user (`read:jira-work`, already used). Project roles by name would need `GET /project/{id}/role/{roleId}` as the user with *Administer projects*, which most reviewers lack: not this way. |
| JSM approvals and the *Approvers* field already in use. | Separate (section 3). A field rule can require *Approvers* to be filled. | — | README sentence (above). |
| *Administer projects* for the override (decision T). | Built 2026-11-09: an override needs *Administer projects* plus an admin switch, audited, one transition. | — | Consistent with this section; nothing to add. |
| Organization admin versus Jira administrator. | Installing the app and enabling MCP tools happens in Atlassian Administration (org or site admin). The Lessonlock admin page needs the Jira global permission *Administer Jira* (`userIsJiraAdmin`, checked on every resolver). An org admin who is not a Jira admin installs the app and cannot open its page. | J: a judge who makes a fresh site is both. C: low; usually one person is both, or grants it. | README step 2: "you need to be a Jira administrator (not only an organization admin)" (text). |
| Who sees the expiry comment. | Posted as the app, without a visibility restriction, so everyone who can see the work item sees it; it names no incident and no person. People who cannot see the work item see nothing. Notifications follow the project's notification scheme for *Issue commented*. | C: a mass expiry (one lesson, many approvals) sends one comment per approved open work item, up to 500, each firing the notification scheme (section 6). | Section 6. |

## 5. Fields and screens

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| Two custom fields with the same name (a *Rollback plan* text field in two field contexts, or a text and a paragraph one). | The lesson form offers fields by name and type (`name — type`), stores the field ID, and shows the name Jira gives (`core/fieldrule.js`). Two fields with the same name and type are two identical rows in the picker. | C: the admin picks the wrong one, the rule reports `FIELD_UNAVAILABLE` on work items that have the other field. The message does say "not available on this work item". | Minor, cheap, **before the freeze**: when two offered fields share name and type, append the field ID (`customfield_10042`) to both labels. |
| Field configurations and Jira's own required fields. | Independent. Jira enforces its required fields on its screens; Lessonlock's field rule reads the value on every evaluation. A field rule on a field that is already required by Jira is redundant but harmless. | — | Nothing. |
| A screen without *Labels*; a required label. | A label rule reads `labels` directly, not the edit metadata, so a work item whose edit screen lacks *Labels* still passes once a label is set some other way (bulk edit, REST, Automation), and stays `LABEL_MISSING` otherwise; the message sends people to add the label, which the screen does not let them do. | C: low; *Labels* is on nearly every screen. | Minor: treat *Labels* like other fields (`FIELD_UNAVAILABLE` when the edit metadata lacks it) so the message says why. **Before the freeze** if cheap; otherwise after. |
| A screen without *Linked issues*; the company's own link types. | Link rules offer the site's own link types by direction and read the links live (`core/linkrule.js`); links set on the transition screen count. A work item whose screens lack *Linked issues* can still be linked from the other side or from the link dialog. | Low. | Nothing. |
| Issue security: what the panel, the agent and MCP clients see. | Panel, Rovo actions and MCP tools read as the user, so a hidden work item is "not found or not visible" for all of them (spike 02, question 7; spike 05, question 4). The gate and the expiry job read as the app (section 4). The panel shows a linked work item's type only if the reader may see it, while the gate sees them all (README "Limitations"). | Known. | Section 4's fix covers the app side. |

## 6. Existing Automation and notifications

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| Rules that react to comments (*Work item commented*): notify Slack, reopen, assign, reply. | The expiry comment is a comment by the app user (display name *Lessonlock for Jira*), so every comment rule fires on it. Lessonlock's own template keys on the text `Lessonlock: KNOWLEDGE_CHANGED` and the author's display name (`{{comment.author.accountType}}` is empty in rules: `docs/automation/README.md`, checked 2026-11-09). Lessonlock posts at most one expiry comment per approval and none on done work items. A reviewer's send-back comment is posted as the reviewer. | C: medium. A rule that replies to every comment gets a comment from Lessonlock and replies; Lessonlock does not react to comments, so there is no loop with Lessonlock, but two such rules of the company's own can loop as they always could. A rule that reopens on comment reopens a done item? No: done items get no comment. | README under Automation: "the expiry comment fires your *commented* rules; exclude the author *Lessonlock for Jira* where that is unwanted" (text, before the freeze). |
| Notification schemes. | Each expiry comment is an *Issue commented* event: watchers, assignee and reporter get e-mails as the scheme says. One confirmation can expire up to 500 approvals (`MAX_CANDIDATES`), one comment each, within a minute or two. | C: a mass expiry on a popular component means hundreds of e-mails at once. The gate does not need the comment. | **Decision needed.** Minor, cheap, **before the freeze**: an admin switch "Comment on work items when an approval expires" (default on), and the count of notices skipped in the audit entry; the panel already shows the expiry. A per-component cap is not needed with the switch. |
| The label `lessonlock-expired` of the template against the company's labels. | The template's label is a suggestion; the README of the template says to change it. The template never removes it. | Low. | Nothing. |
| Automation limits. | From 2026-12-03 Jira Automation meters **steps**: Free 150 per subscription per month, Standard 400 and Premium 750 per user, Enterprise 1000 per user, pooled across the organisation; a trigger, a condition and an action are three steps; with extra usage off, flows stop at 100 % (Atlassian, *How is my usage calculated*, read 2026-11-09). The template is three or four steps per expiry. | C: a mass expiry spends a few hundred steps of the company's allowance; on Free (150 steps a month) the template alone can use the month. | README of the template: one sentence on the step cost (text, before the freeze). |

## 7. Data, Atlassian Guard, Rovo and MCP

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| Atlassian Guard data classification on projects and work items. | Lessonlock does not read classification levels. Its privacy level is its own setting per project, `FILTERED` by default. The classification endpoints (`/rest/api/3/classification-levels`, `/project/{id}/classification-level/default`) need only `read:jira-work` (Jira REST, read 2026-11-09). | C: an organisation that classifies projects *Restricted* expects AI clients to see nothing there, and has to repeat the decision in Lessonlock. | **Decision needed.** Minor, possible **before the freeze**: the admin page shows each project's default classification next to its privacy level and offers "Set privacy levels from classification" (a mapping the admin confirms, audited). Automatic following of classification changes: after the judging. |
| Rovo is not available (generic e-mail domain, Free site) or blocked for an app or a group by the org admin (Enterprise *Rovo access*). | `rovo.isEnabled()` is tenant-level (Forge bridge reference, updated 2026-03-23): the panel hides **Analyze in Rovo** when it is false; the agent is not listed; everything else works (spike 03). An Enterprise block per group may leave `isEnabled()` true for a blocked user; what the button does then is **not verified**. MCP tools work without Rovo (spike 05). | J: covered. C: low. | README: "Rovo optional" already. Nothing to build. |
| MCP tools switched off by the admin; the daily cap; AI controls. | Tools are exposed per installation by an org admin; off means the endpoint lists nothing; Lessonlock's own switches refuse with an audited reason (decision M). | None. | Nothing. |
| Several sites in one organisation; a sandbox site. | One Forge SQL database per installation (Forge SQL reference): lessons, approvals and settings do not cross sites. A sandbox copy of production does not carry "Marketplace apps and their data" (Atlassian, *What data is copied to sandboxes*, read 2026-11-09): workflows copied to the sandbox carry the gate rule, which is an *Unavailable rule* that blocks the transition until the production environment of the app is installed on the sandbox (the rule names the app and the environment, not the installation: checked 2026-11-07, see the [platform facts](../public-guide.md#platform-facts-worth-knowing-before-you-change-something)). | C: **medium**: a sandbox whose copied workflows block every gated transition until someone installs Lessonlock there, with empty lessons afterwards. | README "Fitting into an existing Jira": "install Lessonlock on the sandbox too, or remove the gate from the sandbox's workflows; lessons are not copied" (text, before the freeze). Import of the JSON export: after the judging. |
| Data residency. | Forge SQL is data-residency-enabled with the rest of Forge hosted storage (Forge data residency, updated 2026-09-28); the README's "under your site's data residency" holds. | None. | Nothing. |
| Data security policies that block apps in chosen projects. | Covered in the README: the panel is hidden and the app cannot read the project. Not verified: what the **gate** does in a blocked project (expected `CHECKS_UNVERIFIABLE`, since the app cannot read the work item). | C: a blocked project with the gate in its workflow cannot transition. | The section 4 message covers this case too ("Lessonlock cannot see this work item as an app"). A live check needs an org-level policy. *Measured 2026-12-09 on a production installation: the expectation was wrong. Jira refuses the gated transition itself (the app "is not allowed to access this project") and the gate is not asked, so that message is not shown there; `companion-key-false-positives.md`, the last section.* |

## 8. Bitbucket

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| Existing branch permissions and merge checks (minimum approvals, required builds, unresolved tasks). | The companion adds one custom merge check; on Free and Standard custom checks warn, on Premium an admin makes it *Required* (spike 04). *Merge with Lessonlock* merges as the app through REST, so Premium's "prevent a merge with unresolved merge checks" and required builds apply to the app's merge too: Bitbucket refuses and the dialog shows its message (`bitbucket-app/src/bitbucket.js`). **Not verified on Premium** (our workspaces are Free). | C: a Premium team sees the app's merge refused by their own checks; correct, but the dialog's wording was written for 401/403. | README "With Bitbucket": "your other merge checks and required builds still apply to *Merge with Lessonlock*" (text, before the freeze). A Premium live run: after the judging, if a workspace is available. |
| Branch restriction "merge access only the app" against an existing list of allowed mergers. | The restriction's list is replaced by the admin; keeping admins in it keeps a bypass (README step 6). | Low. | Nothing. |
| One repository serving several Jira projects; a monorepo. | Keys of any project are read from the branch, title, description and commits, each asked separately, at most 20 (`MAX_KEYS`); the pull request passes only when all pass. | C: a monorepo pull request naming 25 work items is *Not cleared* by design. | Nothing before the freeze; the cap is documented. |
| Branch names without a key; squash merges. | The companion reads the same places Bitbucket uses to link pull requests to Jira (branch name, title, commit messages: Atlassian, *Use Jira Cloud with Bitbucket*). No key → pass, or fail if the workspace option says so. | Low. | Nothing. |
| One workspace, two Jira sites. | The companion pairs with one Jira address per workspace. | C: low (rare). | After the judging, if asked. |

## 9. Operations

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| A site with thousands of work items and hundreds of components. | An evaluation is one or two Jira reads plus four indexed SQL reads (`lesson_components.component`, `lessons.state`, unique keys on attestations and clearances); 0.5–0.8 s measured. Lessons are read per component of the work item, not per site, so the site's size does not matter; the number of confirmed lessons on the work item's components does. The expiry job scans active clearances with `INSTR` over the stamp JSON (no index), newest first, capped at 500 candidates. Forge SQL per installation: 1 GiB in production, SELECT timeout 5 s, 150 DML requests a second, 62.5 s of query time per minute (Forge SQL limits, updated 2025-12-01). | C: low for evaluation. A **bulk transition** of hundreds of gated items in one go runs hundreds of evaluations within the same minute; the 62.5 s budget would make the last ones fail closed (`CHECKS_UNVERIFIABLE`). Not measured. | Nothing before the freeze. README: "a bulk transition through a gated transition is evaluated item by item; a refusal names the item". A measurement with a bulk transition of 100 items on the development site: cheap (it creates and moves work items); not made. |
| Uninstall → reinstall. | Covered (checked 2026-11-07: [platform facts](../public-guide.md#platform-facts-worth-knowing-before-you-change-something); README cleanup paragraph). | Known. | Nothing. |
| Upgrades with new scopes. | A new scope is a major version that every admin must consent to; scopes are frozen until the submission; the section 1 coverage feature is the first candidate after the judging. | — | — |
| Project created with shared configuration; a cloned work item. | A new project on a shared workflow scheme carries the gate; with no components it passes with `NO_LESSONS`; with reused component names it is gated at once (section 2). A cloned work item keeps components and labels (Atlassian, *Clone an issue*); Lessonlock's attestations and approvals are per work item ID, so a clone starts with none, which is right: it is a new change. | C: the shared-configuration surprise is section 2's. | Section 2. |
| Site import/export, cloud-to-cloud migration. | "Forge currently does not support site-to-site migrations" (Atlassian staff, 2026-07-01; FRGE-2195). The lessons export (JSON) and the audit export (CSV) exist; there is no import. | C: a company that moves sites keeps a file, not its lessons. | Import of the lessons JSON (proposals and confirmed lessons, with provenance): minor, **after the judging**. |
| Two environments of the same app on one site (development and production). | Each environment is its own installation with its own database; modules of a non-production environment carry a suffix. Whether Forge lets two environments of one app install on the same site was **not verified** and will not be tried on the judge's or the development site. | None for judges. | Nothing. |

## 10. Team-managed projects

| Situation | What happens today | Risk | Proposal |
|---|---|---|---|
| A judge creates a project with the defaults. | *How your space is managed* starts empty (spike 03, step 5), so there is no silent default; the README says company-managed and why. In a team-managed project the validator is not offered (the module's `projectTypes` default), the panel says the work item has no components, the admin page marks the project *team-managed* and keeps *Load sample data* disabled. | J: medium if the README is skimmed. C: team-managed teams cannot use Lessonlock (decided: C1 after the judging). | Nothing new before the freeze. C1 (labels as a second scope key) after the judging, as decided on 2026-11-07. |

## Checked on the development site (2026-11-09, read only)

Read through the REST API as the site's Jira administrator in the browser; nothing was changed.

- **Permission scheme of the sample project** (*Default software scheme*): every permission the gate and the notices
  need (*Browse projects*, *Edit issues*, *Add comments*, *Create issues*, *Link issues*) is granted to the project
  role `atlassian-addons-project-access` (role id 10003 on that site) and to "any logged-in user"
  (`applicationRole`); *Administer projects*, *Delete issues* and the other administrative permissions to the project
  role *Administrators* and the app role. This is why the gate (as the app) and the expiry comment work on that site;
  section 4 is about schemes that do not grant the app role.
- **Project roles** of the sample project: `atlassian-addons-project-access`, *Administrators*, *Service Desk Team*,
  *Service Desk Customers*, `jira-guest-member`: the site has Jira Service Management, so a service project for the
  JSM check of section 3 could be created there.
- **Issue security schemes**: one, created by a team-managed project; its members endpoint answers *Only issue security
  schemes in context of classic projects are allowed*. No company-managed scheme exists, so the issue security
  behaviour of section 4 could not be observed and needs a one-off scheme.
- **The gate as Jira stores it** (`GET /rest/api/3/workflow/search?expand=transitions.rules`): on the sample project's
  workflow the global transition *Done* (to status 10005) has one validator of type
  `ari:cloud:ecosystem::extension/<appId>/<envId>/static/lessonlock-gate` with configuration `{ id, value: "" }`, and
  the transition screen *Lessonlock test: Done*; the other transitions have no validators; every transition's post
  functions clear the resolution, update the status, add the comment, write the history and fire an event. The three
  other workflows on the site (Jira's defaults) carry `PermissionValidator` and `PermissionCondition` rules. Reading
  this needs *Administer Jira* and, for an app, `manage:jira-project`, which Lessonlock does not have.
- **Work item types**: Sub-task, Task, Story, Bug, Epic; no *Incident*, so sample data creates a Bug as the incident,
  as `core/sample.js` says and the README describes.
- **Fields**: `/rest/api/3/field` answers as the panel's field picker reads it.

## Checked on the development site: a JSM project (S5) and the unreadable work item (S1), 2026-11-09

Run on the development site on the code of 2026-11-09 (S1 and the override included) in a one-off, now permanent, test
project **LJC** created from the *Basic IT service management* template (company-managed Jira Service Management). The
project stays on the development site as the standing project for live checks.

### S5: Lessonlock in a Jira Service Management project

- **What JSM creates.** The template creates the project with 16 components ("Created by Jira Service Management":
  Billing Services and others) and with the issue security scheme *Default Issue Security Scheme for JSM* (level
  *Sensitive Cases*: reporter and assignee; level *Service Desk Team*: reporter, assignee, project lead, the project
  roles Administrators and Service Desk Team). JSM adds every app user, Lessonlock's included, to the project role
  *Service Desk Team* and to `atlassian-addons-project-access`.
- **The gate in the JSM workflow editor.** *Lessonlock gate* appears in the new JSM workflow editor (under *Validate
  details*, next to JSM's own rules such as "form attached"). It was added to the transition *Mark as done* (Open,
  Reopened, In progress → Done; screen *JIRA Service Desk Resolve Issue Screen*) of the workflow *LJC: Jira Service
  Management default workflow*, which Task and Sub-task share. The transition's JSM switch *Customers can make this
  transition* was off. The rule stays in the project.
- **The panel in the agent view.** LJC-2, a *[System] Incident* created through the request type *Report a system
  problem*, was recognised as an incident by the default rules. *Propose lessons from description* produced two
  lessons (the headings were typed with the editor's shortcut; Markdown `## ` shortcuts do not work in Jira's editor),
  both were confirmed: `billing services` v2. The first opening of the panel right after the request was created
  answered `NOT_VISIBLE` once (log 12:59:03 UTC) and loaded a minute later: JSM is still indexing a request just after
  its creation.
- **The gate on an agent transition.** LJC-1 (Task, Billing Services): *Mark as done* was refused in the transition
  dialog with "Lessonlock: CHECKS_OPEN …" (log: gate from 1 to 10005, one modified field, 1474 ms). After two
  attestations, the label `rollback-plan` and *Approve* (stamp `43c0ce54fa7b`) the transition passed (`CLEARED`,
  422 ms); LJC-1 is Done.
- **Sample data.** The admin page hides the sample data loader once the site already has samples
  (`samples.length > 0`), so a second project cannot load them from the UI; LJC's data was made by hand.
- **Comments are public in JSM** (found during the override check): every comment Lessonlock posted in LJC carried
  `jsdPublic: true`, so a customer on the portal could read it. Fixed the same day (`sd.public.comment` internal); its
  live check is recorded with S3 and S4.
- **Not covered:** the customer portal itself (a customer's view of a request with an open gate), request types other
  than *Report a system problem*, JSM approvals next to Lessonlock's approval.

### Validators in order: the gate runs even when an earlier validator fails (2026-11-09)

- On the Task workflow of LJC the transition *Pending* (Open, Reopened, Work in progress → Pending) got two validators
  in this order: Jira's own *Validate a field* (Description "isn't empty", error text `ORDER TEST: Description is
  required before Pending.`), then the *Lessonlock gate*. On LJC-4 (empty description, three open checks) the
  transition dialog showed **both** errors at once: the built-in one and `Lessonlock: CHECKS_OPEN …`; the function log
  has the gate's run (`LJC-4`, from status 1 to 10011, `CHECKS_OPEN`, 1442 ms) at the same second. So Jira Cloud's new
  transition dialog evaluates every validator and lists every failure; the 2021 behaviour "first failure only"
  (JRACLOUD-71672) does not apply here. Both rules stay on the transition in LJC.

### S1: the work item the app itself cannot read

- **Issue security did not hide the work item from the app.** LJC-4 (Task, Billing Services) got the field
  *Security Level* on the screen *Request Fulfilment View/Edit* (shared by one project) and was set first to
  *Service Desk Team*, then to *Sensitive Cases* (reporter and assignee only). In both cases the app still read the
  work item: the panel showed no warning and the gate answered `CHECKS_OPEN`, not the S1 message. The first level is
  explained by JSM putting the app user into the *Service Desk Team* role; the second is not, so either Forge's
  `asApp()` read is not limited by issue security, or the app user has another path to the work item. The S1 code
  path therefore **did not run live**.
- **What remains to verify S1:** a project whose permission scheme gives the project role
  `atlassian-addons-project-access` no *Browse projects* permission (a one-off copy of a scheme, assigned to a
  throwaway project or to LJC for the duration of the check), and, separately, a Software project with its own issue
  security scheme that leaves the app role out. Until then the S1 message, the panel warning and the access request
  are covered by unit tests only (`test/core/appaccess.test.mjs`).
- **State left on the development site:** LJC-1 Done, LJC-2 an incident with two confirmed lessons, LJC-4 with the
  level *Sensitive Cases*. Nothing to clean up; the project stays.

## Checked on the development site: where the gate has been seen (S7), 2026-11-16

Run on the development site on the code deployed 2026-11-09T18:11:52Z, the version that ships S7. Checked between
09:05 and 09:25 UTC on
2026-11-16 in **LJC**, the standing company-managed Jira Service Management project (*Basic IT service management*),
and in **PAY**, the company-managed Software project that carries the sample data. The migrations v026
(`gate_sightings`) and v027 (`project_activity`) were already applied; the section renders on the *Get started* tab.

- **The baseline.** Before anything was done the table had two rows: **LJC — Gate seen**, "The gate last ran here on
  2026-11-09T18:00:52.000Z (2 runs on 2 transitions)", with *Open → Pending: 1 run, last 11/9/2026, 12:00:52 PM
  (NO_LESSONS, LJC-6)* and *Open → Done: 1 run, last 11/9/2026, 11:59:51 AM (CHECKS_OPEN, LJC-6)*; **PAY — Not
  observed yet**. Lessonlock activity was *None* in both, although LJC-1 and the sample change were approved days
  earlier: both tables start empty on the version that ships them, and nothing from before it appears.
- **Gate not seen, after an attestation in a project with no sighting.** One check of PAY-4 was attested from the
  panel at 09:10:36Z (resolver `attest`, 1470 ms). The admin page then put **PAY** first, as a warning: "Lessonlock
  is used here (0 approvals, 1 attestation), but the gate has never run in this project: add the Lessonlock gate to
  the workflow of the work items you approve here, or check that it is still there", with the activity column
  "0 approvals, 1 attestation; last 11/16/2026, 3:10:36 AM" (the browser shows local time, UTC−6). PAY's workflow
  does carry the gate on *Done*; the state says what Lessonlock has observed since v026, not what the workflow holds,
  and the warning reads correctly for that.
- **Gate seen, after a run of the gate.** LJC-4 (Task, *Billing Services*, three open checks, security level
  *Sensitive Cases*) was moved towards *Pending* at 09:12 UTC. The transition dialog refused it with both validators
  at once, as on 2026-11-09: `ORDER TEST: Description is required before Pending.` and `Lessonlock: CHECKS_OPEN …`.
  The function log has the run: `{"event":"gate","issue":"LJC-4","from":"1","to":"10011","code":"CHECKS_OPEN",
  "pass":false,"modified":0,"ms":1393}` at 2026-11-16T09:12:03.242Z. The admin page then read **LJC — Gate seen**,
  "The gate last ran here on 2026-11-16T09:12:03.000Z (3 runs on 2 transitions)", with *Open → Pending: 2 runs, last
  11/16/2026, 3:12:03 AM (CHECKS_OPEN, LJC-4)*. A refused transition is a run of the gate and counts as one.
- **Status names, not identifiers.** The transitions read *Open → Pending* and *Open → Done*, so the status names
  from `GET /rest/api/3/status` (read as the admin) were substituted for the identifiers 1, 10011 and 10005 that the
  rows store.
- **The panel's hint.** On PAY-4, a work item that lessons apply to in a project with no sighting, the panel showed
  the section message *The gate has not run in this project yet* under the gate status, with the sentence that the
  checks are advice only until a Jira administrator adds the gate. On LJC-4, where the gate has been seen, the panel
  showed no such message.
- **AI usage during the check.** None of this touches an AI provider, and the *AI usage* tab agrees: "Today: 0
  requests (0 full, 0 code and counts, 0 denied), 0 characters sent"; the last 30 days still hold the 77 requests of
  the earlier AI check, estimated at about 18,839 tokens in and 458 out, about $0.0021 for 2026-11, of which $0.0007
  for the 22 requests priced at the highest price in the table. On the *Settings* tab the daily limit and the monthly
  budget are both back at 0 (no limit, no warning) after that check, the AI switch is on, the default privacy level
  is FILTERED, and the price table keeps `qwen2.5:7b-instruct` at 0.1 / 0.4 dollars per million tokens.
- **Both tables start empty, and on a large site it shows.** On the demo site with Rovo, which gets the same
  development deploys, the section lists **27 projects, every one of them "Not observed yet"** — PAYM included,
  although the README walkthrough ran the gate there and an approval of that walkthrough is in its history; neither
  the sighting nor the activity predates the version that added the tables. For the same reason PAYM-4 carries the
  panel's *The gate has not run in this project yet*, on a work item whose workflow does have the gate. The code
  reports exactly what it has observed, and the wording of both states is conditional, so nothing here is wrong; but
  on a site with many projects the table is a screen of "Not observed yet" with no signal in it, and the panel's hint
  appears on work items that are in fact gated until the gate runs once. Two options, **not built**: collapse the rows
  with nothing observed behind a count ("N projects with nothing observed", expandable), or list only the projects
  that have lessons, activity or sightings.
- **State left on the development site:** PAY-4 carries one more attestation (evidence "S7 live check 2026-11-16:
  replica lag on payments-db checked before the backfill (test evidence)"), so the PAY row stays *Gate not seen*
  until the gate runs in PAY; LJC-4 is still *Open*, since its transition was refused. Nothing else was changed.

## Checked on the development site: the work item the app cannot read, second attempt (S1), 2026-11-16

The S1 code path (the gate's `CHECKS_UNVERIFIABLE` with "cannot see … as an app", the panel's warning and *Ask for
access*) had never run live: on the JSM project's own security levels the app kept reading the work item
(2026-11-09, above). A second attempt was made by observation on 2026-11-16, in a project built for it. **It did not
reproduce either.** What follows is what was built, what was observed and what
that leaves.

**The project.** A permanent company-managed Software project **LLS** ("Lessonlock security check", Kanban template,
its own schemes), created 2026-11-16 at 09:28 UTC with one component named `payments-db` — the same name the sample
project uses, so the lessons confirmed there apply here while *Lessons apply* stands at its default, across the site.
The *Lessonlock gate* was added to the transition **Done** (any status → Done) in the workflow editor, and the work
item LLS-1 (Task, `payments-db`) was created.

- **The baseline, before anything was restricted.** The panel answered `CHECKS_OPEN` with ten checks from the
  component's lessons and the hint *The gate has not run in this project yet*; the gate refused *Done* with
  `CHECKS_OPEN` (log `{"event":"gate","issue":"LLS-1","from":"10003","to":"10005","code":"CHECKS_OPEN",…}` at
  09:43:18Z). So the app reads the work item here as it does anywhere.
- **An issue security scheme that leaves the app out.** A new scheme *LLS: app cannot see* with one level,
  *People only*, whose only member is **Reporter** — no project role at all, so not
  `atlassian-addons-project-access` — was associated with LLS, and LLS-1 was set to that level at 09:41 UTC
  (`GET /rest/api/3/issue/LLS-1?fields=security` confirms `"name":"People only"`). **The app still read the work
  item**: the panel kept answering `CHECKS_OPEN` with every check, and the gate refused *Done* with `CHECKS_OPEN`
  again at 09:43:18Z, not with the S1 message.
- **A permission scheme that leaves the app out.** LLS was moved to its own copy of the software permission scheme
  (the sample project kept the shared one), and in that copy *Browse Projects* was taken away from the project role
  `atlassian-addons-project-access` at 09:44 UTC and from *Any logged in user* at 09:47 UTC, so only the project role
  *Administrators* keeps it; *Administer Projects* was taken from the app role at 09:50 UTC as well. **The app still
  read the work item**: the panel answered `CHECKS_OPEN` on reloads at 09:45, 09:47 and 09:50 UTC, and the gate
  refused *Done* with `CHECKS_OPEN` at 09:51:28Z — three to four minutes after the last change, so this is not the
  minute a permission change needs to settle.
- **What this means.** On this site a Forge app reading **as the app** with `read:jira-work` is not stopped by an
  issue security level that leaves its project role out, nor by a permission scheme that gives that role neither
  *Browse Projects* nor *Administer Projects*. Both configurations the S1 decision names were built and observed, and
  neither produced a 403 or a 404. The S1 code is therefore still covered by unit tests only
  (`test/core/appaccess.test.mjs`), and nothing about it has been shown to run in a real Jira.
- **What is left open.** The S1 path may still be reached another way — a work item type or project the app is not
  installed for, a site where the app was installed without the project-access role, or a Jira that revokes app access
  altogether — but none of that was reproduced here, so the README's requirement to the permission scheme and the
  security levels rests on the documented behaviour, not on anything seen. The conclusion: keep the code as the
  fail-closed answer to a 403/404 whatever its cause (it costs nothing and the gate must not pass a work item it
  cannot read), and have the README say only what was observed.

### The panel is not on a work item until someone adds it, and the project layout cannot carry it

Found while building LLS, measured afterwards in the sample project, and it touches the README walkthrough more than
S1 does.

- **On a work item of the new project there was no panel.** LLS-1 showed no Lessonlock panel at all until it was
  added once from the work item's app-actions button (the toolbar above the description) → *Lessonlock*; after that
  it rendered and behaved normally, across reloads. LLS-2, a second work item of the same project with the same
  component, came up **without** the panel, so adding it on one work item does not cover the project.
- **The project's work item layout cannot carry it.** *Project settings → Work items → Layout* (the layouts named
  "LLS: Kanban Default Issue Screen", and in the sample project "PAY: Kanban Default Issue Screen" and "PAY: Kanban
  Bug Screen") has only *Description fields* and *Context fields*, and its catalogue on the right offers fields only:
  there is no Lessonlock entry anywhere in it, in any of the three, and no section for app panels. So the panel
  cannot be put into a project's layout once and for all, and the projects where it has always been there do not have
  it there either.
- **It is not about the project being new.** A work item created in the **sample** project on 2026-11-16 (PAY-13,
  made for this measurement) also came up **without** the panel, although every older work item of that project has
  it. So the placement is kept per work item, wherever the project came from, and the work items that show the panel
  today are the ones on which somebody added it at some point.

The README's walkthrough tells a judge to pick or create a company-managed project of their own and then, on step 5,
to "press *Propose lessons from description* in the Lessonlock panel". On the work item they create, that panel will
not be there until they add it from the app-actions button, and they will have to do it again on the next work item.
The fix is a line in the walkthrough, at the step where a work item is first opened, not a change in the code.

There is a shorter way, and it was measured the same day. The panel's own menu (the ⋯ on its header) offers a Jira
administrator **Show for all work items**, marked *New* and standing next to *Collapse* and *Remove*, and
**Hide from all work items**; the manifest reference for `jira:issuePanel` (page updated 2026-10-09) describes both
and says only Jira administrators see them. Pressed on LLS-1, it put the panel on **LLS-2** too — a work item that
had none and that nothing else was done to — so the switch reaches work items that already exist, not only ones made
after it. It did **not** reach the other project: in the sample project, PAY-2's panel menu still offered
*Show for all work items* rather than *Hide from all work items*. Two points are not a rule, and the reference does
not describe the scope, so the observation goes exactly this far: switching it on in one project did not switch it on
in another, and inside that project it covered a work item that had no panel. For the walkthrough that is the
difference between one administrator's click in the project a judge works in and an action on every work item they
open; the app-actions button stays as the way for someone who is not an administrator to add the panel to a single
work item.

**Left on the development site:** the switch is **on** in LLS; it was not turned off again, since turning it off
would bring the inconvenience back and the state of the site belongs in this record. Still not measured: whether a
panel one person adds to a work item is then visible to everyone else on it, which needs a second account.

**State left on the development site:** the project LLS stays, with the component `payments-db`, the gate on *Done*,
LLS-1 (level *People only*, status Backlog, the panel added) and LLS-2 (no panel); the issue security scheme
*LLS: app cannot see*; the permission scheme *Copy of Default software scheme*, used by LLS alone, with *Browse
Projects*, *Administer Projects* and *Set Issue Security* as described above. The sample project's schemes were not
touched. In the sample project, PAY-13 ("Panel probe (temporary) …") was created for the measurement above and can
go with the rest of the probe data. LLS now also appears in *Where the gate has been seen* as **Gate seen**, from
the two refused transitions of this check.

## Checked on the development site: transitions that bypass the gate (S8), 2026-11-16

Development site on the code deployed 09:38–09:39 UTC, in the standing Jira Service Management project **LJC**
(company-managed; the gate on *Pending* and *Mark as done* of the workflow that Task and Sub-task share). Project PAY
was left alone, as were LLS and LJC-6. Times UTC; the admin page
shows them in the browser's time zone. Migrations `v028_trigger_usage` and `v029_gate_bypasses` were applied at
09:40:10, right after the first panel request of the new version answered `SCHEMA_PENDING` (09:40:07); the admin page
then showed the column *Without the gate* and the line *Detector of transitions that bypass the gate: off; counting
only. 0 status changes received today, 0 this month (UTC)*.

| Step | Result |
|---|---|
| Detector off (the default). LJC-1 (Task, *Billing Services*, approved, Done) → *Reopen issue* (Done → Reopened, no gate, no screen) at ~09:44:00 | Log 09:44:16 `detector LJC-1 10005 → 4 outcome counted` (820 ms): the event reached the function 16 s after the change and only the counter moved. Admin page: *off; counting only. 1 status change received today, 1 this month*. |
| *Settings* → *Transitions that bypass the gate* switched on (09:45:31) | *The detector is on: a status change without the gate is recorded as Bypassed.* Audit entry *Setting changed — detectBypasses* (the wording is generic in this build; fixed afterwards). |
| LJC-4 (Task, *Billing Services*, 3 open checks, security level **Sensitive Cases**: reporter and assignee) → *Start progress* (Open → Work in progress, no gate; the transition screen submitted with *Update*) at ~09:48:50; REST confirms status 10010 | **No event reached the app** within 10 minutes: no `detector` line, the counter unchanged. The gate itself reads LJC-4 as the app (S1 record above), so the security level that does not stop the app's REST read does stop the delivery of `avi:jira:updated:issue`. Atlassian's Jira events page (updated 2026-11-13) says it for comment events: the app does not receive events "for issues it can't browse". The detector therefore cannot see status changes of work items under a security level that leaves the app's role out; a bypass there goes unrecorded, which is a missed bypass, never a false one. |
| LJC-5 (Sub-task of LJC-1, *Billing Services*, no security level, Open) → *Start progress* at ~09:50:43 | Log 09:50:53 `detector LJC-5 1 → 10010 outcome bypassed, lessons 2` (1369 ms). Admin page: LJC first with the lozenge **Bypassed**: *1 status change of work items that lessons apply to went through without the gate (last: LJC-5, Open → Work in progress, 2026-11-16T09:50:53.000Z). Add the Lessonlock gate to that transition in the workflow.*; column *Without the gate*: *Open → Work in progress: 1 status change, last … (LJC-5)*; *2 status changes received today*. |
| Through the gate, refused: LJC-5 (Work in progress) → *Pending* | The transition dialog lists both validators (*ORDER TEST: Description is required before Pending.* and *Lessonlock: CHECKS_OPEN …*); log 09:52:30 `gate LJC-5 10010 → 10011 CHECKS_OPEN`; no status change, so no event and no detector line; *Transitions the gate ran on* gains *Work in progress → Pending*. |
| Through the gate, passed: LJC-1 (Reopened, approval current, stamp `43c0ce54fa7b`) → *Mark as done* with resolution *Done* | Log 09:53:32 `gate LJC-1 4 → 10005 CLEARED` (modified 1: the resolution), then 09:53:35 `detector LJC-1 4 → 10005 outcome gate-seen` (618 ms): the sighting 2.4 s earlier lies within the window, nothing recorded; *3 status changes received today*; LJC-1 is Done again. |
| The gate added to *Start progress* (11) in the workflow editor (*Validate details* → *Lessonlock gate*, *This rule requires no configuration*, *Update workflow*: *Workflow updated*, ~09:55) | — |
| Detector switched off (09:56:53), LJC-5 → *Back to open* (Work in progress → Open, no gate, no screen) | Log 09:57:15 `detector LJC-5 10010 → 1 outcome counted` (226 ms): off, the function counts and reads nothing; *4 status changes received today*. |
| LJC-5 (Open) → *Start progress*, now gated | The dialog: *Lessonlock: CHECKS_OPEN …*; log 09:57:56 `gate LJC-5 1 → 10010 CHECKS_OPEN`; REST: LJC-5 still Open. Admin page: LJC back to **Gate seen** (*6 runs on 5 transitions*, the newest *Open → Work in progress: 1 run … (CHECKS_OPEN, LJC-5)*), and under *Without the gate*: *Open → Work in progress: 1 status change, last … (LJC-5); the gate has run on this transition since*. |
| The gate removed from *Start progress* again (*Workflow updated*), so LJC keeps its gates on *Pending* and *Mark as done* only | — |
| *AI usage* tab during the check | *Today: 0 requests*; last 30 days 77 requests, 75,242 characters; estimate for 2026-11 about $0.0021 (55 requests priced by the table, 22 at the highest price); *Rovo agent: 0 requests this month*: the detector involves no AI client and no provider. |

What the check says about the design: the filter expression on `status` passed `forge lint` and delivered exactly the
status changes (four invocations for four status changes); the measurement counts every invocation whether the switch
is on or off; the window of a minute separated a gated pass (2.4 s) from an ungated change; a later run of the gate on
the same transition closes the bypass as history. What it adds: a work item under a security level that leaves out
the app's role is invisible to the detector, while the gate still judges it; the record names that in the design
notes. Left on the site: LJC-1 Done (resolution *Done*), LJC-4 in *Work in progress*, LJC-5 Open, the detector **off**
(the default), the workflow of LJC as before, one bypass row for LJC (*Open → Work in progress*, closed) and four
counted invocations on 2026-11-16.


### The panel's hint of S7, one text (2026-11-17)

`core/sightings.js` exported `notSeenHint` with its own wording while the panel kept a second copy of the same
message, and the test guarded the copy nobody saw (the README once quoted the dead one). Since 2026-11-17 the panel
shows `notSeenHint()`, which holds the panel's wording (the path *Rules → Validate details → Lessonlock gate* and the
pointer to the admin page), under the panel's own title `NOT_SEEN_TITLE`; the test checks the text that is shown.
Checked on the development site on 2026-11-17: PAY-5, in the project where *Get started* says *Gate not seen*, shows
the title and the body once each, unchanged on screen (the table *What was checked live* in
[the design record](core-loop.md#what-was-checked-live)).

## Sources (read 2026-11-09 unless dated otherwise)

- Forge manifest reference, `jira:workflowValidator` (updated 2025-03-12): preview; `projectTypes` default
  `['company-managed']`; the new editor supports it the same way; the argument carries `issue`, `transition.from`,
  `transition.to`, `modifiedFields`; it evaluates to false when the app is uninstalled or the expression fails.
  <https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/>
- Forge manifest reference, `jira:issuePanel` (updated 2026-10-09): "can be used in Jira and Jira Service
  Management", new issue view only. <https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-issue-panel/>
- Atlassian, *Configure advanced issue workflows*: conditions → validators → post functions; a failed validator stops
  the transition and its post functions. <https://support.atlassian.com/jira-cloud-administration/docs/configure-advanced-issue-workflows/>
- JRACLOUD-71672 *Run all Validators (continue on failure) during workflow transition*: Closed, Won't Fix (created
  2019-03-05, updated 2021-08-02): the transition fails at the first failing validator. Community answers: validators
  run in the order they were added and the first failure is shown. <https://jira.atlassian.com/browse/JRACLOUD-71672>
- Atlassian KB, *The atlassian-addons-project-access project role in Jira cloud* (updated 2026-10-30): a system role
  for Connect and Forge apps; added to all permissions on install; changes are overwritten on an app installation
  (JRACLOUD-81601). <https://support.atlassian.com/jira/kb/the-atlassian-addons-project-access-project-role-in-jira-cloud/>
- Developer community, *How to an app can access issues that are secured* (2021-05 … 2022-10): a Forge app sees
  secured issues after `atlassian-addons-project-access` (and `atlassian-addons-admins`) are added to the security
  levels. <https://community.developer.atlassian.com/t/how-to-an-app-can-access-issues-that-are-secured/47907>
- Atlassian, *Access to Forge apps for unlicensed Jira Service Management users*; ECO-1662; developer community
  thread of 2025-09-01: the workflow module cannot be invoked by unlicensed users (JSM customers).
  <https://developer.atlassian.com/platform/forge/access-to-forge-apps-for-unlicensed-jsm-users>
- Jira Cloud REST API v3 OpenAPI (`swagger-v3.v3.json`): `GET /rest/api/3/workflow/search` needs *Administer Jira*
  and scope `manage:jira-project`; `POST /rest/api/3/workflows` `manage:jira-configuration`; project role endpoints
  `read:jira-work` with *Administer projects*; `GET /rest/api/3/permissionscheme` and `GET /rest/api/3/mypermissions`
  `read:jira-work`; classification endpoints `read:jira-work`; `GET /rest/api/3/issuesecurityschemes`
  `manage:jira-project`. <https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json>
- Forge SQL limits (updated 2025-12-01): 1 GiB production, 256 MiB staging, 128 MiB development; 200 tables; 150 DML
  requests a second; 25 DDL a minute; SELECT 5 s, DML 10 s, DDL 20 s; 62.5 s of query time per minute; 16 MiB per
  query; 1 MiB request, 4 MiB response. <https://developer.atlassian.com/platform/forge/limits-sql/>
- Forge data residency (updated 2026-09-28): the Key-Value Store, the Custom Entity Store, Forge SQL and the Object
  Store are data-residency-enabled. <https://developer.atlassian.com/platform/forge/data-residency/>
- Atlassian, *What data is copied to sandboxes*: "Marketplace apps and their data" are not copied.
  <https://support.atlassian.com/organization-administration/docs/what-data-is-copied-to-sandboxes/>
- Developer community, *Is Forge storage migrated during site-to-site transfer?* (Atlassian staff, 2026-07-01):
  Forge does not support site-to-site migrations; FRGE-2195.
  <https://community.developer.atlassian.com/t/is-forge-storage-migrated-during-site-to-site-transfer/101451>
- Atlassian, *How is my usage calculated* (Automation): steps per month, Jira Free 150 per subscription, Standard 400
  per user, Premium 750 per user, Enterprise 1000 per user, pooled at the organisation; usage-based billing from
  2026-12-03; with extra usage off, flows stop at 100 %. <https://support.atlassian.com/cloud-automation/docs/how-is-my-usage-calculated/>
- Atlassian, *What are Jira components?*: only in company-managed spaces, scoped to the space.
  <https://support.atlassian.com/jira-software-cloud/docs/what-are-jira-components/>
- Atlassian, *Link Jira issues to components* (Compass): the component "will appear in the issue's Components
  field"; company-managed projects; Jira and Compass components cannot be used at the same time; "features are
  currently rolling out". <https://support.atlassian.com/compass/docs/link-jira-issues-to-components/>
- Atlassian, *Switch between Jira and Compass components*: a site admin chooses the default for new spaces; the
  components switched away from stay visible on work items. <https://support.atlassian.com/jira-software-cloud/docs/switch-between-jira-and-compass-components/>
- JSWCLOUD-20833: the request to archive components in Jira Cloud. <https://jira.atlassian.com/browse/JSWCLOUD-20833>
- Forge bridge, Rovo (updated 2026-03-23): `isEnabled()` says whether Rovo is enabled in the current tenant.
  <https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/>
- Atlassian, *Manage Rovo access for Enterprise*: org admins block AI features per app or user group.
  <https://support.atlassian.com/organization-administration/docs/manage-rovo-access-for-enterprise/>
- Atlassian, *Block Marketplace and custom app access* (data security policies).
  <https://support.atlassian.com/security-and-access-policies/docs/block-app-access/>
- Atlassian, *Clone an issue*: components, versions and labels are kept; links and sub-tasks are optional.
  <https://support.atlassian.com/jira-software-cloud/docs/clone-an-issue/>
- Atlassian, *Suggest or require checks before a merge* (Bitbucket): preventing a merge with unresolved checks needs
  Premium; otherwise checks warn. <https://support.atlassian.com/bitbucket-cloud/docs/suggest-or-require-checks-before-a-merge/>
- Atlassian, *Use Jira Cloud with Bitbucket*: a key in the branch name, title or a commit message links the pull
  request. <https://support.atlassian.com/jira-work-management/docs/use-jira-cloud-with-bitbucket/>
- Atlassian, *Add, edit, and delete a work item workflow scheme*: editing an active scheme makes a draft; publishing
  applies it to every project on the scheme. <https://support.atlassian.com/jira-cloud-administration/docs/add-edit-and-delete-an-issue-workflow-scheme>
- Repository: `docs/spikes/02-rovo.md` (hidden work items), `docs/spikes/03-judge-install.md`,
  `docs/spikes/05-rovo-mcp.md`, `docs/spikes/07-team-managed.md`, `docs/automation/README.md`, and the platform facts
  in `docs/public-guide.md` (validator after uninstall → reinstall, checked 2026-11-07).

## What was built

From this review, all as minor versions with no new scope, before the feature freeze of 2026-12-10:

- **S1, the app cannot read the work item.** When the app's own read of a work item answers 403 or 404, the gate
  blocks with a message that names the permission scheme and the security level instead of "try again in a minute",
  the panel warns the people who may edit the work item, and a person can send a request for access to the project
  administrators, the Jira administrators or both (a comment posted as that person). Not seen live: on the development
  site neither an issue security level nor a permission scheme hid a work item from the app (above).
- **S2, where lessons apply.** The admin setting *Lessons apply: across the site (default) / only in the project the
  incident belongs to*, read by the gate and the expiry job (section 2, option b).
- **S3, who may approve.** The admin setting *Who may approve: anyone who may edit the work item (default) / people
  with a chosen Jira permission on it* (*Resolve issues*, *Close issues*, *Transition issues*, *Administer projects*),
  checked as the user with `GET /rest/api/3/mypermissions`; *Send back* follows the same rule.
- **S4, sub-tasks.** The admin setting *The gate applies to sub-tasks: yes (default) / no*, from `issuetype.subtask`.
- **S5, Jira Service Management.** The live check in the JSM project above.
- **S6, the README section** [Fitting Lessonlock into an existing Jira](../../README.md#fitting-lessonlock-into-an-existing-jira),
  which holds the current text.
- **S7, observed gate coverage.** *Where the gate has been seen* on the admin page's *Get started* tab (section 1;
  checked live above).
- **S8, the detector of transitions that bypass the gate.** A `trigger` on `avi:jira:updated:issue`, off by default
  and counting its invocations while off (checked live above; design: *Transitions that bypass the gate* in
  [the design record](core-loop.md)).

Not built: a switch that turns the expiry comment off (the comment stays on; the Automation template's README names
the step cost), and the mapping of Atlassian Guard classification levels to privacy levels.

Left for after the judging (2027-02-03): gate coverage read from the workflows themselves (needs
`manage:jira-project`, a major version), import of the lessons export, expiry notices that skip work items already
past the gate, labels as a second scope key for team-managed projects (C1), Compass components verified on a site
with Compass, a Bitbucket Premium run of *Merge with Lessonlock* against required builds, and a counter of gate
outcomes per project, code and UTC day.
