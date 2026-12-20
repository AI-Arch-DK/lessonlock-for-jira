# Lessonlock for Jira — the Forge app

What the app does and how to try it: the [repository README](../README.md).

## Requirements

- Node.js 24 and the Forge CLI 16 or later (`npm install -g @forge/cli`; CLI 15 rejects the manifest's `app.rovo` block), signed in with `forge login`.
- To deploy your own copy: `forge register` gives the app a new ID in your Developer Space; the `app.id` in
  `manifest.yml` belongs to the authors' app.

## Commands

```
npm ci            # dependencies
npm test          # unit tests of src/core (node --test)
npm run lint      # eslint
forge lint        # manifest and module checks
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

A deploy that adds a scope is a major version: `forge deploy --approve MAJOR_VERSION_RULE`, then
`forge install --upgrade` on every site.

## Layout

- `src/core/` — pure functions without Forge imports, unit-tested: `adf.js` (description text), `extract.js`
  (postmortem → proposed lessons), `evaluate.js` (the gate decision), `notice.js` (expiry comment), `disclosure.js`
  and `privacy.js` (what an AI client is told), `personal.js` (personal data reporting), `sample.js`, `audit.js`.
- `src/store/` — Forge SQL. `schema.js` holds the migrations; never edit a deployed one, add a new one. No
  transactions: one statement per call, history kept with `active = 1 / NULL` and UNIQUE keys.
- `src/resolvers/` — `index.js` (issue panel), `admin.js` (admin page), `common.js` (shared wrapper and messages).
- `src/frontend/` — UI Kit: `index.jsx` (issue panel), `admin.jsx` (admin page).
- `src/service.js` — reads a work item and evaluates it; the validator (`gate.js`), the panel, the Rovo action and
  the MCP tool (`rovo.js`) and the expiry job (`expiry.js`) all go through it.
- `src/lifecycle.js` — install/upgrade events enqueue the migrations; the panel catches up when a deploy sent no event.
- `src/personal.js` — the daily personal data job.

Design and rules: `../docs/design/core-loop.md`.
