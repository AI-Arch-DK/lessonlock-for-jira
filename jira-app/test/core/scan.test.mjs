import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeAudit } from '../../src/core/audit.js';
import { suggestChecks } from '../../src/core/extract.js';
import {
  describeFindings,
  FINDING_LABELS,
  PERSONAL_PATTERNS,
  REDACTED,
  redactSecrets,
  scanFields,
  scanText,
  screenProposals,
  SECRET_PATTERNS,
} from '../../src/core/input.js';

// Fake credentials are put together from pieces, so that neither the
// repository's own secret scan nor a host's push protection takes this file
// for a leak. None of them is a real key.
const join = (...parts) => parts.join('');
const SECRETS = {
  AWS_ACCESS_KEY: `deploy used ${join('AKIA', 'IOSFODNN7', 'EXAMPLE')} by mistake`,
  AWS_SECRET_KEY: `aws_secret_access_key = ${join('wJalrXUtnFEMI/K7MDENG/', 'bPxRfiCYEXAMPLEKEY')}`,
  GITHUB_TOKEN: `the runner had ${join('gh', 'p_', 'a'.repeat(36))} in its env`,
  GITLAB_TOKEN: `token ${join('glp', 'at-', 'x1y2z3'.repeat(4))}`,
  SLACK_TOKEN: `bot ${join('xo', 'xb-', '1234567890-abcdefghij')}`,
  SLACK_WEBHOOK: `alerts went to https://${join('hooks.slack.com/services/', 'T0ABC123/B0DEF456/', 'abcdEFGHijklMNOP')}`,
  PRIVATE_KEY: `${join('-----BEGIN ', 'RSA PRIVATE', ' KEY-----')}\nMIIE…`,
  JWT: `cookie ${join('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N')}`,
  ATLASSIAN_TOKEN: `curl -u bot:${join('ATA', 'TT3x', 'FfGF0'.repeat(6))}`,
  GOOGLE_API_KEY: `maps key ${join('AI', 'za', 'SyD-'.repeat(8), 'abc')}`,
  STRIPE_KEY: `charged with ${join('sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc')}`,
  OPENAI_KEY: `client used ${join('sk', '-proj-', 'abcDEF123456ghiJKL7890mn')}`,
  ANTHROPIC_KEY: `env had ${join('sk', '-ant-', 'api03-abcdefghij1234567890')}`,
  HUGGING_FACE_TOKEN: `HF_TOKEN=${join('h', 'f_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123')}`,
  NPM_TOKEN: `.npmrc had ${join('np', 'm_', 'A1b2C3d4E5'.repeat(3), 'f6G7h8')}`,
  SENDGRID_KEY: `mail key ${join('S', 'G.', 'a'.repeat(22), '.', 'b'.repeat(43))}`,
  AZURE_ACCOUNT_KEY: `DefaultEndpointsProtocol=https;${join('Account', 'Key=', 'Zm9vYmFy'.repeat(6))}==`,
  BEARER_TOKEN: `Authorization: ${join('Bea', 'rer ', 'abc123DEF456ghi789JKL0')}`,
  URL_CREDENTIALS: `postgres://app:${join('hunt', 'er22')}@db.internal:5432/orders`,
  PASSWORD_ASSIGNMENT: `the runbook said ${join('pass', 'word=', 'Summer2024!')}`,
  LICENSE_KEY: `activated with ${join('ABCDE-', '12345-', 'FGH6J-', 'K7LMN-', 'PQ8R')} on the build host`,
  CARD_NUMBER: `the test charge used 4111 1111 1111 1111 in production`,
  TELEGRAM_BOT_TOKEN: `alerts bot ${join('12345678', '9:', 'AA', 'k3Lm9P'.repeat(5), 'Zq1')} posted to the channel`,
};

test('every secret pattern finds its kind', () => {
  assert.deepEqual(Object.keys(SECRETS).sort(), SECRET_PATTERNS.map((pattern) => pattern.kind).sort(), 'one example per pattern');
  for (const [kind, text] of Object.entries(SECRETS)) {
    const { secrets } = scanText(text);
    assert.ok(secrets.some((hit) => hit.kind === kind), `${kind} not found in: ${text}`);
  }
});

test('ordinary postmortem text holds no secret and no personal data', () => {
  const plain = [
    'Every migration on payments-db sets lock_timeout.',
    'Schema changes carry the label `rollback-plan` before release.',
    'A migration added an index without lock_timeout and locked the orders table for 40 minutes.',
    'password: required for every service account; rotate the secret quarterly.',
    'The DSN is postgres://app:${DB_PASSWORD}@db and the key is <api-key>.',
    'Deploy 1699999999999 failed at 10:42; build 4.12.3; ticket PAY-48; order 1234567890123.',
    'Use token-bucket rate limiting, max 2000 requests per second.',
    'Commit 3f9a1c2b4d5e7f8091a2b3c4d5e6f708192a3b4c fixed it.',
  ];
  for (const text of plain) {
    assert.deepEqual(scanText(text), { secrets: [], personal: [] }, text);
  }
  assert.deepEqual(scanText(null), { secrets: [], personal: [] });
});

test('variable names with a prefix still count', () => {
  for (const text of [
    `Set ${join('DB_PASS', 'WORD=', 'S3cretValue99')} in prod`,
    `${join('POSTGRES_PASS', 'WORD: ', 'hunter2hunter2x')}`,
    `${join('SLACK_API', '_KEY=', 'abcd1234efgh5678')}`,
    `MY_${join('aws_secret_access', '_key = ', 'wJalrXUtnFEMI/K7MDENG/', 'bPxRfiCYEXAMPLEKEY')}`,
  ]) {
    assert.equal(scanText(text).secrets.length, 1, text);
    assert.equal(redactSecrets(text).removed, 1, text);
  }
  assert.deepEqual(scanText('the PASSWORD_HASH column and the DB_PASSWORD variable').secrets, [], 'no value, no secret');
});

test('an AWS access key ID counts cut short or run on, with a digit after the prefix', () => {
  for (const text of [
    `cut short: ${join('AKIA', 'Q7RT2MXP4KZB')}`,
    `exact: ${join('ASIA', 'Q7RT2MXP4KZBW3NV')}`,
    `run on: ${join('AKIA', 'Q7RT2MXP4KZBW3NVH')}`,
    `pasted twice: ${join('AKIA', 'Q7RT2MXP4KZBW3NV', 'AKIA', 'Q7RT2MXP4KZBW3NV')}`,
  ]) {
    assert.deepEqual(scanText(text).secrets.map((hit) => hit.kind), ['AWS_ACCESS_KEY'], text);
  }
  for (const text of [
    'The ASIAPACIFICREGIONAL team owns the replica.',
    `too short: ${join('AKIA', 'Q7RT2MX')}`,
    `inside a word: x${join('AKIA', 'Q7RT2MXP4KZBW3NV')}`,
  ]) {
    assert.deepEqual(scanText(text).secrets, [], text);
  }
});

test('a license key is a whole token of hyphen-joined groups with letters and digits', () => {
  for (const text of [
    `key ${join('ZXCVB-', '2ASDF-', 'QWE9R-', 'TY5UI-', 'OPLK')}.`,
    `${join('AB12-', 'CD34-', 'EF56-', 'GH78')}`,
    `(${join('A1B2C3-', 'D4E5F6-', 'G7H8I9-', 'J0K1L2-', 'M3N4O5-', 'P6Q7R8')})`,
  ]) {
    assert.deepEqual(scanText(text).secrets.map((hit) => hit.kind), ['LICENSE_KEY'], text);
  }
  for (const text of [
    'Released on 2026-11-07, ticket PAY-48, build 4.12.3.',
    'Request ID 3F2504E0-4F89-11D3-9A0C-0305E82C3301 in the log.',
    'Words like ABCDE-FGHIJ-KLMNO-PQRST carry no digit.',
    'Digits only: 1234-5678-9012-3456-7890.',
    'Three groups AB12-CD34-EF56 are not enough.',
    'Lowercase ab12-cd34-ef56-gh78 does not count.',
  ]) {
    assert.deepEqual(scanText(text).secrets, [], text);
  }
});

test('card numbers need a card issuer prefix and the Luhn check', () => {
  // A card followed by a CVV or an expiry date is still a card, and goes whole.
  for (const text of ['Card 4111 1111 1111 1111 123 leaked', 'card 4111 1111 1111 1111 05/27', '4111111111111111 123']) {
    assert.equal(scanText(text).secrets[0]?.kind, 'CARD_NUMBER', text);
  }
  assert.deepEqual(scanText('deployed 2026-11-07 2026-11-08 and 2026-11-09').secrets, [], 'dates are no card');
  assert.equal(redactSecrets('Card 4111 1111 1111 1111 123 leaked').text, `Card ${REDACTED} leaked`);
  assert.equal(scanText('card 4111-1111-1111-1111').secrets[0]?.kind, 'CARD_NUMBER');
  assert.equal(scanText('amex 378282246310005').secrets[0]?.kind, 'CARD_NUMBER');
  assert.deepEqual(scanText('card 4111 1111 1111 1112').secrets, [], 'fails Luhn');
  assert.deepEqual(scanText('id 9111111111111111').secrets, [], 'no issuer starts with 9');
});

const PERSONAL = {
  // .corp is not a delegated top-level domain: a made-up address that is
  // still an address. example.com and the like are reserved (RFC 2606).
  EMAIL: 'escalate to oncall.payments@payments-team.corp first',
  PHONE: 'call the vendor at +1 555 123 4567',
  ACCOUNT_ID: 'assigned to 5be24ba3f91c106033269289 at the time',
  US_SSN: 'the export held 078-05-1120 in clear text',
  IBAN: 'refunds went to DE89 3704 0044 0532 0130 00',
};

test('every personal data pattern finds its kind, and personal data is not a secret', () => {
  assert.deepEqual(Object.keys(PERSONAL).sort(), PERSONAL_PATTERNS.map((pattern) => pattern.kind).sort());
  for (const [kind, text] of Object.entries(PERSONAL)) {
    const { secrets, personal } = scanText(text);
    assert.ok(personal.some((hit) => hit.kind === kind), `${kind} not found in: ${text}`);
    assert.deepEqual(secrets, [], `${kind} must not block`);
  }
  assert.deepEqual(scanText('refunds went to DE89 3704 0044 0532 0130 01').personal, [], 'IBAN checksum');
  assert.equal(scanText('assigned to 557058:0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d').personal[0]?.kind, 'ACCOUNT_ID');
});

test('fields are scanned together; findings never carry the value', () => {
  const scan = scanFields({ title: 'Keys', statement: SECRETS.AWS_ACCESS_KEY, checks: ['ok', PERSONAL.EMAIL] });
  assert.deepEqual(scan.secrets, [{ kind: 'AWS_ACCESS_KEY', label: FINDING_LABELS.AWS_ACCESS_KEY }]);
  assert.deepEqual(scan.personal.map((hit) => hit.kind), ['EMAIL']);
  assert.deepEqual(scan.fields, { secrets: ['statement'], personal: ['checks'] });
  assert.doesNotMatch(JSON.stringify(scan), /IOSFODNN7/);
});

test('findings read as a list', () => {
  assert.equal(describeFindings([]), '');
  assert.equal(describeFindings([{ label: 'a JSON Web Token' }]), 'a JSON Web Token');
  assert.equal(describeFindings([{ label: 'a' }, { label: 'b' }, { label: 'c' }]), 'a, b and c');
});

const proposalOf = (statement) => ({ title: statement.slice(0, 120), statement, excerpt: statement, checks: suggestChecks(statement) });

test('screening drops proposals with a secret and keeps the rest with their personal data', () => {
  const screened = screenProposals({
    proposals: [
      proposalOf('Every migration on payments-db sets lock_timeout.'),
      proposalOf(`Never paste keys such as ${join('AKIA', 'IOSFODNN7', 'EXAMPLE')} into tickets.`),
      proposalOf(`Page ${'oncall.payments@payments-team.corp'} before a backfill.`),
    ],
    rationale: 'A migration locked the orders table.',
  });
  assert.equal(screened.blocked, 1);
  assert.deepEqual(screened.kept.map(({ proposal }) => proposal.statement.slice(0, 10)), ['Every migr', 'Page oncal']);
  assert.deepEqual(screened.kept[1].personal.map((hit) => hit.kind), ['EMAIL']);
  assert.equal(screened.rationale, 'A migration locked the orders table.');
  assert.equal(screened.rationaleBlocked, false);
  assert.deepEqual(screened.secrets.map((hit) => hit.kind), ['AWS_ACCESS_KEY']);
});

test('a root cause with a secret is dropped, the lessons stay', () => {
  const screened = screenProposals({
    proposals: [proposalOf('Every migration on payments-db sets lock_timeout.')],
    rationale: `The job ran with ${SECRETS.URL_CREDENTIALS}.`,
  });
  assert.equal(screened.blocked, 0);
  assert.equal(screened.kept.length, 1);
  assert.equal(screened.rationale, null);
  assert.equal(screened.rationaleBlocked, true);
  assert.deepEqual(screened.kept[0].personal, [], 'the dropped root cause flags nothing');
  assert.deepEqual(screenProposals({ proposals: [] }), { kept: [], blocked: 0, rationale: null, rationaleBlocked: false, secrets: [] });
});

test('audit lines: blocked saves name the path, the kinds and the fields, and personal data is flagged', () => {
  assert.deepEqual(
    describeAudit({ action: 'LESSON_BLOCKED', actor: 'a', detail: { path: 'manual', kinds: ['AWS_ACCESS_KEY'], fields: ['statement'], count: 1 } }),
    { label: 'Lesson not stored: it looked like it held a secret', detail: 'written by hand; an AWS access key ID; in statement', by: 'user' },
  );
  assert.equal(
    describeAudit({ action: 'LESSON_BLOCKED', actor: 'a', detail: { path: 'rovo', kinds: ['JWT', 'SLACK_TOKEN'], fields: [], count: 2, rationale: true } }).detail,
    'drafted by the Rovo agent; a JSON Web Token, a Slack token; 2 lessons not stored; root cause not stored',
  );
  assert.equal(
    describeAudit({ action: 'LESSON_PROPOSED', actor: 'a', detail: { extractor: 'rules-v1', personal: ['EMAIL', 'PHONE'] } }).detail,
    'from the description, by rules; possible personal data: an e-mail address, a phone number',
  );
  assert.equal(
    describeAudit({ action: 'AI_ACCESS', actor: 'a', detail: { client: 'rovo', purpose: 'draft', level: 'OPEN', decision: 'SENT', created: 1, duplicates: 0, blocked: 1 } }).detail,
    'Rovo agent; lessons drafted by an AI client; OPEN; proposals stored; 1 proposed, 0 already there; 1 not stored: secret found',
  );
});

test('secrets are replaced before text goes to an AI client; everything else stays', () => {
  const text = [
    'Root cause: a migration without lock_timeout.',
    SECRETS.AWS_ACCESS_KEY,
    SECRETS.URL_CREDENTIALS,
    'The test card 4111 1111 1111 1112 failed the Luhn check, order 1699999999999.',
    PERSONAL.EMAIL,
  ].join('\n');
  const { text: clean, removed } = redactSecrets(text);
  assert.equal(removed, 2);
  assert.doesNotMatch(clean, /IOSFODNN7|hunter22/);
  assert.equal(clean.split(REDACTED).length - 1, 2);
  assert.match(clean, /Root cause: a migration without lock_timeout\./);
  assert.match(clean, /4111 1111 1111 1112 failed the Luhn check, order 1699999999999/, 'what only looks like a secret stays');
  assert.match(clean, /oncall\.payments@payments-team\.corp/, 'personal data is not a secret');
  for (const example of Object.values(SECRETS)) {
    const result = redactSecrets(example);
    assert.ok(result.removed >= 1, example);
    assert.deepEqual(scanText(result.text).secrets, [], `nothing left in: ${result.text}`);
  }
  // A private key goes as a whole block, not just its first line.
  const key = `before ${join('-----BEGIN ', 'OPENSSH PRIVATE', ' KEY-----')} b3BlbnNzaC1rZXk ${join('-----END ', 'OPENSSH PRIVATE', ' KEY-----')} after`;
  assert.equal(redactSecrets(key).text, `before ${REDACTED} after`);
  assert.equal(redactSecrets(SECRETS.PRIVATE_KEY).text, REDACTED, 'no END line: to the end of the text');
  assert.deepEqual(redactSecrets(undefined), { text: '', removed: 0 });
});

test('evidence: a secret refuses the attestation and is audited by kind only; personal data is stored and flagged', () => {
  // Ordinary evidence: a link and a note.
  const plain = scanText('https://bitbucket.org/acme/payments/pull-requests/42 merged, lock_timeout set to 5s; see RUNBOOK-12');
  assert.deepEqual([plain.secrets, plain.personal], [[], []]);
  // A token pasted along with a CI link is a secret: the attestation is refused.
  const pasted = scanText(`CI run https://ci.example.test/run/42?access=${join('gh', 'p_', 'b'.repeat(36))}`);
  assert.deepEqual(pasted.secrets.map((hit) => hit.kind), ['GITHUB_TOKEN']);
  // An e-mail address is personal data: stored, and flagged.
  const person = scanText('Confirmed by oncall.payments@payments-team.corp on the call');
  assert.deepEqual([person.secrets.length, person.personal.map((hit) => hit.kind)], [0, ['EMAIL']]);

  const blocked = describeAudit({
    action: 'ATTESTATION_BLOCKED',
    actor: 'a',
    detail: { checkId: 'C1', check: 'lock_timeout is set', lesson: 'Every migration sets lock_timeout.', kinds: ['GITHUB_TOKEN'] },
  });
  assert.equal(blocked.label, 'Attestation not stored: the evidence looked like it held a secret');
  assert.equal(blocked.detail, `"lock_timeout is set" from the lesson "Every migration sets lock_timeout."; ${FINDING_LABELS.GITHUB_TOKEN}`);
  const attested = describeAudit({
    action: 'CHECK_ATTESTED',
    actor: 'a',
    detail: { checkId: 'C1', check: 'lock_timeout is set', evidence: 'Confirmed by oncall.payments@payments-team.corp on the call', personal: ['EMAIL'] },
  });
  assert.equal(attested.detail, `"lock_timeout is set"; evidence: Confirmed by oncall.payments@payments-team.corp on the call; possible personal data: ${FINDING_LABELS.EMAIL}`);
  // Entries written before E1 read as before.
  assert.equal(describeAudit({ action: 'CHECK_ATTESTED', actor: 'a', detail: { check: 'x', evidence: 'PR 42' } }).detail, '"x"; evidence: PR 42');

  // The resolver scans before it stores, keeps no text of a refused attestation, and flags the panel's evidence.
  const resolvers = readFileSync(new URL('../../src/resolvers/index.js', import.meta.url), 'utf8');
  const attest = resolvers.slice(resolvers.indexOf("define('attest'"), resolvers.indexOf("define('withdraw'"));
  assert.ok(attest.indexOf('refuseSecretEvidence(') > 0 && attest.indexOf('refuseSecretEvidence(') < attest.indexOf('await attest('), attest);
  const refuse = resolvers.slice(resolvers.indexOf('const refuseSecretEvidence'), resolvers.indexOf('const withEvidenceFlags'));
  const blockedDetail = refuse.match(/action: 'ATTESTATION_BLOCKED'[\s\S]*?detail: \{([^}]*)\}/)[1];
  assert.doesNotMatch(blockedDetail, /evidence/);
  assert.match(resolvers, /evaluation: withEvidenceFlags\(result\.evaluation\)/);
});
