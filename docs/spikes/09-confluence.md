# Spike 09 — Confluence: propose a lesson from selected text

Date: 2026-11-08. Question: can a person select a sentence in a postmortem page in Confluence, choose **Propose as
lesson** from the context menu, pick the incident in Jira, and get a proposal in Lessonlock with the sentence quoted
verbatim and the page as its source — without a new scope, so without reading the page body? The proposal would carry
its provenance (decision J) and be grounded by construction (A7: the quote is what the person selected); the secret and
personal data scan runs as for any lesson, and a person confirms it in the panel as before. Whether the feature ships
is decided on this spike's result.

Status: **done 2026-11-08.** The live run used a separate throwaway Forge app: Lessonlock's development environment
was not deployed with Confluence, because of the reversibility question (1) and the `rovo:mcp` issue (5). The
throwaway app was built outside this repository, registered, deployed, installed and deleted afterwards.

**Result in short:** feasible without a new scope and as a minor version. A Confluence context-menu module of the Jira
app gets the selection and reaches the Jira installation's own Forge SQL database and Jira's REST API as the user;
adding and removing Confluence as an optional app is a minor change per environment. Two cautions: the `rovo:mcp`
issue while Confluence is connected (until Atlassian's fix), and a multi-app app can be listed on the Marketplace only
as a paid app (decision F: no listing before the judging ends).

## Sources (read 2026-11-08)

- App compatibility, updated 2026-10-30: <https://developer.atlassian.com/platform/forge/app-compatibility/>
- Migrating a Forge app to support multiple Atlassian apps, updated 2026-10-30:
  <https://developer.atlassian.com/platform/forge/migrating-a-forge-app-to-support-multiple-atlassian-apps/>
- Tutorial, Part 1 (updated 2026-10-30) and Part 3 "Add support for Jira as an optional Atlassian app":
  <https://developer.atlassian.com/platform/forge/build-an-app-compatible-with-confluence-and-jira/>,
  <https://developer.atlassian.com/platform/forge/add-support-for-jira-as-an-optional-atlassian-app/>
- Module `confluence:contextMenu`, updated 2026-10-09:
  <https://developer.atlassian.com/platform/forge/manifest-reference/modules/confluence-context-menu/>
- Forge SQL, updated 2026-06-17: <https://developer.atlassian.com/platform/forge/storage-reference/sql/>
- "Install once, use everywhere", Atlassian blog, 2026-04-27:
  <https://www.atlassian.com/blog/development/multiple-app-compatibility>
- Community thread 103670, 2026-11-03: `rovo:mcp` external endpoint refuses tools while the app is connected to Jira and
  Confluence: <https://community.developer.atlassian.com/t/103670>
- `@forge/api` 8.4.0 (the version the app pins): `getAppContext().installation` carries the installation's `contexts`;
  `asUser()` and `asApp()` have `withContext(contextAri)` with `requestJira` and `requestConfluence`.

## Answers from the documentation

1. **Manifest and version.** Under `app`:

   ```yaml
   compatibility:
     jira:
       required: true
     confluence:
       required: false
   ```

   "Any changes to the required Atlassian app is a minor version change unless elevated permissions or egress are
   added"; adding an optional app is minor "as long as no new scopes are added". `forge lint -e production --verbose`
   on Lessonlock's manifest with Confluence added (2026-11-08): `MAJOR_VERSION_RULE` → *minor*, change `extensions` added `confluence:contextMenu`;
   no system user change; manifest valid. A function key of 25 characters was refused as *Function key too long*; the
   probe uses `cf-probe`. A development deploy does not change the production manifest (the same lint, run on
   Lessonlock's own manifest).
   **Reversibility is unclear.** The migration guide says "Once an app supports more than one Atlassian app, it cannot
   be migrated back to only supporting a single Atlassian app whilst there are existing installations", while its own
   table lists "Remove an optional Atlassian app" as a minor change without that condition; whether this holds per
   environment or for the whole app is not said. To uninstall, the app must be uninstalled from every optional app
   before the required one. The required app cannot change while installations exist. On the Marketplace a multi-app
   app can only be paid (decision F: no listing before the judging ends).
2. **The context menu.** `confluence:contextMenu` is GA: "displays an entry in the context menu when a user selects
   some text on a page or blog" and renders in an inline dialog. Its context: `selectedText`, `content.id`,
   `content.type` (page, blogpost), `content.subtype`, `space.id`, `space.key`, `location` (the full URL of the page).
   No length limit is documented. **Live: `location` does not arrive** (the page's address is built from `siteUrl` and
   the content ID); the resolver's context has `accountId` and `cloudId` (Results).
3. **Jira from a Confluence module.** Part 3 of the tutorial calls `requestJira` from a module of the other app once
   the app is installed in both. The probe tries `asUser().requestJira`, `asApp().requestJira` and both through
   `withContext(<the Jira context of the installation>)` on an incident key, and records only HTTP statuses. The app's
   scopes `read:jira-work` and `write:jira-work` cover reading the incident and writing a property on it.
4. **One database or two — not settled by the documentation.** The Forge SQL page (2026-06-17): "Data stored by your
   Forge app for one Atlassian app is not accessible from other Atlassian apps. For example, data stored in Jira is not
   accessible from Confluence or vice versa." The newer migration guide (2026-10-30) mentions "cross-Atlassian app
   storage calls" (`@forge/api` 5.1.1 or later) and App compatibility says "data from all optional Atlassian apps will
   be associated with the pinned location of the required Atlassian app"; the runtime describes one installation with
   several contexts. **Live: one database** — the Confluence module reads the rows the Jira side wrote (Results).
5. **`rovo:mcp` with Confluence connected.** Thread 103670 (an app with Jira required and Confluence optional,
   production): once Confluence is connected, the external MCP endpoint answers "App … is not allowed to expose its
   tools over the external MCP endpoint on this site" although *Enable tools* shows enabled. Atlassian (2026-11-05):
   "unintended behaviour for a cross context apps with the `rovo:mcp` module", root cause found, fix rolling out.
   Workaround from the thread: disconnect Confluence, switch the tools off and on, connect Confluence again; or enable
   the tools before connecting Confluence.
6. **A site without Confluence.** Optional apps "are not connected by default"; an admin connects them in Atlassian
   Administration (Connected apps → **Connect**). Existing Jira installations stay as they are ("Admins do not need to
   reinstall or reconnect the app in the required Atlassian app"); the Jira installation link does not change.

## The throwaway probe app

*Lessonlock Confluence probe*, a separate Forge app (its own App ID), kept outside this repository and deleted after
the spike. `nodejs24.x`, the same pinned `@forge` packages as Lessonlock; scopes `read:jira-work` and `write:jira-work`
(the latter only for the fallback below); a Forge SQL module; Jira required, Confluence optional.

- Jira issue panel, **Write a row**: applies the migration `v001_probe_rows`, inserts one row, and shows the row count,
  the migrations and the entity property `lessonlock-probe` of the work item (written by the Confluence side).
- Confluence context menu (a selection on a page): an incident key → **Probe** returns the context's keys, the
  selection's length (never its text, the page URL or an account ID), the module type, a hash of the installation ID and
  the kinds of its contexts, the migrations and `SELECT COUNT(*) FROM probe_rows` (a number: the Jira installation's
  database; *no such table*: a database of its own), and the HTTP statuses of `asUser()` and `asApp()` `requestJira`,
  plain and through `withContext(<the Jira context>)`. **Probe and write a property** also writes the entity property
  on the incident as the user: the fallback if the databases are apart (Jira checks the edit permission; the Jira side
  would import the proposal with the scan and the quote).

## Live run (plan)

1. Register the app, deploy development, install it on the demo site (Jira and Confluence), then into
   Confluence (`forge install -e development -p confluence`).
2. Jira: **Write a row** on an incident → 1 row, `v001_probe_rows` applied.
3. Confluence: select a sentence on a page → the menu entry → the incident key → **Probe**: the context keys, the
   selection length (also a passage of several thousand characters, for the limit), the installation's contexts, the
   row count and the four Jira statuses; again with a key the person cannot see (404 expected as the user).
4. **Probe and write a property**, then **Write a row** in Jira: the property shows there.
5. Reversibility: (a) `forge deploy -e production` of the same app without Confluence in the manifest, with no
   production installations — does the multi-app state belong to the environment or to the app? (b) `forge deploy -e
   development` without Confluence while the development installation exists — refused, or a minor version?
6. Uninstall (Confluence first, then Jira) and delete the app.
7. Not on the probe: Lessonlock's MCP tools with Confluence connected (issue 5) — only after Atlassian's fix, if the
   feature ships.

## Results (live, 2026-11-08, times UTC)

Environment: *Lessonlock Confluence probe*, development 2.0.0, on the demo site with Rovo (Jira and Confluence),
installed into Jira and then into Confluence (`forge install --product jira`, then `--product confluence`). `forge
install list` shows one installation, *Jira (required)*; at run time its `contexts` are `[jira, confluence]`.

| Step | Result |
|---|---|
| Jira panel, **Write a row** (18:52:05) | migrations `[v001_probe_rows]`, row written, rows 1; entity property 404 (none yet). |
| Confluence, the menu entry | Appears as *Lessonlock Confluence probe (Development)* in the ⋯ menu of the toolbar that pops up over a selection. The toolbar appeared when the text was selected by dragging the mouse; a triple click did not bring it up. The dialog showed *Selected: 161 characters*. |
| **Probe and write a property** on an incident (18:53:36) | Context keys: `accountId, accountType, appVersion, cloudId, content, contentId, environmentId, environmentType, extension, installContext, installation, jobId, license, localId, moduleKey, siteUrl, space, spaceKey, type, userAccess`. Extension keys: `content, selectedText, space, type`; `type` `confluence:contextMenu`; selection 161 characters; content type `page`; content ID and space key present; **no `location`**. |
| The database | From the Confluence module: migrations `[v001_probe_rows]`, rows 1 — **the Jira installation's database**. |
| Jira from the Confluence resolver | `asUser().requestJira` 200, `asApp().requestJira` 200, and both through `withContext(<the Jira context>)` 200: no `withContext` is needed. |
| The fallback (entity property) | `PUT` as the user 201, through `withContext` 200. Not needed, since the database is shared. |
| Reversibility (a) | Production of the same app deployed **without** Confluence in its manifest while development held the Jira + Confluence installation: succeeded (its first production version, so lint called it major, as for any first version). |
| Reversibility (b) | Development deployed again **without** Confluence while its installation existed: lint *minor*, deploy 2.1.0 succeeded; the Developer Console then showed *Compatible with Jira REQUIRED*. |
| Clean-up | The test property deleted (204, then 404); the app uninstalled and deleted in the Developer Console. |

So optional Confluence is added and removed as a minor change, per environment; what the Confluence side of an
installation shows after the removal was not looked at.

Not exercised: a person who cannot see the work item (a 403 or 404 from `asUser` is expected), and `rovo:mcp` with
Confluence connected (the probe has no `rovo:mcp`; thread 103670 is an acknowledged issue with a workaround).

## Estimate and what changes if it ships

Design (no new scope, minor version, no AI involved: a person picks the text and writes the lesson):

- **Manifest:** `compatibility` (Jira required, Confluence optional) and a `confluence:contextMenu` module *Propose as
  Lessonlock lesson* (UI Kit; a function key of at most 20 characters).
- **Dialog:** the selection as the quote (cut at the lesson limit, with a note), the incident picked by key or by a
  search of incidents the person can see (as the user), the lesson's wording prefilled from the selection and editable,
  the components of the incident to choose from.
- **Resolver:** the edit permission on the incident as the user (`EDIT_ISSUES`, as for every proposal); the secret and
  personal data scan of decision J (a secret blocks, personal data is flagged); the lesson stored as *proposed* with
  extractor `confluence`, the quote verbatim and the page as its source (content ID, space key, and the address built
  from `siteUrl`; one new column for the page reference, migration v023: v020–v022 are the companion keys); marked found in its source by construction —
  the quote is what the person selected — and never sent to an AI client. Audit `LESSON_PROPOSED` with the page ID and
  space key, not the text.
- **Jira side:** the panel and the export show *(from a Confluence page)* with a link; confirmation, the gate and the
  approvals are unchanged.
- **Tests:** the dialog's input rules, the scan, the stored provenance, the audit line; a live run on development with
  Confluence connected.

Effort: about 1.5 to 2 days, including the live run and the documents.

Documents: README — an optional section *From a Confluence postmortem* (an admin connects Confluence under Atlassian
Administration → Connected apps → Lessonlock → **Connect**; the steps; the `rovo:mcp` workaround until Atlassian's fix:
enable the tools before connecting Confluence, or switch them off and on). PRIVACY — the selected text is stored as the
lesson's quote with the page's ID, space key and address, and nothing else is read from Confluence; the person who
proposed it is recorded as for any lesson. The Jira app keeps working the same on a site without Confluence or without
the connection; the installation link does not change.

Open before shipping: Atlassian's fix for `rovo:mcp` with Confluence connected (or the workaround
in the judges' instructions); whether the judges' instructions should mention Confluence at all, since their site may
not have it.
