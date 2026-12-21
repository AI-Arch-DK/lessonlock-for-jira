# Install Lessonlock for Jira

For the person who will install the app: a Jira administrator on the site. Fifteen minutes, most of it waiting.
Setting it up afterwards is [setup-admin.md](setup-admin.md), running it from then on is
[operate-admin.md](operate-admin.md), what the team does with it is [operate-user.md](operate-user.md), and the
ten-minute tour of the whole loop is the README's *Try it in ten minutes*.

Every step below ends with **the sign it worked**. Two of those signs look like failures and are not, which is the
main reason this page exists.

## Before you start

- **You are a Jira administrator** on the site. An app cannot be installed, and its workflow rule cannot be added,
  with less.
- **You have, or will create, a company-managed project.** Lessonlock scopes lessons by Jira component, and
  components exist only in company-managed projects. A project whose settings have no *Components* section is
  team-managed — the project a new site creates by its first-run wizard is one of those.
- **Nothing else is required.** No Rovo, no AI provider, no account anywhere else, no payment. Rovo, MCP clients,
  Confluence, drafting with Atlassian-hosted Claude and the Bitbucket companion are all optional. The MCP tools,
  Confluence, Atlassian-hosted Claude and the companion are off or absent until someone turns them on; on a site that
  has Rovo, the Lessonlock agent answers from the first minute within the AI access defaults (the full status and the
  incident text at `OPEN` and `FILTERED`), which you can switch off on the admin page's **Settings** tab.
- **What the app will store** is in [PRIVACY.md](../../PRIVACY.md): lessons, checks, attestations, approvals,
  settings and an audit log, with the Atlassian account IDs of the people who acted, in Forge SQL under your site's
  data residency. It stores no names or e-mail addresses from Jira profiles, and it calls nothing outside Atlassian.

## 1. Open the installation link

The link is `[install]` in the README (the same one is in the Devpost submission). It opens Atlassian's own
installation page for the app: **Get app** → pick your site → **Install**.

The site picker lists only the sites where the account signed in to that page is an administrator ("This only lists
sites that you are an admin of"). If your site is missing, the browser has the page open under another Atlassian
account than the one that administers your site: open the link in a private window and sign in with that one (seen
on 2026-12-21).

**What the installation page asks for**, so that it is not a surprise. The page lists it itself, in its
*Permissions* section before **Get app**; the dialog after **Get app** holds the site picker and **Install** (seen on
2026-12-21):

| On the page | What it is for |
|---|---|
| *View Jira issue data* | reading work items: their description, components, labels, fields and status |
| *Create and manage issues* | the comment Lessonlock posts when an approval expires, and the sample work items it can create for you |
| *Personal data reporting API* | reporting the account IDs it stores to Atlassian, as an app that stores them must |

That is all three scopes the app asks for. It asks for no outbound network permission, which is why nothing it reads
can leave Atlassian.

**The sign it worked:** the page says *Installation successful* and the app appears under **Connected apps** in
Atlassian Administration. The dialog may still say *Installing…* when the app is already there (seen on a demo site on
2026-12-09); after two minutes, look for it under **Connected apps** or open the admin page's address (step 4).

## 2. Know which version you are accepting

Forge tells you, in the installation dialog, whether a version needs your consent again later:

- A **minor** version installs and upgrades silently. Most of Lessonlock's versions are minor.
- A **major** version — a new scope, or a new module of certain kinds — has to be accepted by **every**
  administrator of every site that has the app, which is why the app has asked for no new scope since 2026-11-06.
  One module in the app is major by the platform's rules: the optional *Draft lessons with Atlassian-hosted Claude
  (Forge LLM)*, which arrives off and does nothing until an administrator switches it on. It shipped as version 4.0.0
  on 2026-12-03, and the sites that already had the app were upgraded to it without being asked again: Atlassian
  allows that for a major version that adds no scope and no outside call. If you install now, it is part of your
  first install.

Nothing is required of you here; it is worth knowing so that a later "accept the update" is not a surprise.

## 3. Wait one minute

The app creates its own database on the installation. It takes about a minute, and during that minute the admin page
cannot load.

**Two signs that look like failures and are not:**

- Opened **before** the installation finishes, the admin page's short address answers a **plain Jira 404**. That
  means *the app is not there yet*, not *the app is broken*.
- Opened in the minute **after**, the page says **Lessonlock could not load**. That is the database being created.

Wait, then reload: each load of the admin page queues the app's migrations again. If *Lessonlock could not load*
survives several minutes, open the Lessonlock panel on any work item once (the apps icon under the title, tooltip
*View app actions* → **Lessonlock**): the panel and the admin page are what queue the migrations, and either one will
start them.

## 4. Find the admin page

App management lives in Atlassian Administration, not in Jira's own menus — Jira's *Manage apps* page is a banner
now. The way through the menus therefore needs a site or organization administrator: Atlassian's documentation gives
the *Connected apps* page to organization, site and unit admins and says that an administrator of one app, Jira's
included, has no access to Atlassian Administration (read on 2026-12-20; not tried with such an account). The page's
own address, below, needs only a Jira administrator.

**Jira Settings** (⚙) → **Marketplace apps** (older sites: **Apps** → **Manage apps**) → the banner
*App management has moved* → **Take me there** (it opens your site's **Connected apps** in a new tab) → the row
*Lessonlock for Jira* → **View app details** → the **Connections** tab → the row *Jira* → **⋯** → **Get Started**
(the same page is also offered as **Configure**). Until December the ⋯ sat on the app's own row; on 2026-12-09, on
three sites, it had moved to the *Jira* row of the **Connections** tab. In Atlassian Administration's own menus,
*Connected apps* sits under the site's **Site settings**, not under the organization's **Apps**.

The short address, worth a bookmark:

```
https://<your-site>.atlassian.net/jira/settings/apps/get-started/ab5f4b17-f016-4e94-b4ac-e2f8bb5fc8a6/5025cf97-9360-4619-ab60-69f08ff25165
```

**The sign it worked:** a page headed *Lessonlock* with six tabs — *Get started*, *Settings*, *Bitbucket*,
*Audit log*, *AI usage*, *Lesson map* — and a checklist with a **Refresh the checklist** button. Keep it open; the
setup guide works through that checklist.

## If something is wrong

| What you see | What it means | What to do |
|---|---|---|
| A plain Jira 404 at the short address | the app is not installed, or the install has not finished | finish the install, then reload |
| *Lessonlock could not load* | the database is still being created | wait a minute and reload; then open the panel on any work item once |
| The app is not under **Connected apps** | the installation did not complete, or it went to another site | open the installation link again and check which site it offers |
| *Some apps are blocked by your admin in this space* on a work item, and no Lessonlock panel offered there at all | an organization data security policy can block apps per project | Atlassian Administration → **Security** → **Data protection** → **Data security policy** → *Marketplace and custom app access*; use a project the policy does not cover |
| You cannot reach Atlassian Administration | you are not a site or organization administrator: a project administrator, or an administrator of Jira alone, has no access to it (Atlassian's documentation, read on 2026-12-20) | open the admin page by its address if you are a Jira administrator; for *Connected apps* — installing, the MCP tools, the Confluence connection, uninstalling — ask a site or organization administrator |

## Uninstalling, if you are only trying it

Remove the **Lessonlock gate** from any workflow **before** you uninstall the app (Atlassian Administration →
**Connected apps** → *Lessonlock for Jira* → **View app details** → **Uninstall**). A rule left behind by an app
that is gone shows as *Unavailable rule* and makes every transition through it fail, which looks like Jira breaking
rather than a leftover. Removing it is the way you added it, backwards: edit the workflow → the transition →
**Rules** → under *Validate details*, the **⋯** beside *Lessonlock gate* → **Delete rule** → **Update workflow** (seen
on 2026-12-21). If the rule is left behind anyway, an administrator deletes it the same way — reinstalling the app by
the same link also revives it by itself, about a minute after the install.

Uninstalling deletes Lessonlock's data: its lessons, approvals, settings and audit log. The sample work items stay,
because they are ordinary Jira work items.
