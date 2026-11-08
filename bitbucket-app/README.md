# Lessonlock for Bitbucket

The companion app of [Lessonlock for Jira](../README.md) for Bitbucket Cloud. It brings the Lessonlock gate to pull
requests: a merge check passes only when every Jira work item a pull request names is cleared by Lessonlock (or no
lesson applies to it), a card on the pull request shows the reason code of each item, and *Merge with Lessonlock*
merges as the app on branches where only the app may merge. How it talks to the Jira app, and why only a reason code
ever crosses: [docs/design/bitbucket-companion.md](../docs/design/bitbucket-companion.md).

## Layout

```
manifest.yml          merge check, workspace settings page, pull request card, pull request action
src/core/             pure logic: work item keys in a pull request, the signed request, the verdict, the dry run summary,
                      who may reach which resolver and where a pull request lives (access.js)
src/settings.js       Forge KVS: the pairing (code as a secret), options, repository → workspace
src/bitbucket.js      Bitbucket REST as the app or the user
src/jira.js           one signed question to the Jira app's static web trigger
src/evaluate.js       read the pull request, collect keys, ask Jira, decide
src/check.js          the merge check handler
src/resolvers.js      behind the three UI modules, including the dry run
src/frontend/         UI Kit: settings page, card, merge dialog
test/                 unit tests (node --test); protocol.test.mjs checks the channel against the Jira app's code
```

Who may change the settings: Bitbucket shows the workspace settings page to workspace admins only, and the page has a
resolver function of its own (`settings-resolver`) that refuses calls from other modules, so the pull request card and
the merge action, which anyone who sees a pull request can open, cannot reach the pairing or the options. The card and
the merge action name the repository by the UUID in their context, never by the page address.

## Development

Node 24 and the Forge CLI, as for the Jira app:

```
npm ci && npm test && npm run lint && forge lint
```

Deploying to a workspace: `forge deploy -e development`, then `forge install --product bitbucket -e development --site https://bitbucket.org/<workspace>`
(or `forge install --upgrade` after a scope change). The app needs `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`
(for *Merge with Lessonlock*), `read:repository:bitbucket` (the user's write permission before a merge), `storage:app`
(the pairing) and egress to `*.webtrigger.atlassian.app` (the Jira app's web trigger), so it is not eligible for Runs on
Atlassian; the Jira app is. What was verified live: [docs/spikes/06-companion-channel.md](../docs/spikes/06-companion-channel.md).

## Setting it up on a workspace

0. Install the companion on the workspace with its installation link (in the root README, section "With Bitbucket"); the
   Jira admin page's Bitbucket tab links to it too.
1. In Jira, on the Lessonlock admin page, tab **Bitbucket**: copy the address.
2. In Bitbucket: **Workspace settings** → **Forge apps** → **Lessonlock**: paste it, **Save address**, **Create key
   pair**, copy the public key; in Jira, on the same tab, paste the key with the workspace's name, **Add companion key**,
   compare the fingerprints; then **Test connection** here. The private key stays in this app's secret store.
3. Optional: on the same page, **Dry run** → choose a repository → what the check would report for its open pull
   requests, with nothing added or written.
4. **Workspace settings** → **Workflow** → **Custom merge checks**: enable, then in a repository add **Lessonlock
   clearance** (on Bitbucket Premium tick *Required*; on Free and Standard the check warns).
5. For a gate on any plan: **Repository settings** → **Branch restrictions** → the protected branch → *Merge access via
   pull requests* → only **Lessonlock for Bitbucket** (keep an admin there if you want a bypass). People then merge with
   **Merge with Lessonlock** in the pull request's ⋯ menu; the app merges only when every work item is cleared.

Work items are found the way Bitbucket links them: keys like `PAY-48` in the source branch name, the title, the
description and the commit messages, up to 20 per pull request.

License: [Apache License 2.0](../LICENSE).
