import Resolver from '@forge/resolver';
import {
  countAttestations,
  deleteAttestation,
  describeError,
  findAttestation,
  insertAttestation,
  listMigrations,
} from '../db';

const resolver = new Resolver();

// The issue key comes from the server-side context, never from the browser.
const issueKeyOf = (context) => context?.extension?.issue?.key;

const timed = async (work) => {
  const started = Date.now();
  try {
    return { ok: true, ...(await work()), ms: Date.now() - started };
  } catch (error) {
    console.error(JSON.stringify({ event: 'resolver-error', error: describeError(error) }));
    return { ok: false, error: describeError(error), ms: Date.now() - started };
  }
};

resolver.define('getStatus', ({ context }) => timed(async () => {
  const issueKey = issueKeyOf(context);
  const [attestation, rows, applied] = await Promise.all([
    findAttestation(issueKey),
    countAttestations(issueKey),
    listMigrations(),
  ]);
  return { issueKey, attestation, rows, migrations: applied };
}));

resolver.define('attest', ({ context }) => timed(async () => {
  const issueKey = issueKeyOf(context);
  const outcome = await insertAttestation(issueKey, context.accountId);
  console.log(JSON.stringify({ event: 'attest', issue: issueKey, inserted: outcome.inserted }));
  return { issueKey, outcome, rows: await countAttestations(issueKey) };
}));

resolver.define('withdraw', ({ context }) => timed(async () => {
  const issueKey = issueKeyOf(context);
  const deleted = await deleteAttestation(issueKey);
  return { issueKey, deleted, rows: await countAttestations(issueKey) };
}));

export const handler = resolver.getDefinitions();
