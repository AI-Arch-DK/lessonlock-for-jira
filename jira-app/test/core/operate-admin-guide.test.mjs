import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { CODES } from '../../src/core/codes.js';
import { COVERAGE, STALE_DAYS as COVERAGE_STALE_DAYS } from '../../src/core/sightings.js';
import { BYPASS_WINDOW_MS } from '../../src/core/bypass.js';
import { MAX_REASON, MIN_REASON, OVERRIDE_HOURS } from '../../src/core/override.js';
import { APPROVER_OPTIONS, APPROVER_PERMISSIONS } from '../../src/core/approver.js';
import { LESSON_SCOPES } from '../../src/core/scope.js';
import { AI_DEFAULTS } from '../../src/core/aicontrols.js';
import { FORGE_LLM_DEFAULTS, FALLBACK_MODEL, MODEL } from '../../src/core/forgellm.js';
import { MAX_ACTIVE_GATEWAYS, MAX_SKEW_SECONDS } from '../../src/core/gateway.js';
import { MAX_COMPANION_KEYS } from '../../src/core/companion.js';
import { EXPORT_DAYS, EXPORT_LIMITS, AUDIT_CSV_HEADER } from '../../src/core/export.js';
import { USAGE_DAYS, USAGE_ROW_LIMIT } from '../../src/core/aiusage.js';
import { BUDGET_WARN, CHARS_PER_TOKEN, LATEST_CALLS, MAX_PRICE, MAX_PRICED_MODELS } from '../../src/core/aicost.js';
import { CLEARANCE_READ_LIMIT, STALE_DAYS as MAP_STALE_DAYS } from '../../src/core/lessonmap.js';
import { APP_ROLE, RECIPIENTS } from '../../src/core/appaccess.js';
import { DEFAULT_PRIVACY_LEVEL } from '../../src/core/privacy.js';

// The administrator's guide (docs/guides/operate-admin.md) and the admin
// skill (skills/lessonlock-admin/SKILL.md) name tabs, settings, lozenges,
// codes and limits. The code owns every one of those names; this test keeps
// the two texts from drifting away from it, as adminpage.test.mjs does for
// the page and the README. The rule since 2026-11-22: one fact, one place;
// tests hold the names in the code.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const page = read('../../src/frontend/admin.jsx');
const resolvers = read('../../src/resolvers/admin.js');
const auditSource = read('../../src/core/audit.js');
const settingsStore = read('../../src/store/settings.js');
const guide = read('../../../docs/guides/operate-admin.md');
const skill = read('../../skills/lessonlock-admin/SKILL.md');
const readme = read('../../../README.md');
const manifest = parse(read('../../manifest.yml'));
const flat = (text) => text.replace(/\s+/g, ' ');
const both = [['the guide', flat(guide)], ['the skill', flat(skill)]];

// --- Tabs -------------------------------------------------------------------

const TABS = [...page.matchAll(/<Tab>([^<]+)<\/Tab>/g)].map(([, name]) => name);

test('the six tabs of the page are the guide\'s sections, in the page\'s order, and the skill names them all', () => {
  assert.deepEqual(TABS, ['Get started', 'Settings', 'Bitbucket', 'Audit log', 'AI usage', 'Lesson map']);
  const headings = [...guide.matchAll(/^## (.+)$/gm)].map(([, name]) => name);
  const tabHeadings = headings.filter((name) => TABS.includes(name));
  assert.deepEqual(tabHeadings, TABS, 'one level-two heading per tab, in the order of the TabList');
  for (const tab of TABS) assert.ok(flat(skill).includes(`**${tab}**`), `the skill names the tab ${tab}`);
});

// --- Settings: labels, options and defaults --------------------------------

// Every label the guide and the skill set in bold as a setting must be a label
// of the page, word for word.
const SETTING_LABELS = [
  'Allow one person to confirm their own proposals and approve their own work items (single-user sites)',
  'Allow project admins to override a block',
  'Who may approve and send back',
  'Lessons apply',
  'Apply the gate to sub-tasks',
  'Detect transitions that bypass the gate',
  'Work item types',
  'Labels, separated by commas',
  'AI assistants may use Lessonlock',
  'AI requests per day for this site (0 = no limit; the day starts at 00:00 UTC)',
  'Draft lessons with Atlassian-hosted Claude (Forge LLM)',
  'Forge LLM calls per day for this site (0 = no limit; the day starts at 00:00 UTC)',
  'Projects without a level',
  'Monthly budget in US dollars, for a warning on the AI usage tab from 80 % (0 = none)',
  'Public key of the companion (43 characters, from its settings page in Bitbucket)',
  'Name (the Bitbucket workspace)',
];

test('every setting label the guide names in bold is a label on the page', () => {
  for (const label of SETTING_LABELS) {
    assert.ok(page.includes(`>${label}</Label>`), `the page has the label "${label}"`);
    assert.ok(flat(guide).includes(`**${label}**`), `the guide names "${label}" in bold`);
  }
});

test('the skill\'s table names the settings by the page\'s labels', () => {
  for (const label of [
    'Allow one person to confirm their own proposals and approve their own work items (single-user sites)',
    'Allow project admins to override a block',
    'Who may approve and send back',
    'Lessons apply',
    'Apply the gate to sub-tasks',
    'Detect transitions that bypass the gate',
    'AI assistants may use Lessonlock',
    'AI requests per day for this site',
    'Draft lessons with Atlassian-hosted Claude (Forge LLM)',
    'Forge LLM calls per day for this site',
    'Projects without a level',
  ]) {
    assert.ok(flat(skill).includes(`**${label}**`), `the skill names "${label}"`);
    assert.ok(page.includes(label), `the page has "${label}"`);
  }
});

test('the section headings of the Settings tab are the guide\'s level-three headings under Settings', () => {
  const settingsTab = page.slice(page.indexOf('const Settings = ('), page.indexOf('const COMPANION_INSTALL_URL'));
  const inline = [...settingsTab.matchAll(/<Heading as="h3">([^<]+)<\/Heading>/g)].map(([, name]) => name);
  const components = ['Approvers', 'IncidentMarkers', 'AiControls', 'ForgeLlm', 'AiAccess', 'Gateways', 'AiPrices'].map((name) => {
    const start = page.indexOf(`const ${name} = (`);
    return /<Heading as="h3">([^<]+)<\/Heading>/.exec(page.slice(start))[1];
  });
  const expected = [...inline, ...components].map((name) => name.replace('&apos;', "'"));
  const guideSettings = guide.slice(guide.indexOf('\n## Settings'), guide.indexOf('\n## Bitbucket'));
  const headings = [...guideSettings.matchAll(/^### (.+)$/gm)].map(([, name]) => name);
  assert.deepEqual(headings.sort(), expected.sort());
});

test('the choices of Who may approve, Lessons apply and the AI access cells are quoted as the page offers them', () => {
  for (const { label } of APPROVER_OPTIONS) {
    const name = label.replace(/^People with (.+) on the work item$/, '$1').replace(' (default)', '');
    assert.ok(flat(guide).includes(name), `the guide names the approver choice "${name}"`);
  }
  for (const name of Object.values(APPROVER_PERMISSIONS)) assert.ok(flat(skill).includes(`*${name}*`), `the skill names ${name}`);
  assert.ok(page.includes("label: 'Across the site (default)'") && page.includes("label: 'Only in the project of the incident they came from'"));
  assert.ok(flat(guide).includes('*Across the site (default)*') && flat(guide).includes('*Only in the project of the incident they came from*'));
  assert.equal(LESSON_SCOPES.project, 'only in the project of the incident they came from');
  const variants = /VARIANT_LABELS = \{([^}]+)\}/.exec(page)[1].match(/'([^']+)'/g).map((quoted) => quoted.slice(1, -1));
  assert.deepEqual(variants, ['Off', 'Code only', 'Code + names', 'Code + text', 'Code + names + text']);
  for (const [who, text] of both) for (const variant of variants) assert.ok(text.includes(`**${variant}**`) || text.includes(`*${variant}*`), `${who} names the cell "${variant}"`);
});

test('the defaults the texts state are the defaults the stores and the cores ship', () => {
  const defaults = Object.fromEntries([...settingsStore.matchAll(/^\s+(allowSelfApproval|allowProjectAdminOverride|gateSubtasks|lessonScope|detectBypasses): ([^,]+),/gm)].map(([, key, value]) => [key, value]));
  assert.deepEqual(defaults, { allowSelfApproval: 'false', allowProjectAdminOverride: 'false', gateSubtasks: 'true', lessonScope: "'site'", detectBypasses: 'false' });
  assert.equal(AI_DEFAULTS.aiEnabled, true);
  assert.equal(AI_DEFAULTS.aiDailyCap, 0);
  assert.equal(FORGE_LLM_DEFAULTS.forgeLlmEnabled, false);
  assert.equal(FORGE_LLM_DEFAULTS.forgeLlmDailyCap, 20);
  assert.equal(DEFAULT_PRIVACY_LEVEL, 'FILTERED');
  // The skill's rule about defaults rests on exactly these two being on.
  assert.match(skill, /Every switch is off by default except \*\*AI assistants may use Lessonlock\*\* and \*\*Apply the gate to sub-tasks\*\*/);
  assert.match(guide, /20 by default/);
  assert.match(guide, /FILTERED on a fresh installation/);
});

// --- Where the gate has been seen -------------------------------------------

test('the four coverage states are the page\'s lozenges, and the guide and the skill name each one', () => {
  const lozenges = Object.fromEntries([...page.matchAll(/(BYPASSED|SEEN|NOT_SEEN|NONE): \{ appearance: '[a-z]+', text: '([^']+)' \}/g)].map(([, state, text]) => [state, text]));
  assert.deepEqual(Object.keys(lozenges).sort(), Object.keys(COVERAGE).sort());
  for (const [who, text] of both) for (const name of Object.values(lozenges)) assert.ok(text.includes(`**${name}**`), `${who} names the state ${name}`);
  assert.ok(flat(guide).includes(`more than ${COVERAGE_STALE_DAYS} days after the gate last ran`));
  assert.ok(flat(skill).includes(`more than ${COVERAGE_STALE_DAYS} days`));
  assert.equal(BYPASS_WINDOW_MS, 60 * 1000, 'the texts say "within a minute"');
  assert.ok(flat(guide).includes('within a minute') && flat(skill).includes('within a minute'));
});

// --- Reason codes -------------------------------------------------------------

// The skill also quotes the vocabulary of its tool's answer: the coverage states and the refusals.
const TOOL_WORDS = new Set(['GATE_SEEN', 'GATE_NOT_SEEN', 'NOT_OBSERVED', 'BYPASSED', 'NOT_ADMIN', 'DISABLED', 'CAP']);

test('every upper-case code in backticks in the guide and the skill is a reason code of the gate', () => {
  for (const [who, text, extra] of [['the guide', guide, new Set()], ['the skill', skill, TOOL_WORDS]]) {
    const codes = new Set([...text.matchAll(/`([A-Z][A-Z_]+)`/g)].map(([, code]) => code));
    for (const code of codes) assert.ok(Object.hasOwn(CODES, code) || extra.has(code), `\`${code}\` in ${who} is a reason code`);
    assert.ok(codes.has('CHECKS_UNVERIFIABLE') && codes.has('OVERRIDDEN') && codes.has('NO_LESSONS'));
  }
});

// --- Audit log ------------------------------------------------------------------

test('the guide lists every audit action by the label the page shows, and names the recipients of the access request', () => {
  const block = auditSource.slice(auditSource.indexOf('const LABELS = Object.freeze({'), auditSource.indexOf('const EXTRACTORS'));
  const labels = [...block.matchAll(/^\s+[A-Z_]+: '([^']+)',$/gm)].map(([, label]) => label);
  assert.ok(labels.length >= 25);
  for (const label of labels) assert.ok(flat(guide).includes(`*${label}*`), `the guide lists "${label}"`);
  assert.match(resolvers, /recentAudit\(50\)/);
  assert.ok(flat(guide).includes('The latest 50 entries') && flat(skill).includes('the latest 50 entries'));
  assert.ok(flat(guide).includes(APP_ROLE) && flat(skill).includes(APP_ROLE));
  assert.ok(flat(guide).includes(`*${RECIPIENTS.project}*`) && flat(guide).includes(`*${RECIPIENTS.jira}*`));
});

test('the export the guide describes is the one core/export.js makes', () => {
  assert.deepEqual(EXPORT_DAYS, [7, 30, 90, 365]);
  assert.ok(flat(guide).includes('last 7, 30, 90 or 365 days') && flat(skill).includes('7, 30, 90 or 365 days'));
  assert.ok(flat(guide).includes(`At most ${EXPORT_LIMITS.audit} audit entries`) && flat(guide).includes(`${EXPORT_LIMITS.lessons} lessons`));
  assert.ok(flat(skill).includes(`at most ${EXPORT_LIMITS.audit} entries`) && flat(skill).includes(`at most ${EXPORT_LIMITS.lessons}`));
  assert.ok(flat(guide).includes(`\`${AUDIT_CSV_HEADER.join(', ')}\``));
  assert.ok(page.includes("value: 'audit', label: 'Audit log as CSV'") && flat(guide).includes('*Audit log as CSV*'));
  assert.ok(page.includes('Lessons as JSON (states, components, checks, sources, knowledge versions)') && flat(guide).includes('*Lessons as JSON (states, components, checks, sources, knowledge versions)*'));
});

// --- AI usage -------------------------------------------------------------------

const words = (name) => {
  const start = page.indexOf(`const ${name} = {`);
  const block = page.slice(start, page.indexOf('};', start));
  return [...block.matchAll(/: (?:'([^']+)'|"([^"]+)")/g)].map(([, single, double]) => single ?? double);
};

test('the denial reasons, clients, purposes and Forge LLM outcomes of the AI usage tab are quoted as shown', () => {
  for (const reason of words('DENIAL_WORDS')) {
    assert.ok(flat(guide).includes(`*${reason}*`), `the guide names the denial "${reason}"`);
    assert.ok(flat(skill).includes(`*${reason}*`), `the skill names the denial "${reason}"`);
  }
  for (const client of words('CLIENT_WORDS').filter((text) => text !== 'Unknown')) assert.ok(flat(guide).includes(`*${client}*`), `the guide names the client "${client}"`);
  for (const purpose of words('PURPOSE_WORDS')) assert.ok(flat(guide).includes(`*${purpose}*`), `the guide names the purpose "${purpose}"`);
  for (const outcome of words('PROVIDER_OUTCOME_WORDS')) assert.ok(flat(guide).includes(`*${outcome}*`), `the guide names the outcome "${outcome}"`);
  assert.equal(USAGE_DAYS, 30);
  assert.ok(flat(guide).includes(`last ${USAGE_DAYS} UTC days`) && flat(skill).includes(`last ${USAGE_DAYS} UTC days`));
  assert.ok(flat(guide).includes(`At most ${USAGE_ROW_LIMIT} entries are read`));
  assert.ok(flat(guide).includes(`${CHARS_PER_TOKEN} a token`));
  assert.ok(flat(guide).includes(`latest ${LATEST_CALLS} requests`));
  assert.equal(BUDGET_WARN, 0.8);
  assert.ok(flat(guide).includes('from 80 %') && flat(skill).includes('from 80 %'));
  assert.ok(flat(guide).includes(`At most ${MAX_PRICED_MODELS} models, prices from 0 to ${MAX_PRICE}`));
  assert.ok(flat(guide).includes(`\`${MODEL}\``) && flat(guide).includes(`\`${FALLBACK_MODEL}\``));
});

// --- Limits named in the guide ----------------------------------------------------

test('the limits the guide quotes are the constants of the cores', () => {
  assert.ok(flat(guide).includes(`lasts ${OVERRIDE_HOURS} hours at most`) && flat(skill).includes(`for ${OVERRIDE_HOURS} hours at most`));
  assert.ok(flat(guide).includes(`${MIN_REASON} to ${MAX_REASON} characters`));
  assert.equal(MAX_SKEW_SECONDS, 300, 'the texts say "five minutes"');
  assert.ok(flat(guide).includes('for five minutes, once'));
  assert.ok(flat(guide).includes(`At most ${MAX_ACTIVE_GATEWAYS} active gateways`));
  assert.ok(flat(guide).includes(`At most ${MAX_COMPANION_KEYS} keys`));
  assert.ok(flat(guide).includes(`not exercised for ${MAP_STALE_DAYS} days`) && flat(skill).includes(`not exercised for ${MAP_STALE_DAYS} days`));
  assert.ok(flat(guide).includes(`${CLEARANCE_READ_LIMIT} at most`));
  assert.ok(page.includes('Only the first 100 projects are listed') && flat(guide).includes('Only the first 100 projects are listed'));
});

// --- The skill module ---------------------------------------------------------------

test('the admin skill is a rovo:skill attached to the agent, named after its folder, with the read-only setup status as its only tool', () => {
  const module = manifest.modules['rovo:skill'].find((skillModule) => skillModule.key === 'lessonlock-admin-skill');
  assert.ok(module, 'the manifest declares lessonlock-admin-skill');
  assert.equal(module.source.dir, 'skills/lessonlock-admin');
  // Its one tool is get-lessonlock-setup-status (read-only, since 2026-11-23). The module can depend on it only while
  // the action is in the manifest (lint refuses an unknown tool), so the dependency is checked when it is declared.
  const SETUP_STATUS = 'get-lessonlock-setup-status';
  if (module.dependencies !== undefined) {
    assert.deepEqual(module.dependencies, { tools: [SETUP_STATUS] }, 'the only tool it may depend on is the read-only setup status');
    assert.ok(manifest.modules.action.some((action) => action.key === SETUP_STATUS), 'a dependency names an action of the manifest');
  }
  assert.match(skill, /^- `get-lessonlock-setup-status` \(no input\)/m, 'the skill names its one tool as a bullet');
  assert.match(skill, /\*\*Call it first\*\*/);
  assert.ok(existsSync(new URL('../../skills/lessonlock-admin/SKILL.md', import.meta.url)));
  assert.ok(manifest.modules['rovo:agent'][0].skills.includes('lessonlock-admin-skill'));
  const frontMatter = Object.fromEntries(/^---\n([\s\S]*?)\n---/.exec(skill)[1].split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
  assert.equal(frontMatter.name, 'lessonlock-admin');
  assert.ok(frontMatter.description.length >= 50 && frontMatter.description.length <= 1024);
  assert.equal(frontMatter['allowed-tools'], undefined);
  const actionKeys = manifest.modules.action.map((action) => action.key);
  for (const key of actionKeys.filter((key) => key !== SETUP_STATUS)) assert.ok(!flat(skill).includes(key), `the admin skill does not name the tool ${key}`);
  assert.match(skill, /you have no action for any of them/);
  // A tool the skill names in backticks is the setup status and nothing else: no setting is changed through a tool.
  const named = new Set([...skill.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)].map(([, token]) => token).filter((token) => token !== 'atlassian-addons-project-access'));
  assert.deepEqual([...named], [SETUP_STATUS]);
});

// --- The README ----------------------------------------------------------------

test('the README\'s section on fitting into an existing Jira links the guide once', () => {
  const section = readme.slice(readme.indexOf('\n## Fitting Lessonlock into an existing Jira'), readme.indexOf('\n## Reason codes'));
  assert.equal(section.split('docs/guides/operate-admin.md').length - 1, 2, 'one markdown link: text and href');
  assert.ok(section.includes('[docs/guides/operate-admin.md](docs/guides/operate-admin.md)'));
});
