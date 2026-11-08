import { NONCE_TTL_MINUTES } from '../core/companion.js';
import { logError } from '../log';
import { affected, isDuplicateEntry, isoTime, run } from './sql';

// The public keys of the Bitbucket companion installations an admin paired
// (core/companion.js, migrations v020 and v021), and the nonces of their
// validly signed requests. Nothing here is secret: each private key stays in
// its companion's own secret store.

const toKey = (row) => ({
  keyId: row.key_id,
  label: row.label,
  publicKey: row.public_key,
  createdAt: isoTime(row.created_at),
  revokedAt: row.revoked_at ? isoTime(row.revoked_at) : null,
  lastSeenAt: row.last_seen_at ? isoTime(row.last_seen_at) : null,
  lastWorkspace: row.last_workspace ?? null,
  lastRepository: row.last_repository ?? null,
  requests: Number(row.requests) || 0,
});

const COLUMNS = 'key_id, label, public_key, created_at, revoked_at, last_seen_at, last_workspace, last_repository, requests';

export const listCompanionKeys = async () =>
  (await run(`SELECT ${COLUMNS} FROM companion_keys ORDER BY created_at DESC`)).map(toKey);

export const companionKeyById = async (keyId) => {
  const rows = await run(`SELECT ${COLUMNS} FROM companion_keys WHERE key_id = ?`, keyId);
  return rows.length ? toKey(rows[0]) : null;
};

// Adds a key. Returns { added: true } or { added: false, existing } when this
// key was added before (active or revoked: a revoked key never comes back).
export const addCompanionKey = async ({ keyId, label, publicKey }) => {
  try {
    await run('INSERT INTO companion_keys (key_id, label, public_key) VALUES (?, ?, ?)', keyId, label, publicKey);
    return { added: true };
  } catch (error) {
    if (isDuplicateEntry(error)) return { added: false, existing: await companionKeyById(keyId) };
    throw error;
  }
};

// Revokes an active key; false when there is none with that ID or it was
// revoked already. Its signatures stop counting at once.
export const revokeCompanionKey = async (keyId) =>
  affected(await run('UPDATE companion_keys SET revoked_at = NOW() WHERE key_id = ? AND revoked_at IS NULL', keyId)) === 1;

// Records the nonce of a validly signed request; false when it was used
// before (the primary key rejects a replay in one statement).
export const recordCompanionNonce = async (keyId, nonce) => {
  try {
    await run('INSERT INTO companion_nonces (key_id, nonce) VALUES (?, ?)', keyId, nonce);
    return true;
  } catch (error) {
    if (isDuplicateEntry(error)) return false;
    throw error;
  }
};

// After a valid request: when and from where the key was last used, for the
// admin page, and nonces past their time removed. A failure here changes
// nothing about the answer.
export const noteCompanionUse = async (keyId, origin) => {
  await Promise.all([
    run(
      `UPDATE companion_keys SET last_seen_at = NOW(), requests = requests + 1,
         last_workspace = COALESCE(?, last_workspace), last_repository = COALESCE(?, last_repository)
       WHERE key_id = ?`,
      origin?.workspace ?? null, origin?.repository ?? null, keyId,
    ),
    run(`DELETE FROM companion_nonces WHERE seen_at < NOW() - INTERVAL ${NONCE_TTL_MINUTES} MINUTE`),
  ]).catch((error) => logError('companion-bookkeeping', error));
};
