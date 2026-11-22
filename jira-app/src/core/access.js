// AI access (decision P, revised 2026-11-08): what each kind of AI client may
// get from a project. A project's privacy level gives it a default set of AI
// access (the level table); within that level an admin may adjust it for the
// project, client by client, without changing the level. It replaces the
// per-client switches of A2 and the per-project trust switches of N2.
//   clients — rovo: the Lessonlock agent in Rovo;
//             external: AI clients outside Atlassian (ChatGPT, Claude,
//               OpenRouter, Hugging Face, and every client that declares no
//               route);
//             internal: requests signed by a gateway an admin registered
//               as inside the organisation (decision Q, core/gateway.js);
//             local: requests signed by a gateway registered as on the
//               user's machine.
//   flags   — allowed: the client may ask; it gets the reason code and counts;
//             names: also the names of lessons, checks and components (the
//               full status);
//             text: also the incident text, to draft lessons a person confirms.
//             names and text need allowed.
// The status a client gets: without allowed DENIED, with allowed MINIMIZED,
// with allowed and names SENT. The incident text and drafting need allowed and
// text. An answer that draws on several projects (lessons learned in one
// project apply to work items in another) gets, flag by flag, what every one
// of them allows; a project that cannot be read allows nothing.
// A route an MCP client declares (N1) decides nothing since decision Q: only a
// valid gateway signature makes a request internal or local; without one it
// is external, whatever it declares. In the level table null means "same as
// external clients" for those two, which is how a fresh installation starts.
// Pure: no Forge imports.
import { CALLERS, DECISIONS } from './disclosure.js';
import { isPrivacyLevel } from './privacy.js';

export const ACCESS_ROWS = Object.freeze(['rovo', 'external', 'internal', 'local']);
export const ACCESS_LEVELS = Object.freeze(['OPEN', 'FILTERED', 'SEALED']);
export const FLAGS = Object.freeze(['allowed', 'names', 'text']);
// Rows of the level table that may be null (= follow the external row).
export const DECLARED_ROWS = Object.freeze(['internal', 'local']);

const flagsOf = (allowed, names, text) => Object.freeze({ allowed, names, text });

// The five combinations the flags allow, as the admin page offers them.
export const VARIANTS = Object.freeze({
  OFF: flagsOf(false, false, false),
  CODE: flagsOf(true, false, false),
  NAMES: flagsOf(true, true, false),
  TEXT: flagsOf(true, false, true),
  ALL: flagsOf(true, true, true),
});

// How the admin page and the audit log name clients, combinations and flags.
export const ROW_LABELS = Object.freeze({
  rovo: 'Lessonlock agent in Rovo',
  external: 'External AI clients',
  internal: 'Models inside your organisation',
  local: "Models on the user's machine",
});
export const VARIANT_LABELS = Object.freeze({
  OFF: 'Off',
  CODE: 'Code only',
  NAMES: 'Code + names',
  TEXT: 'Code + text',
  ALL: 'Code + names + text',
});
export const FLAG_LABELS = Object.freeze({ allowed: 'access', names: 'names', text: 'incident text' });
// The cells of the first AI access table (2026-11-08, before the revision),
// for its audit entries.
export const LEGACY_CELL_LABELS = Object.freeze({ OFF: 'Off', CODE: 'Code only', FULL: 'Full status', DRAFTS: 'Full + drafts' });

// The combination a set of flags is, or null when it is none of the five
// (names or text without allowed, a missing or extra key, a non-boolean).
export const variantOf = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== FLAGS.length) return null;
  return Object.keys(VARIANTS).find((key) => FLAGS.every((flag) => value[flag] === VARIANTS[key][flag])) ?? null;
};

const copyFlags = (value) => ({ allowed: value.allowed, names: value.names, text: value.text });
const NONE = VARIANTS.OFF;
const EVERY = VARIANTS.ALL;

// The behaviour before decision P, level for level: the Rovo agent gets the
// full status and drafts at OPEN and FILTERED, code only at SEALED; an
// external client drafts at OPEN, gets code only at FILTERED and nothing at
// SEALED.
export const DEFAULT_LEVELS = Object.freeze({
  rovo: Object.freeze({ OPEN: VARIANTS.ALL, FILTERED: VARIANTS.ALL, SEALED: VARIANTS.CODE }),
  external: Object.freeze({ OPEN: VARIANTS.ALL, FILTERED: VARIANTS.CODE, SEALED: VARIANTS.OFF }),
  internal: null,
  local: null,
});

// The most a client may get at SEALED (decisions C and N), in the level table
// and in a project's adjustments alike: the Rovo agent and external clients
// neither names nor text; a model declared inside the organisation names but
// no text; a model declared on the user's machine both.
const SEALED_MAX = Object.freeze({ rovo: VARIANTS.CODE, external: VARIANTS.CODE, internal: VARIANTS.NAMES, local: VARIANTS.ALL });

// A level that is not one of the three names is held to the SEALED limits
// (fail closed), so a malformed level can never skip them.
const withinLimit = (row, level, value) =>
  (isPrivacyLevel(level) && level !== 'SEALED') || FLAGS.every((flag) => !value[flag] || Boolean(SEALED_MAX[row]?.[flag]));

// The combinations an admin may choose for a client at a level, lowest first.
export const allowedVariants = (row, level) =>
  (ACCESS_ROWS.includes(row) && ACCESS_LEVELS.includes(level)
    ? Object.keys(VARIANTS).filter((key) => withinLimit(row, level, VARIANTS[key]))
    : []);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Valid flags for a client at a level: one of the five, within the limits.
export const isValidFlags = (row, level, value) => variantOf(value) !== null && withinLimit(row, level, value);

const validRow = (row, levels) =>
  isObject(levels) && Object.keys(levels).length === ACCESS_LEVELS.length &&
  ACCESS_LEVELS.every((level) => isValidFlags(row, level, levels[level]));

// A stored level table is valid only whole: the four clients, the declared
// ones null or complete, every level valid flags within the SEALED limits.
export const isValidLevels = (value) =>
  isObject(value) && Object.keys(value).length === ACCESS_ROWS.length &&
  ACCESS_ROWS.every((row) => Object.hasOwn(value, row)) &&
  validRow('rovo', value.rovo) && validRow('external', value.external) &&
  DECLARED_ROWS.every((row) => value[row] === null || validRow(row, value[row]));

const copyRow = (cells) => Object.fromEntries(ACCESS_LEVELS.map((level) => [level, copyFlags(cells[level])]));
const copyLevels = (levels) => Object.fromEntries(ACCESS_ROWS.map((row) => [row, levels[row] ? copyRow(levels[row]) : null]));

export const defaultLevels = () => copyLevels(DEFAULT_LEVELS);

const allOff = () => Object.fromEntries(ACCESS_LEVELS.map((level) => [level, copyFlags(NONE)]));

// The first AI access table (aiAccess, cells Off / Code only / Full status /
// Full + drafts) read as flags: Full status is names, Full + drafts names and
// text. Its SEALED limits were the same, so a valid table stays valid; one
// that is not valid gives null (fail closed).
const CELL_FLAGS = Object.freeze({ OFF: VARIANTS.OFF, CODE: VARIANTS.CODE, FULL: VARIANTS.NAMES, DRAFTS: VARIANTS.ALL });

export const levelsFromCells = (matrix) => {
  if (!isObject(matrix)) return null;
  const levels = {};
  for (const row of ACCESS_ROWS) {
    if (!Object.hasOwn(matrix, row)) return null;
    const cells = matrix[row];
    if (cells === null && DECLARED_ROWS.includes(row)) {
      levels[row] = null;
      continue;
    }
    if (!isObject(cells)) return null;
    levels[row] = {};
    for (const level of ACCESS_LEVELS) {
      if (!Object.hasOwn(CELL_FLAGS, cells[level] ?? '')) return null;
      levels[row][level] = copyFlags(CELL_FLAGS[cells[level]]);
    }
  }
  return Object.keys(matrix).length === ACCESS_ROWS.length && isValidLevels(levels) ? levels : null;
};

// The level table in force when neither table is stored: the defaults, with
// the A2 switches of an installation from before decision P translated, so an
// upgrade opens nothing: Rovo switched off → its row Off; external clients
// switched off → their row Off, and the declared rows follow it.
export const levelsFromLegacy = ({ aiRovoEnabled = true, aiMcpEnabled = true } = {}) => {
  const levels = defaultLevels();
  if (aiRovoEnabled === false) levels.rovo = allOff();
  if (aiMcpEnabled === false) levels.external = allOff();
  return levels;
};

// The client a request is decided for: the Rovo agent by its action; an MCP
// client by the kind of the registered gateway that signed it validly
// (decision Q, core/gateway.js gatewayKindOf), external without one. The
// route it declared is shown, never used here.
export const rowFor = (caller, gatewayKind = null) => {
  if (caller === CALLERS.ROVO) return 'rovo';
  return gatewayKind === 'local' ? 'local' : gatewayKind === 'internal' ? 'internal' : 'external';
};

// A client's row of the level table, a declared row that is null following
// the external row.
export const rowLevels = (levels, row) => levels[row] ?? levels.external;

// --- Adjustments per project -------------------------------------------------

// One project's adjustments as stored: the level they were made at, the
// project key for the audit log, and the flags of each adjusted client.
// Clients that are not listed follow the level table. Valid only whole, every
// client's flags within the limits of that level; anything else is not valid,
// and that project then allows nothing (fail closed) until an admin resets it.
export const MAX_PROJECT_KEY = 64;

export const parseProjectAccess = (value) => {
  if (!isObject(value) || !isPrivacyLevel(value.level) || !isObject(value.clients)) return null;
  if (Object.keys(value).some((key) => !['level', 'projectKey', 'clients'].includes(key))) return null;
  if (value.projectKey !== undefined && (typeof value.projectKey !== 'string' || value.projectKey.length > MAX_PROJECT_KEY)) return null;
  const clients = {};
  for (const [row, flags] of Object.entries(value.clients)) {
    if (!ACCESS_ROWS.includes(row) || !isValidFlags(row, value.level, flags)) return null;
    clients[row] = copyFlags(flags);
  }
  return { level: value.level, projectKey: value.projectKey ?? null, clients };
};

// stored: projectId → the stored value (UNREADABLE or anything else that is
// not valid included). Returns projectId → { ok: true, level, projectKey,
// clients } or { ok: false }.
export const readProjectAccess = (stored = {}) =>
  Object.fromEntries(Object.entries(stored).map(([projectId, value]) => {
    const parsed = parseProjectAccess(value);
    return [projectId, parsed ? { ok: true, ...parsed } : { ok: false }];
  }));

// The adjustments in force for a project at its current level: a set made at
// another level is not (a level change resets them; this also covers a change
// of the default level that a reset missed).
export const adjustmentsAt = (projectAccess, projectId, level) => {
  const adjusted = projectAccess?.[projectId];
  if (!adjusted) return null;
  if (!adjusted.ok) return adjusted;
  return adjusted.level === level ? adjusted : null;
};

// The projects whose stored adjustments a level change resets (decision P):
// every project whose level the change moved, and every valid set made at
// another level than the project's level now (not in force anyway). A set
// that is not valid stays while its project's level stays: it keeps refusing
// that project's requests until an admin resets it. stored: project ID → the
// stored value; levelBefore / levelNow: project ID → the level before and
// after the change. Returns [{ projectId, projectKey, level }].
export const adjustmentsToReset = (stored, { levelBefore, levelNow }) =>
  Object.entries(stored ?? {}).flatMap(([projectId, value]) => {
    const now = levelNow(projectId);
    if (!isPrivacyLevel(now)) return [];
    const parsed = parseProjectAccess(value);
    if (levelBefore(projectId) === now && !(parsed && parsed.level !== now)) return [];
    return [{ projectId, projectKey: parsed?.projectKey ?? null, level: now }];
  });

// A client whose row of the level table is Off at every level and that no
// project's adjustments switch on is switched off: refused before Lessonlock
// reads anything, like the old switches.
export const rowDisabled = (levels, row, projectAccess = {}) =>
  ACCESS_LEVELS.every((level) => !rowLevels(levels, row)[level]?.allowed) &&
  !Object.values(projectAccess).some((adjusted) => adjusted.ok && adjusted.clients[row]?.allowed);

const both = (left, right) => Object.fromEntries(FLAGS.map((flag) => [flag, Boolean(left[flag] && right[flag])]));
const exceeds = (left, right) => FLAGS.some((flag) => left[flag] && !right[flag]);

// What one project gives a client: its adjustment for the client when there
// is one at the project's level, else the level table; nothing for a project
// that cannot be read or whose adjustments are not valid.
const projectPart = ({ levels, projectAccess, row, project }) => {
  if (!project.projectId || !isPrivacyLevel(project.level)) return { project, flags: NONE, byLevel: NONE, baseline: NONE, source: 'unknown' };
  const byLevel = rowLevels(levels, row)[project.level] ?? NONE;
  const baseline = levels[row === 'rovo' ? 'rovo' : 'external'][project.level] ?? NONE;
  const adjusted = adjustmentsAt(projectAccess, project.projectId, project.level);
  if (adjusted && !adjusted.ok) return { project, flags: NONE, byLevel, baseline, source: 'invalid' };
  if (adjusted?.clients[row]) return { project, flags: adjusted.clients[row], byLevel, baseline, source: 'adjusted' };
  return { project, flags: byLevel, byLevel, baseline, source: 'level' };
};

// Why a flag is off, for the audit log: an adjustment that is not valid, an
// admin's adjustment for the project, a project that could not be read; null
// when the level table decided (the privacy level).
const reasonOf = (parts, flag) => {
  const blocking = parts.filter((part) => !part.flags[flag]);
  if (!blocking.length) return null;
  if (blocking.some((part) => part.source === 'invalid')) return 'PROJECT_SETTING_INVALID';
  const adjusted = blocking.find((part) => part.source === 'adjusted');
  if (adjusted) return adjusted.flags.allowed ? 'PROJECT_NO_TEXT' : 'PROJECT_OFF';
  if (blocking.some((part) => part.source === 'unknown')) return 'SOURCE_UNKNOWN';
  return null;
};

const statusOf = (flags) => (!flags.allowed ? DECISIONS.DENIED : flags.names ? DECISIONS.SENT : DECISIONS.MINIMIZED);

// The same project at the same level once; every project that cannot be read
// counts on its own. A project listed at two levels keeps both entries, so
// each level must allow a flag (the flags of the parts are combined with AND):
// the stricter level and the narrower grant win, never the first entry.
const distinctProjects = (projects) => {
  const seen = new Set();
  return (projects ?? []).filter((project) => {
    if (!project?.projectId || !isPrivacyLevel(project.level)) return true;
    const key = `${project.projectId}\u0000${project.level}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// The decision for a request. projects: the work item's project and, for a
// status answer, the project of every lesson source it draws on, each
// { projectId, level } (projectId null when it could not be read). Returns
// the client's row; the flags it gets (per flag, what every project allows);
// the status decision; whether it may read the incident text and draft; where
// the flags came from ('adjusted' when a project's adjustments were used,
// else 'level'), project by project too; `widened` when it got more than its
// baseline (an external client's row for the declared clients and external
// clients, the Rovo row for Rovo): the declared row when the level table gave
// it, 'adjusted' when a project's adjustments did; and why the status or the
// drafting was refused, when it was.
export const decideAccess = ({ levels, projectAccess = {}, caller, gatewayKind = null, projects }) => {
  const row = rowFor(caller, gatewayKind);
  const list = distinctProjects(projects);
  const parts = (list.length ? list : [{ projectId: null, level: null }]).map((project) => projectPart({ levels, projectAccess, row, project }));
  const flags = parts.reduce((acc, part) => both(acc, part.flags), EVERY);
  const byLevel = parts.reduce((acc, part) => both(acc, part.byLevel), EVERY);
  const baseline = parts.reduce((acc, part) => both(acc, part.baseline), EVERY);
  const decision = statusOf(flags);
  const drafting = flags.allowed && flags.text;
  return {
    row,
    flags,
    decision,
    drafting,
    source: parts.some((part) => part.source === 'adjusted') ? 'adjusted' : 'level',
    projects: parts.map((part) => ({ projectId: part.project.projectId ?? null, level: part.project.level ?? null, source: part.source })),
    widened: exceeds(flags, baseline) ? (exceeds(flags, byLevel) ? 'adjusted' : row) : null,
    denial: decision === DECISIONS.DENIED ? reasonOf(parts, 'allowed') : null,
    draftDenial: drafting ? null : reasonOf(parts, 'text'),
  };
};

// The decision as the audit log keeps it: the client, the flags it got, where
// they came from, the projects involved (the first MAX_AUDIT_PROJECTS) and
// whether it was widened.
export const MAX_AUDIT_PROJECTS = 10;

export const accessDetail = (access) => ({
  row: access.row,
  flags: FLAGS.filter((flag) => access.flags[flag]),
  source: access.source,
  projects: access.projects.slice(0, MAX_AUDIT_PROJECTS).map(({ projectId, level, source }) => ({ id: projectId, level, source })),
  ...(access.projects.length > MAX_AUDIT_PROJECTS ? { moreProjects: access.projects.length - MAX_AUDIT_PROJECTS } : {}),
  ...(access.widened ? { widened: access.widened } : {}),
});

// --- Changes from the admin page ---------------------------------------------

const NOT_ALLOWED = Object.freeze({
  rovo: 'At SEALED the Lessonlock agent in Rovo gets the reason code at most: SEALED keeps a project\'s data inside Atlassian\'s own rules.',
  external: 'At SEALED external AI clients get the reason code at most: SEALED keeps a project\'s data inside Atlassian\'s own rules.',
  internal: 'At SEALED a model declared inside the organisation may get the names, never the incident text.',
  local: 'This combination is not allowed.',
});

const variantCheck = (row, level, variant) => {
  if (!ACCESS_ROWS.includes(row)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown kind of AI client.' };
  if (!ACCESS_LEVELS.includes(level)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown privacy level.' };
  if (typeof variant !== 'string' || !Object.hasOwn(VARIANTS, variant)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown AI access.' };
  if (!allowedVariants(row, level).includes(variant)) return { ok: false, code: 'ACCESS_NOT_ALLOWED', message: NOT_ALLOWED[row] };
  return { ok: true };
};

// The flags that differ between two combinations, for the audit log.
export const changedFlags = (from, to) => FLAGS.filter((flag) => VARIANTS[from]?.[flag] !== VARIANTS[to]?.[flag]);

// One change of the level table: a client's combination at a level, a
// declared row given levels of its own (a copy of the external row), or a
// declared row back to "same as external clients". Returns { ok: true,
// levels, from, to } or { ok: false, code, message }, checked as on reading.
export const changeLevels = (levels, { row, level = null, variant = null, sameAsExternal = false, ownLevels = false }) => {
  if (!ACCESS_ROWS.includes(row)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown kind of AI client.' };
  if (ownLevels || sameAsExternal) {
    if (!DECLARED_ROWS.includes(row)) return { ok: false, code: 'INVALID_INPUT', message: 'Only a declared model can follow external clients or have levels of its own.' };
    const next = copyLevels(levels);
    // A copy of the external row: nothing it receives changes yet.
    next[row] = ownLevels ? copyRow(rowLevels(levels, row)) : null;
    return { ok: true, levels: next, from: levels[row] ? 'own levels' : 'same as external', to: ownLevels ? 'own levels' : 'same as external' };
  }
  const check = variantCheck(row, level, variant);
  if (!check.ok) return check;
  const next = copyLevels(levels);
  // A declared row that followed the external row gets its own copy first.
  if (next[row] === null) next[row] = copyRow(levels.external);
  const from = variantOf(rowLevels(levels, row)[level]);
  next[row][level] = copyFlags(VARIANTS[variant]);
  return { ok: true, levels: next, from, to: variant };
};

// What a project's select shows for a client: 'FOLLOW' when the level table
// decides, else the combination of its adjustment.
export const FOLLOW = 'FOLLOW';

// One change of a project's adjustments at its level: a client's combination,
// or FOLLOW to let the level table decide again. current: the adjustments in
// force (adjustmentsAt), or null. Returns { ok: true, value, from, to,
// levelVariant } with the value to store (null when no client is adjusted any
// more, to remove the row) or { ok: false, code, message }.
export const changeProjectAccess = (current, { levels, row, level, variant, projectKey = null }) => {
  if (!ACCESS_ROWS.includes(row)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown kind of AI client.' };
  if (!ACCESS_LEVELS.includes(level)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown privacy level.' };
  if (variant !== FOLLOW) {
    const check = variantCheck(row, level, variant);
    if (!check.ok) return check;
  }
  const clients = current?.ok ? { ...current.clients } : {};
  const from = clients[row] ? variantOf(clients[row]) : FOLLOW;
  if (variant === FOLLOW) delete clients[row];
  else clients[row] = copyFlags(VARIANTS[variant]);
  const key = typeof projectKey === 'string' && projectKey ? projectKey.slice(0, MAX_PROJECT_KEY) : null;
  return {
    ok: true,
    value: Object.keys(clients).length ? { level, ...(key ? { projectKey: key } : {}), clients } : null,
    from,
    to: variant,
    levelVariant: variantOf(rowLevels(levels, row)[level]),
  };
};
