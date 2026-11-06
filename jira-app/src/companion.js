import { outputFor, parseRequest, PROTOCOL_OUTPUTS } from './core/companion.js';
import { logError, logEvent } from './log';
import { evaluateItem } from './service';
import { audit } from './store/audit';
import { companionPairing, companionSecret, setCompanionPairing } from './store/settings';

// Static web trigger behind the Bitbucket companion (core/companion.js). The
// handler can only pick one of the outputs declared in the manifest, so the
// companion learns the reason code of a work item and nothing else; every
// accepted request is in the audit log. Web triggers carry no user, so the
// work item is read as the app, like the workflow validator does.
const UNVERIFIABLE = outputFor('CHECKS_UNVERIFIABLE');

// Remembers which workspace is talking to this installation; the admin page
// shows it as proof that the pairing works. One write per request is cheap
// enough, and a changed workspace or repository is worth seeing.
const rememberPairing = async (origin, previous) => {
  const seen = new Date().toISOString();
  const pairing = {
    workspace: origin.workspace ?? previous?.workspace ?? null,
    repository: origin.repository ?? previous?.repository ?? null,
    firstSeenAt: previous?.firstSeenAt ?? seen,
    lastSeenAt: seen,
    requests: (Number(previous?.requests) || 0) + 1,
  };
  await setCompanionPairing(pairing);
};

export const companion = async (request) => {
  const started = Date.now();
  try {
    const [secret, previous] = await Promise.all([companionSecret(), companionPairing()]);
    const parsed = parseRequest(request, { secret });
    if (!parsed.ok) {
      logEvent('companion', { outcome: parsed.outputKey, reason: parsed.reason, ms: Date.now() - started });
      return { outputKey: parsed.outputKey };
    }
    const { issueKey, origin } = parsed;
    await rememberPairing(origin, previous);
    const result = await evaluateItem(issueKey, { as: 'app' });
    const code = result ? result.evaluation.gate.code : 'NOT_FOUND';
    await audit({
      actor: null,
      action: 'COMPANION_REQUEST',
      issueId: result?.item.id ?? null,
      detail: { key: issueKey, ...origin, code },
    });
    const outputKey = result ? outputFor(code) : PROTOCOL_OUTPUTS.NOT_FOUND;
    logEvent('companion', { outcome: outputKey, issue: issueKey, code, ms: Date.now() - started });
    return { outputKey };
  } catch (error) {
    // Fails closed, like the gate: the companion sees CHECKS_UNVERIFIABLE.
    logError('companion-error', error, { ms: Date.now() - started });
    return { outputKey: UNVERIFIABLE };
  }
};
