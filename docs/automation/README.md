# Jira Automation template: when an approval expires

An optional, no-code complement to Lessonlock (decision K). Lessonlock needs no Automation: the gate checks every
transition live, and when a newly confirmed lesson expires an approval, Lessonlock comments on the work item. This
template lets a team react to that comment in Jira Automation: it adds the label `lessonlock-expired` and mentions
the assignee. Change it as you like; nothing in Lessonlock depends on it.

File: [`lessonlock-approval-expired.json`](lessonlock-approval-expired.json), one rule in Jira Automation's import
format. It holds no account ID, no project and no site. Its `id`, `created` and `updated` are placeholders: Jira's
import refuses a rule without them ("Rules with the following ids could not be parsed"), whatever their values, and
gives the imported rule its own.

## What the rule does

| Part | Setting |
|---|---|
| Trigger | **Work item commented** |
| Condition | `{{comment.body}}` contains `Lessonlock: KNOWLEDGE_CHANGED` |
| Condition | `{{comment.author.displayName}}` contains `Lessonlock` |
| Action | **Edit work item**: Labels, add `lessonlock-expired` |
| Action | **Comment on work item**: mentions the assignee, if there is one, and says that the approval expired because the team confirmed a new lesson for one of the work item's components; *Prevent duplicates* on |

## Why these conditions

- The first paragraph of Lessonlock's expiry comment is the gate's own message, and it begins with
  `Lessonlock: KNOWLEDGE_CHANGED.` (`jira-app/src/core/evaluate.js`, `jira-app/src/core/notice.js`; a unit test keeps the
  message and this file in step). Lessonlock posts that comment **as the app**, whose display name is *Lessonlock for
  Jira*.
- The second condition looks at that name. The more natural `{{comment.author.accountType}}` equals `app` does not
  work: in a rule that smart value is empty, so the condition never passes (the rule's audit log on 2026-11-09). A
  person who quotes the text in a comment of their own passes the second condition only if their display name
  contains *Lessonlock*.
- The other comment Lessonlock writes, a reviewer's reason for sending a work item back, is posted as the reviewer
  and begins with `Sent back in Lessonlock:`, so it does not match either.
- The rule's own comment does not contain the text, and the rule does not let other rules trigger it, so it cannot
  set itself off.
- Lessonlock posts one expiry comment per expired approval, and none on a work item that is already done.

## Import it

Atlassian's page *Import and export Jira automation flows* (read 2026-11-09), and the steps as followed on a
development site the same day:

1. You need to be a Jira **global administrator**. Import is on the global automation page only; a project's own
   *Automation* settings have no import.
2. **Jira settings** (⚙) → **System** → in the side menu, **Automation** → **Global automation** → **⋯** (More
   actions) in the top right corner → **Import flows**.
3. **Upload JSON**: `lessonlock-approval-expired.json`.
4. **Select flows**: tick the rule, then **Restrict to spaces** (Jira may call projects *spaces*, as it did on that site) and
   choose the projects whose workflows use the *Lessonlock gate*; the file names none. Leave *Import flow owners*
   unticked: the file names no owner, so you become the rule's owner.
5. **Next** → the import processes the rule ("1 out of 1 flows completed"). If a rule of the same name already exists,
   the new one is called *Copy of …*.
6. Imported rules start **disabled**. Open the rule, read it through, and turn it on.

## What to change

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

## Why no status change

Workflows differ from project to project, and a rule that moves work by itself moves it without a person deciding.
The release transition is already blocked by the gate until the new checks pass and someone approves the work item
again, so the label and the mention are enough to make the expiry visible on a board.

## What it does not do

- **It does not replace the gate.** The gate checks every transition live; the rule reacts to a comment after the
  fact. Whether the rule is on, off, out of Automation usage or deleted, the gate decides the same way.
- **It knows only what the comment says.** The Lessonlock panel and the audit log hold the details: the lessons new
  since the approval, their checks, and the stamp hash of the expired approval.
- **Its runs count towards your site's Automation usage**, like any other rule's.

## Checked on development (2026-11-09)

On the development site, with the development installation, a project with the *Lessonlock gate*, and a work item
with an assignee on a component of its own (times UTC):

| Step | Result |
|---|---|
| First run, condition `accountType` equals `app` (09:11) | Lessonlock posted the expiry comment at 09:11:16 and the rule ran at 09:11:18. The rule's audit log: the comment text matched, the second condition did not pass with an empty first value, no actions performed. |
| Second run, condition `displayName` contains `Lessonlock` (09:23) | Lessonlock posted the expiry comment at 09:23:09. At 09:23:12 the rule added the label `lessonlock-expired` and its comment, which mentions the assignee. |
| Import of this file | Without `id`, `created` and `updated` Jira refused it ("Rules with the following ids could not be parsed"); with them it imported through *Select flows* and *Restrict to spaces* as a disabled rule whose parts match the file. The imported copy was deleted afterwards. |
