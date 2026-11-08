import { GATEWAY_KINDS, NONCE_TTL_MINUTES, verifyWith } from '../core/gateway.js';
import { logError } from '../log';
import { affected, isDuplicateEntry, isoTime, run } from './sql';

// The local AI gateways an admin registered (decision Q, migrations v018 and
// v019), each with the Ed25519 public key its signatures are checked with.
// Nothing here is secret.

export const listGateways = async () => {
  const rows = await run('SELECT gateway_id, name, kind, public_key, created_at, revoked_at, last_used_at FROM ai_gateways ORDER BY created_at DESC');
  return rows.map((row) => ({
    gatewayId: row.gateway_id,
    name: row.name,
    kind: row.kind,
    publicKey: row.public_key,
    createdAt: isoTime(row.created_at),
    revokedAt: row.revoked_at ? isoTime(row.revoked_at) : null,
    lastUsedAt: row.last_used_at ? isoTime(row.last_used_at) : null,
  }));
};

export const addGateway = async ({ gatewayId, name, kind, publicKey }) => {
  if (!Object.hasOwn(GATEWAY_KINDS, kind)) throw new Error('Unknown gateway kind');
  await run('INSERT INTO ai_gateways (gateway_id, name, kind, public_key) VALUES (?, ?, ?, ?)', gatewayId, name, kind, publicKey);
};

// Revokes an active gateway; false when there is none with that ID or it was
// revoked already. Its signatures stop counting at once.
export const revokeGateway = async (gatewayId) =>
  affected(await run('UPDATE ai_gateways SET revoked_at = NOW() WHERE gateway_id = ? AND revoked_at IS NULL', gatewayId)) === 1;

const gatewayById = async (gatewayId) => {
  const rows = await run('SELECT gateway_id, name, kind, public_key, revoked_at FROM ai_gateways WHERE gateway_id = ?', gatewayId);
  const row = rows[0];
  return row ? { gatewayId: row.gateway_id, name: row.name, kind: row.kind, publicKey: row.public_key, revokedAt: row.revoked_at ?? null } : null;
};

// The attestation of an MCP request (core/gateway.js verifyWith), checked
// against the registry. The nonce is recorded only after a valid signature;
// the primary key rejects a second use in one statement (a replay). After a
// valid one the gateway's last use is noted and nonces past their time are
// removed; a failure there does not change the verdict.
export const verifyAttestation = async ({ payload, tool, now = Date.now() }) => {
  let failed = null;
  const verdict = await verifyWith({
    payload,
    tool,
    now,
    findGateway: async (gatewayId) => {
      try {
        return await gatewayById(gatewayId);
      } catch (error) {
        failed = error;
        throw error;
      }
    },
    recordNonce: async (gatewayId, nonce) => {
      try {
        await run('INSERT INTO ai_gateway_nonces (gateway_id, nonce) VALUES (?, ?)', gatewayId, nonce);
        return true;
      } catch (error) {
        if (isDuplicateEntry(error)) return false;
        failed = error;
        throw error;
      }
    },
  });
  if (failed) logError('gateway-verify', failed);
  if (verdict.status === 'valid') {
    await Promise.all([
      run('UPDATE ai_gateways SET last_used_at = NOW() WHERE gateway_id = ?', verdict.gatewayId),
      run(`DELETE FROM ai_gateway_nonces WHERE seen_at < NOW() - INTERVAL ${NONCE_TTL_MINUTES} MINUTE`),
    ]).catch((error) => logError('gateway-bookkeeping', error));
  }
  return verdict;
};
