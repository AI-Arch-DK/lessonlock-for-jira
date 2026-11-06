import { sql } from '@forge/sql';

// Runs one statement with bound parameters and returns its rows (for SELECT)
// or the update summary with affectedRows (for INSERT, UPDATE, DELETE).
// Forge SQL has no transactions: every call is its own unit of work.
export const run = async (text, ...params) => {
  const statement = sql.prepare(text);
  const { rows } = await (params.length ? statement.bindParams(...params) : statement).execute();
  return rows;
};

// Number of rows a write changed.
export const affected = (result) => Number(result?.affectedRows ?? 0);

// "?, ?, ?" for an IN list. Callers must not pass an empty list.
export const placeholders = (count) => Array.from({ length: count }, () => '?').join(', ');

// A UNIQUE key rejected the row. Spike 01 found the code under
// error.context.debug.code (not error.debug.code as the docs say); the text
// match is a fallback in case the shape changes.
export const isDuplicateEntry = (error) =>
  error?.context?.debug?.code === 'ER_DUP_ENTRY' ||
  error?.debug?.code === 'ER_DUP_ENTRY' ||
  String(error?.message ?? '').includes('Duplicate entry');

// Timestamps come back as strings or Dates depending on the driver; the UI
// and the Rovo action get ISO strings either way.
export const isoTime = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value).replace(' ', 'T') + (String(value).includes('Z') || String(value).includes('+') ? '' : 'Z'));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
};

export const parseJson = (text, fallback) => {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
};
