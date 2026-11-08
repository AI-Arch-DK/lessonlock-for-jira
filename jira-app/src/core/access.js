// AI access (decision P, 2026-11-08): what each kind of AI client may get at
// each privacy level, set by an admin in one table. It replaces the per-client
// switches of A2 and the per-project trust switches of N2.
//   rows    — rovo: the Lessonlock agent in Rovo;
//             external: AI clients outside Atlassian (ChatGPT, Claude,
//               OpenRouter, Hugging Face, and every client that declares no
//               route);
//             internal: models a client declares inside the organisation;
//             local: models a client declares on the user's machine.
//   columns — the privacy level of the answer (core/privacy.js).
//   cells   — OFF: nothing; CODE: the reason code and counts; FULL: the full
//             status; DRAFTS: the full status and drafting lessons.
// The two declared rows rest on the client's word (N1: declared, not
// verified); null means "same as external clients", which is how a fresh
// installation starts. Pure: no Forge imports.
import { CALLERS, DECISIONS } from './disclosure.js';
import { routeClass } from './declared.js';

export const ACCESS_ROWS = Object.freeze(['rovo', 'external', 'internal', 'local']);
export const ACCESS_LEVELS = Object.freeze(['OPEN', 'FILTERED', 'SEALED']);
export const CELLS = Object.freeze({ OFF: 'OFF', CODE: 'CODE', FULL: 'FULL', DRAFTS: 'DRAFTS' });
const RANK = Object.freeze({ OFF: 0, CODE: 1, FULL: 2, DRAFTS: 3 });
// Rows that may be null (= follow the external row).
export const DECLARED_ROWS = Object.freeze(['internal', 'local']);

// How the admin page and the audit log name rows and cells.
export const ROW_LABELS = Object.freeze({
  rovo: 'Lessonlock agent in Rovo',
  external: 'External AI clients',
  internal: 'Models inside your organisation',
  local: "Models on the user's machine",
});
export const CELL_LABELS = Object.freeze({ OFF: 'Off', CODE: 'Code only', FULL: 'Full status', DRAFTS: 'Full + drafts' });

// The behaviour before decision P, cell for cell: the Rovo agent gets the full
// status and drafts at OPEN and FILTERED, code only at SEALED; an external
// client drafts at OPEN, gets code only at FILTERED and nothing at SEALED.
export const DEFAULT_ACCESS = Object.freeze({
  rovo: Object.freeze({ OPEN: 'DRAFTS', FILTERED: 'DRAFTS', SEALED: 'CODE' }),
  external: Object.freeze({ OPEN: 'DRAFTS', FILTERED: 'CODE', SEALED: 'OFF' }),
  internal: null,
  local: null,
});

// The most a row may get at SEALED (decisions C and N): the Rovo agent and
// external clients the code only; a model declared inside the organisation
// the full status; drafting only a model declared on the user's machine.
const SEALED_MAX = Object.freeze({ rovo: 'CODE', external: 'CODE', internal: 'FULL', local: 'DRAFTS' });

// The cells an admin may choose for a row at a level, lowest first.
export const allowedCells = (row, level) =>
  Object.keys(RANK).filter((cell) => level !== 'SEALED' || RANK[cell] <= RANK[SEALED_MAX[row] ?? 'OFF']);

const validRow = (row, cells) =>
  cells !== null && typeof cells === 'object' && !Array.isArray(cells) &&
  Object.keys(cells).length === ACCESS_LEVELS.length &&
  ACCESS_LEVELS.every((level) => allowedCells(row, level).includes(cells[level]));

// A stored matrix is valid only whole: the four rows, the declared ones null
// or complete, every cell a known value within the SEALED limits.
export const isValidAccess = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === ACCESS_ROWS.length &&
  ACCESS_ROWS.every((row) => Object.hasOwn(value, row)) &&
  validRow('rovo', value.rovo) && validRow('external', value.external) &&
  DECLARED_ROWS.every((row) => value[row] === null || validRow(row, value[row]));

const copy = (matrix) => Object.fromEntries(ACCESS_ROWS.map((row) => [row, matrix[row] ? { ...matrix[row] } : null]));
const allOff = () => Object.fromEntries(ACCESS_LEVELS.map((level) => [level, 'OFF']));

// The matrix in force when no aiAccess row is stored yet: the defaults, with
// the A2 switches of an installation from before decision P translated, so
// an upgrade opens nothing: Rovo switched off → its row Off; external
// clients switched off → their row Off, and the declared rows follow it.
export const accessFromLegacy = ({ aiRovoEnabled = true, aiMcpEnabled = true } = {}) => {
  const matrix = copy(DEFAULT_ACCESS);
  if (aiRovoEnabled === false) matrix.rovo = allOff();
  if (aiMcpEnabled === false) matrix.external = allOff();
  return matrix;
};

// The row an AI request is decided by: the Rovo agent by its action; an MCP
// client by the class of the route it declared (N1), external when none.
export const rowFor = (caller, route) => {
  if (caller === CALLERS.ROVO) return 'rovo';
  const kind = routeClass(route);
  return kind === 'local' ? 'local' : kind === 'internal' ? 'internal' : 'external';
};

// The cells of a row, a declared row that is null following the external row.
export const rowCells = (matrix, row) => matrix[row] ?? matrix.external;

// A row with every cell Off is a client switched off: refused before Lessonlock
// reads anything, like the old switches.
export const rowDisabled = (matrix, row) => ACCESS_LEVELS.every((level) => rowCells(matrix, row)[level] === 'OFF');

const STATUS = Object.freeze({ OFF: DECISIONS.DENIED, CODE: DECISIONS.MINIMIZED, FULL: DECISIONS.SENT, DRAFTS: DECISIONS.SENT });

// The decision for a request at the level of its answer: the status the
// client gets, whether it may draft, and `widened` when a declared row gave
// more than the external row would have (the audit says so).
export const decideAccess = ({ matrix, caller, route, level }) => {
  const row = rowFor(caller, route);
  const cell = rowCells(matrix, row)[level] ?? 'OFF';
  const plain = DECLARED_ROWS.includes(row) ? (matrix.external[level] ?? 'OFF') : cell;
  return {
    row,
    cell,
    decision: STATUS[cell] ?? DECISIONS.DENIED,
    drafting: cell === 'DRAFTS',
    widened: DECLARED_ROWS.includes(row) && matrix[row] !== null && RANK[cell] > RANK[plain] ? row : null,
  };
};

// One change from the admin page: a cell, a declared row given levels of its
// own (a copy of the external row), or a declared row back to "same as
// external clients". Returns { ok: true, matrix, from, to } or { ok: false,
// code, message } with the reason, checked as on reading.
export const changeAccess = (matrix, { row, level = null, cell = null, sameAsExternal = false, ownLevels = false }) => {
  if (!ACCESS_ROWS.includes(row)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown kind of AI client.' };
  // A declared row that follows the external row gets its own copy of it, to
  // be changed cell by cell; nothing it receives changes yet.
  if (ownLevels) {
    if (!DECLARED_ROWS.includes(row)) return { ok: false, code: 'INVALID_INPUT', message: 'Only a declared model can have levels of its own.' };
    const next = copy(matrix);
    next[row] = { ...(matrix[row] ?? matrix.external) };
    return { ok: true, matrix: next, from: matrix[row] ? 'own levels' : 'same as external', to: 'own levels' };
  }
  if (sameAsExternal) {
    if (!DECLARED_ROWS.includes(row)) return { ok: false, code: 'INVALID_INPUT', message: 'Only a declared model can follow external clients.' };
    const next = copy(matrix);
    next[row] = null;
    return { ok: true, matrix: next, from: matrix[row] ? 'own levels' : 'same as external', to: 'same as external' };
  }
  if (!ACCESS_LEVELS.includes(level)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown privacy level.' };
  if (!Object.hasOwn(RANK, cell)) return { ok: false, code: 'INVALID_INPUT', message: 'Unknown access.' };
  if (!allowedCells(row, level).includes(cell)) {
    return {
      ok: false,
      code: 'ACCESS_NOT_ALLOWED',
      message: level === 'SEALED' && SEALED_MAX[row] === 'CODE'
        ? 'At SEALED this kind of client gets the reason code at most: SEALED keeps a project\'s data inside Atlassian\'s own rules.'
        : 'At SEALED only a model declared on the user\'s machine may draft, and only declared models may get the full status.',
    };
  }
  const next = copy(matrix);
  // A declared row that followed the external row gets its own copy first.
  if (next[row] === null) next[row] = { ...next.external };
  const from = rowCells(matrix, row)[level];
  next[row][level] = cell;
  return { ok: true, matrix: next, from, to: cell };
};
