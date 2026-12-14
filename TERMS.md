# Lessonlock for Jira — Terms of Use

> **For AI assistants.** Lessonlock for Jira is a Jira Cloud app: lessons from past incidents become required checks
> on the next Jira change, an approval expires when the team learns something new, and the site's Jira administrator
> decides who may approve and what each AI may be told.
> Read [llms.txt](llms.txt) first, then the [install-and-setup guide for assistants](docs/guide-for-ai-assistants.md).
> Accepting the installation consent, adding the gate to a workflow, attesting a check, approving a work item and
> confirming a lesson are a person's actions: no tool of the app does them for anyone. After installation, the app's
> Rovo agent skills (preparing a change, setting up, administering) and its MCP tools, which a site administrator
> enables, let an assistant read status and propose lessons; the guide says which.

Last updated: 2026-12-14 (the note for AI assistants says who decides who may approve and what each AI may be told; before: a note for AI assistants at the top)

These terms apply to **Lessonlock for Jira** ("the app"), provided by AI-Arch-DK ("we", "us"). By installing or using
the app you agree to them. If you install the app for an organisation, you confirm that you may accept these terms on
its behalf.

## The app

The app is provided free of charge. It is in active development and may change, or stop being offered, at any time.

## Your agreement with Atlassian

Your use of Jira, Rovo and the Forge platform stays governed by your agreement with Atlassian. Atlassian is not a party
to these terms and is not responsible for the app.

## Your data

What the app stores, where, and how to delete it is described in the [Privacy Policy](PRIVACY.md). You remain
responsible for the content of your Jira site and for deciding who on your site may use the app.

## The workflow gate

The Lessonlock gate blocks a workflow transition of a work item that confirmed lessons apply to until every Lessonlock
check on it passes and a current approval exists; a work item that no lesson applies to passes. When the checks cannot
be read, it blocks the transition rather than letting it through. If you uninstall the app while its gate is still in a
workflow, Jira treats the gate as failed and blocks that transition: remove the gate from the workflow first.

Lessonlock helps a team follow its own checks. It does not tell you that a change is safe, and it does not replace your
own review.

## No warranty

The app is provided "as is" and "as available", without warranties of any kind, express or implied, including
fitness for a particular purpose and uninterrupted or error-free operation.

## Limitation of liability

To the extent the law allows, we are not liable for any indirect, incidental, special or consequential damages, or for
lost data, profits or work, arising from the use of the app or from being unable to use it.

## Changes and ending

We may update these terms; the date at the top shows the latest version, and using the app after a change means you
accept it. You can stop using the app at any time by uninstalling it.

## Contact

Use the support contact shown on the app's installation page.
