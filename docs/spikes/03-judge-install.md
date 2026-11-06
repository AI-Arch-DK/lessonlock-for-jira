# Spike 03 — install by sharing link on a fresh free site (the judge's view)

Date: 2026-11-06. The same code as development 4.0.0, deployed to the **production** environment (production
version 2.0.0) and installed through the Developer Console sharing link on a **fresh free site** (Cloud Developer
bundle, no Rovo) by a **second Atlassian account** that is not a contributor of the app. Nothing was prepared on the
site beforehand: the account and the site were created minutes before the install.

## Steps and results

| # | Step | Result |
|---|---|---|
| 1 | `forge deploy -e production` | Deployed on the first try. Production has its own version line (2.0.0 while development is at 4.x). The CLI reports the version as **eligible for Runs on Atlassian**. |
| 2 | Developer Console → Distribution → Edit → **Sharing with anyone** | Sharing needs **Company/Department**, **Customer support contact** (email or URL), **Privacy policy** (URL) and the personal data declaration; Terms of service is optional. The link appears only after ticking **Install this app onto → Jira**. We declared "stores personal data: Yes" (the app keeps the account ID of the person who attested). |
| 3 | Open the link as the judge | The install page shows "By &lt;developer account display name&gt; (&lt;Company&gt;)", the vendor privacy policy and support links, a note that the vendor can read app logs, and one permission: **View Jira issue data** (`read:jira-work`). **Get app** → site picker that lists only sites where the user is an admin → **Install**. |
| 4 | Installation time | About **six to seven minutes** of "Installing…" (the install task stayed `RUNNING`, no errors) on a site created minutes earlier, then "Installation successful". The SQL migration ran on install (`migrations-applied: v001_spike_attestations` in the production logs). |
| 5 | First company-managed space | A fresh Cloud Developer site opens on the Service Management onboarding. Jira itself: sidebar → **Spaces +** → Software development → **Kanban** → *How your space is managed* = **Company-managed** (the field starts empty) → Next → skip invites. |
| 6 | Issue panel | On the work item, the app icon under the title → **Lessonlock**. First open showed "Loading Lessonlock" for a few seconds, then the check as **Open** (SQL read 773 ms). **"Rovo: not enabled on this site"** and no Rovo button — the panel works without Rovo, as designed. |
| 7 | Add the validator (by hand, as a judge will) | Space → **Project settings** → **Workflows** → **Edit workflow** (new editor) → **Text** view → transition **Done** (*Any status → Done*) → Rules → **Validate details** **+** → **Lessonlock gate** → Select → "This rule requires no configuration" → **Add** → **Update workflow**. It works on the default *Software Simplified Workflow*; no copy of the workflow was needed. |
| 8 | Gate | Backlog → Done without an attestation: **"Transition failed — Lessonlock: CHECKS_OPEN. "Migration sets lock_timeout" is not attested on PAYM-1. Attest it in the Lessonlock panel, then try again."** (validator 461 ms). **Attest** in the panel (522 ms), then Backlog → Done: allowed (validator 482 ms). |

## Side findings

- The install page and the installer's site picker belong to the account signed in to `developer.atlassian.com`.
  With two Atlassian accounts in one browser, switching the account on `id.atlassian.com` did not change the
  Developer Console session; opening `developer.atlassian.com/account/login` did. Judges will not hit this.
- The vendor line on the install page uses the developer account's display name. It is what judges see first.
- `forge install list -e production` did not show the judge's installation; the console's Installations page is the
  place to look. App logs of that site did reach `forge logs -e production`.
- The new Jira onboarding (role question, Quickstart panel) appears on the first visits of a new account and covers
  part of the work item view; it does not affect the app.

## Consequences for the build and the judges' instructions

- README testing steps: say that installation can take **several minutes**; use a **company-managed** space; give the
  validator path from step 7 word for word; say where the panel is (step 6); Rovo is optional.
- Before submission: replace the placeholder support contact and privacy policy with real pages (for example a
  `PRIVACY.md` in the public repository). The developer display name shown as the vendor now matches the Devpost
  profile name (changed 2026-11-06; the install page picked it up within minutes).
- "Stores personal data: Yes" is declared. Check what Forge expects from apps that store account IDs (personal data
  reporting for closed accounts) before the judged build. Done 2026-11-06: `docs/personal-data.md`; drafts of the
  policy and terms are `PRIVACY.md` and `TERMS.md`.
- The spike-only UI that judges would now see — "Attest again (duplicate test)", the "Last action" JSON, the
  "Rovo: …" and "Migrations applied" lines — goes before submission.
- Keep the same sharing link for the submission: **Generate new link** invalidates the old one.
- Editing the vendor details keeps the link. Checked 2026-11-06: the support contact was changed from a URL to an
  email address and saved ("Distribution controls updated"); the link stayed byte for byte the same, and the install
  page now shows "Support service desk" as a `mailto:` link.

## Not covered yet

- Uninstall from the judge's site (docs: the validator then evaluates to false).
- A judge's site with Rovo enabled, and a site on the plain Jira Free plan instead of the Cloud Developer bundle.
