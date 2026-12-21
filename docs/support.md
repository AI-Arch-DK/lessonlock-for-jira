# Lessonlock for Jira: support

Lessonlock for Jira is a Forge app for Jira Cloud. *Lessons from past incidents become required checks on the next
Jira change. An approval expires when the team learns something new, and you decide who may approve and what each AI
may be told.*

## Contact

Write to the support contact shown on the app's installation page (the "Get app" page that the installation link
opens). Put the details listed under *What to include in a report* in the first message, so that nobody has to ask for
them.

## Where to look first

- [README](../README.md#try-it-in-ten-minutes): what the app does and a ten-minute walkthrough on sample data.
- [Install, for an administrator](guides/install.md): the permissions the installation page asks for, what a major version means, and the two
  signs that look like failures and are not.
- [Set up, for an administrator](guides/setup-admin.md): the component, the gate in the workflow, every setting.
- [Running it, for an administrator](guides/operate-admin.md): each tab of the admin page, and what to do when the
  gate blocks for a reason that is not a check.
- [Working on a work item, for the team](guides/operate-user.md): the panel, its buttons, and what to do about each
  reason code.
- [Reason codes](../README.md#reason-codes): what the gate's answer means.
- [Who may do what, and what AI may be told](../README.md#who-may-do-what-and-what-ai-may-be-told): who confirms,
  approves, sends back, revokes and overrides, and what each kind of AI client may read, with the defaults.
- [Bitbucket companion](../README.md#with-bitbucket-optional): the separate app for pull requests, and how it is
  paired with the Jira app.
- [Guide for AI assistants](guide-for-ai-assistants.md) and [llms.txt](../llms.txt): for an assistant that helps
  someone install and set the app up.
- [Privacy Policy](../PRIVACY.md) and [Terms of Use](../TERMS.md).

## What to include in a report

- The date, and the app's version if you can see it: the Lessonlock admin page does not show one; Atlassian
  Administration → **Connected apps** → *Lessonlock for Jira* → **View app details** is where Atlassian describes the
  installed app.
- The reason code the gate or the panel showed, for example `CHECKS_UNVERIFIABLE`, and the work item's key.
- The stamp hash, if the message quotes one.
- The time of the audit log entry that matches, from the admin page's *Audit log* tab.
- What you did just before, and what you expected to happen.

Do not paste a lesson's text, an incident's text, a token or a password into a report; the reason code and the times are
enough to find the entry.
