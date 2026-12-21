# Jira Automation templates

Optional, no-code complements to Lessonlock (decision K). Lessonlock needs no Automation: the gate checks every
transition live, and Lessonlock comments on a work item when something happens that people should see. These
templates let a team react to those comments. Change them as you like; nothing in Lessonlock depends on them.

| File | Reacts to | Does |
|---|---|---|
| [`lessonlock-approval-expired.json`](lessonlock-approval-expired.json) | an approval expiring because the team confirmed a new lesson | adds the label `lessonlock-expired`, mentions the assignee |
| [`lessonlock-sent-back.json`](lessonlock-sent-back.json) | a reviewer sending a work item back | adds the label `lessonlock-sent-back` |
| [`lessonlock-override-alert.json`](lessonlock-override-alert.json) | a project admin overriding a block | adds the label `lessonlock-overridden`, sends a web request |
| [`lessonlock-postmortem-questions.json`](lessonlock-postmortem-questions.json) | an incident reaching Done | asks the three questions that turn it into a check |

Each file is one rule in Jira Automation's import format. None holds an account ID, a project or a site. Their `id`,
`created` and `updated` are placeholders: Jira's import refuses a rule without them ("Rules with the following ids
could not be parsed"), whatever their values, and gives the imported rule its own.

## What Automation can and cannot see

Automation cannot see a Lessonlock decision. The gate refusing a transition, a person confirming a lesson, an
approval expiring — none of these is a Jira event. What Automation sees is the **comments Lessonlock writes** and the
fields and labels people change. Three of the four rules here are therefore built on the opening words of one comment.

The fourth, `lessonlock-postmortem-questions.json`, is the exception and the sturdier for it: a work item reaching
Done is Jira's own event, so that rule depends on no wording of ours and the caveat below about authorship does not
apply to it.

**Who posts the comment matters**, and it is not the same for all of them:

| Comment | The words to match | Posted as |
|---|---|---|
| An approval expired | `Lessonlock: KNOWLEDGE_CHANGED.` | **the app**, display name *Lessonlock for Jira* |
| A work item was sent back | `Sent back in Lessonlock:` | the reviewer, a person |
| A block was overridden | `Lessonlock block overridden for one transition:` | the administrator, a person |
| Lessonlock cannot read the work item | `Lessonlock cannot see this work item as an app` | the person who asked for access |

The first three words also open their comment; the fourth does not. That request begins by addressing the people who
can grant the access — *Project administrators @…and Jira administrators:* — and the phrase above follows. So match
on **contains**, as every rule here does, rather than on the text a comment starts with.

Only the first is posted by the app, so only its rule can also check the comment's author. The others are posted as
the person acting, and a rule for them has to match on the wording alone: **their wording is distinctive, but nothing
stops a person from typing the same words in a comment of their own**, and such a comment would set the rule off.
Weigh that before adding an action that does more than label a work item.

## What has been imported on a live site

All four files have now been imported on a development site and the rules read through afterwards:
`lessonlock-approval-expired.json` on 2026-11-09, the other three on 2026-11-17 (both runs below).

Three of the four came through with everything intact. The fourth did not, and the way it failed is worth knowing
before you write a rule file of your own: **Jira accepted `lessonlock-override-alert.json` and silently dropped the
body of its web request.** The import reported success, the rule appeared, its URL and method were right — and *Web
request body* stood at **Empty**, so the rule would have posted nothing at all. The action's field names in that file
were taken from the documentation (`httpMethod`, `body`, `customData`); the names the importer reads are the ones
Jira itself writes (`method`, `contentType: "custom"`, `customBody`). The file now carries Jira's own names, read
back from a rule configured by hand, and a unit test holds them there.

**The correction was then imported in its turn**, later the same day: Jira read the action's body, *Web request
body* stood at **Custom data** and held the payload word for word. The round trip is closed, and the file you have is
the shape that survives it.

The file imported that day still carried the placeholder `example.com`, which was changed to `example.invalid`
afterwards for the reason given under that template, so for a while the bytes below were not themselves the ones that
had been imported. **They are now**: this file was imported on a development site on 2026-11-23, and the rule that
came out of it carries *Web request body* **Custom data** with the payload, the `example.invalid` address the
importer accepted without complaint, and the disabled state every import gives a rule.

## `lessonlock-approval-expired.json`: when an approval expires

| Part | Setting |
|---|---|
| Trigger | **Work item commented** |
| Condition | `{{comment.body}}` contains `Lessonlock: KNOWLEDGE_CHANGED` |
| Condition | `{{comment.author.displayName}}` contains `Lessonlock` |
| Action | **Edit work item**: Labels, add `lessonlock-expired` |
| Action | **Comment on work item**: mentions the assignee, if there is one, and says that the approval expired because the team confirmed a new lesson for one of the work item's components; *Prevent duplicates* on |

### Why these conditions

- The first paragraph of Lessonlock's expiry comment is the gate's own message — at the `SEALED` privacy level, or
  when Lessonlock cannot read the level, without the lesson's title — and in both forms it begins with
  `Lessonlock: KNOWLEDGE_CHANGED.` (`jira-app/src/core/evaluate.js`, `jira-app/src/core/notice.js`; a unit test keeps
  both forms and this file in step). Lessonlock posts that comment **as the app**, whose display name is *Lessonlock
  for Jira*.
- The second condition looks at that name. The more natural `{{comment.author.accountType}}` equals `app` does not
  work: in a rule that smart value is empty, so the condition never passes (the rule's audit log on 2026-11-09). A
  person who quotes the text in a comment of their own passes the second condition only if their display name
  contains *Lessonlock*.
- The other comment Lessonlock writes, a reviewer's reason for sending a work item back, is posted as the reviewer
  and begins with `Sent back in Lessonlock:`, so it does not match either.
- The rule's own comment does not contain the text, and the rule does not let other rules trigger it, so it cannot
  set itself off.
- Lessonlock posts one expiry comment per expired approval, and none on a work item that is already done.

## `lessonlock-sent-back.json`: when a work item is sent back

| Part | Setting |
|---|---|
| Trigger | **Work item commented** |
| Condition | `{{comment.body}}` contains `Sent back in Lessonlock:` |
| Action | **Edit work item**: Labels, add `lessonlock-sent-back` |

When a reviewer presses *Send back* in the Lessonlock panel, they give a reason, and Lessonlock posts it as their
comment, opening with `Sent back in Lessonlock: ` (`jira-app/src/core/review.js`). The work item then needs a new
approval before the gate lets it through. The label makes that visible on a board or in a filter:
`labels = lessonlock-sent-back`.

**The rule adds no comment of its own, on purpose.** The reviewer has just written one, with the reason in it; a
second comment saying the same thing would be noise. If you want the assignee notified as well, add a **Comment on
work item** action that mentions `{{issue.assignee}}` — but keep its text free of the words `Sent back in
Lessonlock`, or the rule would answer its own comment.

**No author condition.** The comment is the reviewer's, not the app's, so `{{comment.author.displayName}}` holds a
person's name (see *What Automation can and cannot see* above). The rule matches on the wording alone.

**Removing the label.** The rule never removes it, and Lessonlock posts no comment when a work item is approved
again. Remove it by hand after the new review, or add a rule of your own, for example one that removes it when the
work item reaches *Done*.

## `lessonlock-override-alert.json`: when a project admin overrides a block

| Part | Setting |
|---|---|
| Trigger | **Work item commented** |
| Condition | `{{comment.body}}` contains `Lessonlock block overridden for one transition:` |
| Action | **Edit work item**: Labels, add `lessonlock-overridden` |
| Action | **Send web request**: `POST` to a placeholder URL, custom payload |

An override lets one work item through one gated transition although its checks are not met, so it is the kind of
thing a team usually wants to hear about rather than find later in the audit log. When an administrator grants one,
Lessonlock posts their written reason as their comment, opening with `Lessonlock block overridden for one
transition: ` (`jira-app/src/core/override.js`). The override is recorded by Lessonlock either way: in the audit log
as `OVERRIDE_GRANTED` with the reason, and in the panel.

**What leaves Atlassian.** With the web request action enabled, each override sends to the address you configure, and
to nobody else:

```json
{ "event": "lessonlock-override", "issue": "PAY-42", "project": "PAY", "link": "https://your-site/browse/PAY-42" }
```

That is the work item's key, its project and a link — enough for a person to open it and read the rest in Jira.
**The written reason is deliberately not in the payload.** Lessonlock scans a reason before storing it and refuses
one that contains a secret, but personal data is only flagged, not blocked, so a reason can hold a name or an address
that the person who typed it never meant to send outside Atlassian. If your team wants the reason in the channel,
add it yourself — a `"reason": "{{comment.body}}"` line in *Custom data* — knowing that the text then leaves
Atlassian with every override.

The URL in the file is the placeholder `https://example.invalid/replace-me-with-your-own-webhook`, which goes
nowhere: `.invalid` is reserved by RFC 2606 and never resolves, so a rule enabled before anyone edits the URL cannot
reach anything. That matters more than it sounds. The payload carries `{{baseUrl}}`, your own site's address, so a
placeholder that did resolve would tell a stranger not only which work item was overridden but whose Jira it was.
An earlier version of this file used `example.com`, which is a real domain that answers; this page claimed it went
nowhere, and that claim was wrong.
Replace it with your own incoming webhook (Slack, Teams, or anything that accepts a POST), or **delete the web
request action and keep the label**: the rule is useful with the label alone, and sends nothing anywhere.

**No author condition**, for the same reason as the send-back rule: the comment is the administrator's.

## `lessonlock-postmortem-questions.json`: when an incident is done

| Part | Setting |
|---|---|
| Trigger | **Work item transitioned** (any status to any status) |
| Condition | `{{issue.status.statusCategory.key}}` equals `done` |
| Condition | `{{issue.labels}}` contains `incident` |
| Action | **Comment on work item**: the three questions, mentioning the assignee; *Prevent duplicates* on |

An incident that closes without a postmortem teaches nobody. This rule asks for one, in three questions chosen so
that their answers are usable rather than merely wise:

> 1. **What broke?** — in one sentence, in plain words.
> 2. **What would have caught it before the release?** — the check a person could have made.
> 3. **Which component must carry that check from now on?** — this is the one that turns the story into a rule.

The third question is the one that makes this a Lessonlock procedure rather than a retrospective: it turns a story
into a rule attached to a component, which is what a lesson is. Without it a postmortem stays a story.

These are the same words the Lessonlock panel uses when it asks for a postmortem, and the same words the README
quotes. The procedure is meant to read as one thing wherever a person meets it, so change them in all three places
or in none.

**Where the answers go, and why the question is asked in a comment.** The answers belong in the incident's
**description**, under a heading the rules read: *What we will do differently*, *Lessons learned*, *Action items*,
*Follow-ups* or *Prevention*, one line per lesson, with *Root cause* for the why (`jira-app/src/core/extract.js`).
*Propose lessons from description* reads the description and nothing else (`jira-app/src/resolvers/index.js`). A
comment is read **only** when an AI assistant drafts the lessons (`jira-app/src/core/draft.js`), so an answer typed
into a comment and then handed to the rules returns *no lesson sections found* — an unhelpful answer to someone who
did exactly as they were told. The rule's comment says all of this; if you reword it, keep that part.

The answer to the third question is **not** a line of the description: the extractor reads no component from it, and
a line under a lesson heading becomes a lesson of its own. The comment therefore tells the reader to set the component
in the incident's *Components* field before pressing *Propose lessons from description*, or on the lesson with *Edit*
before it is confirmed, which is also what the panel says.

The question is still asked **in a comment** because that is what Automation can do to a work item without touching
its description, and because the answers have to end up on the incident either way: in another work item's
description they are invisible to Lessonlock, and the team would have to copy them over. A sub-task would be worse
still — by default the gate applies to sub-tasks, so a postmortem sub-task would want its own checks and approval.
If your team wants the postmortem tracked as work, add a **Create work item** action and keep the comment.

**How the rule decides something is an incident, and where it differs from the app.** Lessonlock counts a work item
as an incident when its **type or one of its labels contains** `incident`, `postmortem`, `post-mortem` or
`post-incident`, and an administrator can replace that with a list of types and labels of their own
(`jira-app/src/core/incident.js`, and *What counts as an incident* on the admin page). **Automation cannot read that
setting, and no single Automation condition expresses "type or label contains one of four words".** The rule
therefore approximates it with one condition, `{{issue.labels}}` contains `incident` — one of the app's own four
words, so the rule never asks for a postmortem on a work item Lessonlock would not call an incident (a unit test
holds it to that). It is **narrower** than the app, not wider: a work item marked only by the label `postmortem`, or
by its type, is an incident to Lessonlock and gets no reminder from this rule until you widen the condition below. Change it to suit your site:

- incidents are a **work item type**: use `{{issue.issuetype.name}}` contains `Incident` instead;
- incidents carry a **different label**: change the word, or add the rule a second time for each one;
- you changed *What counts as an incident* in Lessonlock: **change this condition to match**, since nothing keeps the
  two in step for you. The word in the rule is one of the four the app uses by default; an admin who replaces that
  list on the admin page replaces the app's definition only, and this rule goes on asking by its own.

A work item that this rule misses still works in Lessonlock exactly as before; it simply gets no reminder.

**Done, not a named status.** The rule matches the status **category** `done`, not a status called *Done*, so it
works whatever your workflow's last statuses are called and in whatever language. It fires on any transition and
then checks the category, which is why the file names no status ID: a status ID belongs to one site, and this file
belongs to none.

**Asked once.** *Prevent duplicates* is on, so a work item gets the questions once however often it re-enters Done.
Jira counts a comment that was later deleted as already added (Atlassian issue AUTO-1949), so the rule will not ask
again even if someone removes the comment. Untick it if your team reopens incidents and wants the questions each
time.

## A rule we did not ship: when Lessonlock cannot read a work item

There is a fourth comment you can build on the same way, and no file for it here. When Lessonlock cannot read a work
item as an app, its gate answers `CHECKS_UNVERIFIABLE`, and a person can ask for access from the panel; Lessonlock
posts their request as their comment, containing:

```
Lessonlock cannot see this work item as an app
```

A rule on that phrase is worth having, and it should go to **Jira administrators**, not to whoever is working on the
change: it is a matter of how the site is configured, not work on the change itself. Create a task for them, or send
it to an administrators' channel.

**What they should look at.** In the project: the permission scheme grants *Browse projects* to the project role
`atlassian-addons-project-access`, and that role is on the levels of the work item security scheme. An organisation's
**data security policy** that blocks apps in a project is not what this phrase reports: there Jira hides the
Lessonlock panel, so no such comment can be sent, and refuses the gated transition itself with *The transition
failed because the app that provided validator "Lessonlock gate" is not allowed to access this project* (seen on a
production installation, 2026-12-09). A rule on this phrase never fires for that case.

We ship no file for it because we have never seen the condition occur. Trying to reproduce it twice on a development
site, neither an issue security level without the app's project role nor a permission scheme without *Browse
projects* for that role stopped the app from reading the work item — which is why those two are named here as things
to check rather than as the cause. A template for a case nobody has observed would be unproven twice over: in its
import and in its trigger.

## Import it

Atlassian's page *Import and export Jira automation flows* (read 2026-11-09), and the steps as followed on a
development site the same day:

1. You need to be a Jira **global administrator**. Import is on the global automation page only; a project's own
   *Automation* settings have no import.
2. **Jira settings** (⚙) → **System** → in the side menu, **Automation** → **Global automation** → **⋯** (More
   actions) in the top right corner → **Import flows**.
3. **Upload JSON**: the file you want. Import them one at a time; each file holds one rule.
4. **Select flows**: tick the rule, then **Restrict to spaces** (Jira may call projects *spaces*, as it did on that site) and
   choose the projects whose work items the rule should watch (an incident often lives in a project without the
   gate, and the rules do not need it); the file names none. Leave *Import flow owners*
   unticked: the file names no owner, so you become the rule's owner.
5. **Next** → the import processes the rule ("1 out of 1 flows completed"). If a rule of the same name already exists,
   the new one is called *Copy of …*.
6. Imported rules start **disabled**. Open the rule, read it through, and turn it on.

## What to change in the expiry rule

- **The label.** In the *Edit work item* action, change `lessonlock-expired` to whatever your boards and filters use.
- **The comment.** Edit its text, or delete the action if the label is enough. Lessonlock's own expiry comment is
  posted either way.
- **Prevent duplicates.** It is on in the template: Jira adds the rule's comment to a work item only once, and it
  still counts a comment that was deleted later (Atlassian issue AUTO-1949). If the same work item expires again
  later, the label is still there and Lessonlock comments again, but the rule adds no second comment. Untick
  *Prevent duplicates* if you want the assignee mentioned every time.
- **A status change.** The template moves nothing. If your team wants an expired work item back in, say, *In
  Progress*, add a **Transition work item** action. Your workflow's own conditions and validators then apply to the
  rule's actor.
- **Removing the label.** The rule never removes it. Lessonlock posts no comment when a work item is approved again,
  so remove the label by hand after the new review, or add a rule of your own, for example one that removes it when
  the work item reaches *Done*.

## Why no rule here changes a status

Workflows differ from project to project, and a rule that moves work by itself moves it without a person deciding.
The release transition is already blocked by the gate until the checks pass and someone approves the work item
again, so a label is enough to make an expiry, a send-back or an override visible on a board. Add a **Transition work
item** action yourself if your team wants one; your workflow's own conditions and validators then apply to the rule's
actor.

## What these rules do not do

- **They do not replace the gate.** The gate checks every transition live; a rule reacts to a comment after the
  fact. Whether a rule is on, off, out of Automation usage or deleted, the gate decides the same way, and Lessonlock
  records the expiry, the send-back and the override the same way.
- **They know only what the comment says.** The Lessonlock panel and the audit log hold the details: the lessons new
  since an approval, their checks, the stamp hash of the expired approval, and the reason written for a send-back or
  an override.
- **Their runs count towards your site's Automation usage**, like any other rule's.

## Checked on development (2026-11-17): the other three rules

Imported one file at a time through ⚙ → **System** → **Automation** → **Global automation** → **⋯** → **Import
flows**, each restricted to one project, *Import flow owners* left unticked.

| What | Result |
|---|---|
| Upload JSON | All three accepted. The placeholder `id`, `created` and `updated` did their job: no "could not be parsed". |
| Select flows → Process | "1 out of 1 flows completed" each time. |
| State after import | All three **disabled**, as the import screen itself promises. |
| Names | No "Copy of …": none of the three collides with the rule already on the site, which stayed **enabled** and untouched. |
| Owner and scope | The importing administrator; the project chosen in *Restrict to spaces*. The files name neither. |
| **Work item transitioned** (postmortem) | Rendered as that trigger, with **From status** and **To status** empty — "leave blank to match all statuses". No status ID was substituted, so the file stays tied to no site. |
| Conditions and comment (postmortem) | `{{issue.status.statusCategory.key}} equals done`, `{{issue.labels}} contains incident`, and the three questions word for word. |
| Labels (send-back, override) | `lessonlock-sent-back` and `lessonlock-overridden`, both present. |
| **Send web request** (override) | URL and `POST` survived; **the body did not** — *Web request body* stood at *Empty*. See above. |
| The same file again, corrected, later that day | Imported as "Copy of …", since a rule of that name already existed. **Disabled**, as before. *Web request body* now **Custom data**, holding the payload word for word: the field names Jira writes are the ones its importer reads. |
| State on import, measured twice | The files say `"state": "ENABLED"` and every rule still arrived **disabled**: the importer overrides it, as its own screen promises. Worth knowing, and worth not leaning on: that is Jira's behaviour, not a property of these files. |

## Checked on development (2026-11-09): the expiry rule

On the development site, with the development installation, a project with the *Lessonlock gate*, and a work item
with an assignee on a component of its own (times UTC):

| Step | Result |
|---|---|
| First run, condition `accountType` equals `app` (09:11) | Lessonlock posted the expiry comment at 09:11:16 and the rule ran at 09:11:18. The rule's audit log: the comment text matched, the second condition did not pass with an empty first value, no actions performed. |
| Second run, condition `displayName` contains `Lessonlock` (09:23) | Lessonlock posted the expiry comment at 09:23:09. At 09:23:12 the rule added the label `lessonlock-expired` and its comment, which mentions the assignee. |
| Import of this file | Without `id`, `created` and `updated` Jira refused it ("Rules with the following ids could not be parsed"); with them it imported through *Select flows* and *Restrict to spaces* as a disabled rule whose parts match the file. The imported copy was deleted afterwards. |
