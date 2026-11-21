import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  PERSONAL_PATTERNS,
  REDACTED,
  redactSecrets,
  scanFields,
  scanText,
  screenProposals,
  SECRET_PATTERNS,
} from '../../src/core/input.js';

// Adversarial tests of the secret and personal data scan (decision J): values
// the scan must find although they are bent out of shape, values it must leave
// alone although they look like secrets, long inputs built to make the
// expressions backtrack, and the pattern list it shares with the git hooks.
// A test marked todo with "DEFECT" fails on the current code and says what is
// wrong; the rest pin what holds today.
//
// Fake values are put together from pieces at test time, so that neither the
// repository's own secret scan nor a host's push protection takes this file
// for a leak. None of them is real. Card numbers are completed with their
// Luhn digit here; domains are reserved or not delegated (.corp, .invalid).

const join = (...parts) => parts.join('');
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PATTERN_FILE = readFileSync(new URL('../../../scripts/hooks/secret-patterns.txt', import.meta.url), 'utf8');

const secretKinds = (text) => scanText(text).secrets.map((hit) => hit.kind);
const personalKinds = (text) => scanText(text).personal.map((hit) => hit.kind);

// Sixteen characters after the prefix, as an AWS access key ID has.
const AWS_BODY = join('Q7RT2MXP', '4KZBW3NV');
const awsKey = (body = AWS_BODY, prefix = 'AKIA') => join(prefix, body);

// A number of the given prefix and length that passes the Luhn check.
const luhnOk = (digits) => {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
};
const card = (prefix, length = 16) => {
  const body = prefix.padEnd(length - 1, '0');
  for (let check = 0; check < 10; check += 1) {
    if (luhnOk(`${body}${check}`)) return `${body}${check}`;
  }
  throw new Error('no check digit');
};
const grouped = (digits, separator = ' ') => digits.match(/.{1,4}/g).join(separator);

// --- AWS access key IDs ------------------------------------------------------

test('an AWS access key ID is found whole, cut short by one to four characters, and inside a URL query', () => {
  for (const text of [
    `key ${awsKey()}`,
    `cut by one ${awsKey(AWS_BODY.slice(0, 15))}`,
    `cut by three ${awsKey(AWS_BODY.slice(0, 13))}`,
    `cut by four ${awsKey(AWS_BODY.slice(0, 12))}`,
    `https://files.invalid/get?key=${awsKey()}&x=1`,
    `"${awsKey(AWS_BODY, 'ASIA')}",`,
  ]) {
    assert.deepEqual(secretKinds(text), ['AWS_ACCESS_KEY'], text);
  }
  assert.deepEqual(secretKinds(`cut by five ${awsKey(AWS_BODY.slice(0, 11))}`), [], 'eleven characters are too few');
});

test(
  'an AWS access key ID made only of letters is found, as about one real key in 28 is',
  () => {
    // Real IDs use the base32 alphabet A–Z, 2–7: (26/32)^16 ≈ 3.6 % have no digit.
    assert.deepEqual(secretKinds(`key ${awsKey('I'.repeat(16))}`), ['AWS_ACCESS_KEY']);
    assert.deepEqual(secretKinds(`key ${awsKey(join('QRTMXPKZ', 'BWNVHJLC'))}`), ['AWS_ACCESS_KEY']);
    // Without a digit only a whole key counts: a word in capitals of another
    // length does not.
    for (const body of ['I'.repeat(15), 'I'.repeat(17)]) {
      assert.deepEqual(secretKinds(`word ${awsKey(body)}`), [], body);
    }
    assert.deepEqual(secretKinds('The ASIAPACIFICREGIONAL team and the ASIAPACIFICREGIONteam'), []);
  },
);

test(
  'an AWS access key ID that runs on into lower-case letters or an underscore is still found',
  () => {
    assert.deepEqual(secretKinds(`the key ${awsKey()}was rotated`), ['AWS_ACCESS_KEY']);
    assert.deepEqual(secretKinds(`backup ${awsKey()}_old`), ['AWS_ACCESS_KEY']);
  },
);

test(
  'an AWS access key ID with an invisible character inside is still found',
  () => {
    for (const invisible of ['\u200b', '\u00ad', '\u2060', '\ufeff']) {
      const text = `key ${join('AKIA', AWS_BODY.slice(0, 8), invisible, AWS_BODY.slice(8))}`;
      assert.deepEqual(secretKinds(text), ['AWS_ACCESS_KEY'], JSON.stringify(invisible));
    }
  },
);

test(
  'an AWS access key ID wrapped onto a second line is still found',
  { todo: 'DEFECT (low): a key split by a line break with fewer than 12 characters before it is not found' },
  () => {
    assert.deepEqual(secretKinds(`key ${join('AKIA', AWS_BODY.slice(0, 8))}\n${AWS_BODY.slice(8)} was in the log`), ['AWS_ACCESS_KEY']);
  },
);

test('redaction takes out a key hidden by an invisible character, and text without one comes back as it was', () => {
  const hidden = `key ${join('AKIA', AWS_BODY.slice(0, 8), String.fromCharCode(0x200b), AWS_BODY.slice(8))} leaked`;
  assert.deepEqual(redactSecrets(hidden), { text: `key ${REDACTED} leaked`, removed: 1 });
  const plain = 'Every migration sets lock_timeout; see RUNBOOK-12, café, naïve, 10–20 min.';
  assert.deepEqual(redactSecrets(plain), { text: plain, removed: 0 });
});

test('a lower-case or full-width look-alike of an AWS key ID is not a key and blocks nothing', () => {
  // AWS key IDs are upper case; a lower-cased one does not authenticate.
  assert.deepEqual(secretKinds(`key ${awsKey().toLowerCase()}`), []);
  const fullWidth = [...awsKey()].map((char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0)).join('');
  assert.deepEqual(secretKinds(`key ${fullWidth}`), []);
});

// --- Tokens of named services --------------------------------------------------

test('current forms of the named services are found: fine-grained and server GitHub tokens, project OpenAI keys, restricted Stripe keys, encrypted and PGP private keys', () => {
  const cases = {
    GITHUB_TOKEN: [join('github', '_pat_', '11ABCDEFG0', 'a'.repeat(70)), join('gh', 's_', 'A1'.repeat(18))],
    OPENAI_KEY: [join('sk', '-proj-', 'Ab1'.repeat(20))],
    ANTHROPIC_KEY: [join('sk', '-ant-', 'api03-', 'x'.repeat(30))],
    STRIPE_KEY: [join('rk', '_live_', 'Ab1'.repeat(8))],
    HUGGING_FACE_TOKEN: [join('h', 'f_', 'A'.repeat(34))],
    PRIVATE_KEY: [join('-----BEGIN ', 'ENCRYPTED PRIVATE', ' KEY-----'), join('-----BEGIN ', 'PGP PRIVATE', ' KEY BLOCK-----')],
  };
  for (const [kind, values] of Object.entries(cases)) {
    for (const value of values) assert.ok(secretKinds(`env had ${value} in it`).includes(kind), `${kind}: ${value.slice(0, 12)}`);
  }
});

test(
  'Slack app-level and refresh tokens are found like the other Slack tokens',
  () => {
    assert.ok(secretKinds(`socket mode used ${join('xa', 'pp-', '1-A0123BCDEF-1234567890-', 'abcdef0123456789')}`).includes('SLACK_TOKEN'));
    assert.ok(secretKinds(`refresh ${join('xo', 'xe-', '1-', 'abcdef0123456789abcdef')}`).includes('SLACK_TOKEN'));
  },
);

test(
  'credentials in an Authorization header are found whatever the scheme and its letter case',
  () => {
    assert.ok(secretKinds(`curl -H "Authorization: ${join('Bas', 'ic ', 'ZGVwbG95OlRyMHViNGRvcjM=')}"`).length > 0, 'Basic');
    assert.ok(secretKinds(`authorization: ${join('bea', 'rer ', 'abc123DEF456ghi789JKL0')}`).length > 0, 'lower-case bearer');
    assert.ok(secretKinds(`Authorization: ${join('BAS', 'IC ')}${btoa(join('ci-bot:', 'S3cret', 'Value'))}`).length > 0, 'upper-case Basic');
    // Basic counts only when it decodes to user:password with a real password.
    for (const text of [
      `Authorization: Basic ${btoa('user:password')}`,
      `Authorization: Basic ${btoa('deploy:changeme')}`,
      'Basic responsibilities of the on-call engineer',
      'basic troubleshootingsteps first',
    ]) {
      assert.deepEqual(secretKinds(text), [], text);
    }
  },
);

test(
  'a private key body pasted without its BEGIN line is found',
  { todo: 'DEFECT (low): only the BEGIN header is matched; a pasted base64 body of a PKCS#8 key (MIIEv…) passes' },
  () => {
    assert.ok(secretKinds(join('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'BKcwggSjAgEAAoIBAQC', 'x7'.repeat(100))).includes('PRIVATE_KEY'));
  },
);

test('a JSON Web Token is found and its header alone is not', () => {
  const header = join('ey', 'JhbGciOiJIUzI1NiJ9');
  assert.deepEqual(secretKinds(`cookie ${join(header, '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N')}`), ['JWT']);
  assert.deepEqual(secretKinds(`only ${header}`), []);
});

// --- Passwords in connection strings, URLs and assignments --------------------

test('passwords in connection strings and URLs with credentials are found', () => {
  const password = join('Tr0ub4', 'dor3');
  for (const text of [
    `mongodb+srv://app:${password}@cluster0.invalid/orders`,
    `https://deploy:${password}@ci.invalid/`,
    `Server=db;User Id=sa;${join('Pass', 'word=')}${password};`,
    `Server=db;Uid=sa;${join('P', 'wd=')}${password};`,
    `jdbc:postgresql://db.invalid/app?user=app&${join('pass', 'word=')}${password}`,
    `"${join('pass', 'word')}" : "${password}"`,
  ]) {
    assert.ok(secretKinds(text).length > 0, text);
  }
});

test(
  'a password containing an unescaped @ inside a URL is still found',
  { todo: 'DEFECT (low): URL_CREDENTIALS needs three characters before the first @, so app:p@ssW0rd@host passes' },
  () => {
    assert.ok(secretKinds(`postgres://app:${join('p@ss', 'W0rd')}@db.invalid/orders`).includes('URL_CREDENTIALS'));
  },
);

test(
  'keys and passwords assigned to the variable names postmortems use most are found',
  () => {
    const value = join('Tr0ub4', 'dor3xyz');
    const missed = [
      join('SECRET', '_KEY='),
      join('TOK', 'EN='),
      join('GITHUB', '_TOKEN='),
      join('DB_PA', 'SS='),
      join('PGPASS', 'WORD='),
      join('pass', 'phrase: '),
      join('private', '_key='),
      join('mysql --pass', 'word '),
    ].filter((name) => secretKinds(`${name}${value}`).length === 0);
    assert.deepEqual(missed, []);
    // The short names start a word, and a plain word after them is not a value.
    for (const text of [
      `bypass=${value}`,
      `compass: ${value}`,
      'pass: true',
      'token: required',
      '--pass through',
      'the PASSWORD_HASH column and the DB_PASSWORD variable',
      'GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    ]) {
      assert.deepEqual(secretKinds(text), [], text);
    }
    // A long value of one word still counts: only hyphen-joined words are prose.
    assert.ok(secretKinds(join('pass', 'word: ', 'correcthorsebatterystaple')).includes('PASSWORD_ASSIGNMENT'));
  },
);

test('placeholders, plain words and settings such as lock_timeout=5000 block nothing', () => {
  for (const text of [
    'Every migration sets lock_timeout=5000 and statement_timeout=30000.',
    'curl -H "Authorization: Bearer <token>" against the staging API',
    'export API_KEY=<your-api-key-here> before the run',
    'password: ${{ secrets.DB_PASSWORD }}',
    'the password was rotated; a password reset; passwords expire',
    'password: required',
    'secret: changeme',
    'postgres://user:password@localhost:5432/orders',
    'use a Bearer token; Bearer tokens expire after an hour of idle time',
  ]) {
    assert.deepEqual(secretKinds(text), [], text);
  }
});

test(
  'a sentence of hyphen-joined words after "password:", "secret:" or "Bearer" is not a secret',
  () => {
    for (const text of [
      'password: rotated-every-quarter',
      'secret: kept-in-the-vault-only',
      'api_key: stored-in-forge-secret-store',
      join('Bea', 'rer authentication-is-required-everywhere'),
    ]) {
      assert.deepEqual(secretKinds(text), [], text);
    }
  },
);

// --- Hashes, identifiers and names that are not secrets -----------------------

test('the 12-hex stamp hash, commit shas of 7 to 40 hex digits, SHA-256 digests and UUIDs block nothing', () => {
  const sha256 = join('2d711642b726b04401627ca9', 'fbac32f5c8530fb1903cc4db', '02258717921a4881');
  const sha1 = join('11f6ad8ec52a2984abaa', 'fafd8c3b7cbd9d0ab0b2');
  for (const text of [
    'approved under stamp 3f9a1c2b4d5e',
    'approved under stamp 3F9A1C2B4D5E',
    'fixed in commit 3f9a1c2',
    `fixed in commit ${sha1}`,
    `evidence: sha256:${sha256}`,
    `image@sha256:${sha256}`,
    `digest ${sha256.toUpperCase()}`,
    'request 3f2504e0-4f89-11d3-9a0c-0305e82c3301',
    'request 3F2504E0-4F89-11D3-9A0C-0305E82C3301',
    'id dGhpcyBpcyBhIGxvbmcgaWRlbnRpZmllciB0aGF0IGxvb2tzIGxpa2UgYmFzZTY0',
    'pod payments-7d9f8c6b5-x2k4m on node 10.0.0.12:5432',
    'arn:aws:iam::123456789012:role/deploy',
    'Released on 2026-11-07 10:42:00 +01:00, build 20261107.1, v1.2.3-rc.4',
    'deploy 1699999999999 failed; ISBN 978-3-16-148410-0; GTIN 4006381333931',
  ]) {
    assert.deepEqual(secretKinds(text), [], text);
  }
});

test('any run of exactly 24 hex digits is flagged as an Atlassian account ID, never blocked', () => {
  // A prefix of a SHA-256 digest or a database object ID looks the same as an
  // account ID; flagging it is the price of finding account IDs, and a flag
  // does not stop the save.
  for (const text of ['object 507f1f77bcf86cd799439011', 'trace 2d711642b726b04401627ca9']) {
    assert.deepEqual(scanText(text), { secrets: [], personal: [{ kind: 'ACCOUNT_ID', label: 'an Atlassian account ID' }] }, text);
  }
});

test(
  'a name or a branch that starts with "sk-" and carries a digit is not an API key',
  () => {
    for (const text of [
      `see the ${join('sk', '-payments-migration-runbook-v2')} page`,
      `branch ${join('sk', '-42-retry-the-refund-job')}`,
      `the ${join('sk', '-learn-pipeline-v2-release-notes')} doc`,
    ]) {
      assert.deepEqual(secretKinds(text), [], text);
    }
  },
);

test('upper-case identifiers made of a word and numbers are not license keys', () => {
  // A license key needs two groups that mix letters and digits. An identifier
  // whose groups do so too (a SKU such as MBP14-M3PRO-…) still reads as one:
  // nothing in its shape tells it from a key.
  for (const text of [
    `invoice ${join('ORDER-', '2026-1107-0042')} was paid twice`,
    `the ${join('PAYM-', '1234-HOTFIX-2026')} branch`,
    `release ${join('PAYM-', '2026-RC1X-0042')} went out`,
  ]) {
    assert.deepEqual(secretKinds(text), [], text);
  }
  assert.deepEqual(secretKinds(`key ${join('AB12-', 'CDEF-', 'GHIJ-', 'KL34')}`), ['LICENSE_KEY'], 'two mixed groups are enough');
});

test('a license key is upper case with four to six groups; lower case, three groups or a group of seven do not count', () => {
  assert.deepEqual(secretKinds(`key ${join('ABCDE-', '12345-', 'FGH6J-', 'K7LMN-', 'PQ8R5')}`), ['LICENSE_KEY']);
  for (const text of [
    join('abcde-', '12345-', 'fgh6j-', 'k7lmn-', 'pq8r5'),
    join('ABCDE-', '12345-', 'FGH6J'),
    join('ABCDE-', '12345-', 'FGH6J-', 'K7LMN-', 'PQ8R5XY'),
    join('ABCDE ', '12345 ', 'FGH6J ', 'K7LMN ', 'PQ8R5'),
  ]) {
    assert.deepEqual(secretKinds(text), [], text);
  }
});

// --- Payment cards ------------------------------------------------------------

test('a card number is found with spaces, dashes or both, at 13 to 19 digits, and only when it passes the Luhn check', () => {
  const visa = card('4');
  const mastercard = card('51');
  const amex = card('37', 15);
  for (const text of [
    `card ${grouped(visa)}`,
    `card ${grouped(visa, '-')}`,
    `card ${visa.slice(0, 4)} ${visa.slice(4, 8)}-${visa.slice(8, 12)} ${visa.slice(12)}`,
    `card ${grouped(mastercard)}`,
    `amex ${amex}`,
    `card#${visa}`,
    `card ${grouped(card('4', 19))}`,
    `card ${grouped(visa)} 123 05/27`,
  ]) {
    assert.deepEqual(secretKinds(text), ['CARD_NUMBER'], text);
  }
  const wrong = `${visa.slice(0, 15)}${(Number(visa[15]) + 1) % 10}`;
  assert.deepEqual(secretKinds(`card ${grouped(wrong)}`), [], 'fails the Luhn check');
  assert.deepEqual(secretKinds(`id ${card('9')}`), [], 'no issuer starts with 9');
});

test('a card number with no-break spaces between its groups is found, as text pasted from a rich editor has them', () => {
  const visa = card('4');
  for (const separator of ['\u00a0', '\u202f']) {
    assert.deepEqual(secretKinds(`card ${grouped(visa, separator)}`), ['CARD_NUMBER'], JSON.stringify(separator));
  }
  assert.equal(redactSecrets(`card ${grouped(visa, '\u00a0')} leaked`).text, `card ${REDACTED} leaked`);
});

test(
  'a card number with double spaces or dots between its groups is found',
  { todo: 'DEFECT (low): only one space or dash separates groups, so double spaces or dots between the groups hide a card' },
  () => {
    const visa = card('4');
    for (const separator of ['  ', '.']) {
      assert.deepEqual(secretKinds(`card ${grouped(visa, separator)}`), ['CARD_NUMBER'], JSON.stringify(separator));
    }
  },
);

test('card numbers of Discover 644–649, UnionPay and Maestro are found, and numbers no issuer uses still are not', () => {
  for (const prefix of ['644', '649', '62', '6759', '50', '56']) {
    assert.deepEqual(secretKinds(`card ${grouped(card(prefix))}`), ['CARD_NUMBER'], prefix);
  }
  for (const prefix of ['1', '7', '8', '9', '20', '21', '28', '31']) {
    assert.deepEqual(secretKinds(`id ${card(prefix)}`), [], prefix);
  }
  assert.deepEqual(secretKinds('deploy 1699999999999 and order 1234567890123'), [], 'a timestamp in milliseconds is no card');
});

// --- Personal data: flagged, never blocking -----------------------------------

test('an e-mail address is flagged and does not block; addresses on reserved domains are not flagged, in any letter case', () => {
  for (const text of ['mail oncall@payments-team.corp', 'mail oncall+pay@payments-team.corp', 'mail <oncall@payments-team.corp>']) {
    assert.deepEqual(scanText(text), { secrets: [], personal: [{ kind: 'EMAIL', label: 'an e-mail address' }] }, text);
  }
  for (const text of ['mail ops@example.com', 'mail OPS@EXAMPLE.COM', 'mail ops@payments.TEST', 'mail ops@payments.invalid', 'mail root@localhost']) {
    assert.deepEqual(personalKinds(text), [], text);
  }
  const screened = screenProposals({ proposals: [{ title: 'Page on-call', statement: 'Page oncall@payments-team.corp before a backfill.', checks: [] }] });
  assert.equal(screened.blocked, 0);
  assert.deepEqual(screened.kept[0].personal.map((hit) => hit.kind), ['EMAIL']);
});

test('package versions, scoped npm names and action refs are not e-mail addresses', () => {
  for (const text of ['upgrade @forge/api@11.0.0', 'pin react@18.2.0', 'uses: actions/checkout@v4', 'https://registry.npmjs.org/@forge/api']) {
    assert.deepEqual(scanText(text), { secrets: [], personal: [] }, text);
  }
});

test(
  'an SSH remote such as git@bitbucket.org:acme/payments.git is not flagged as an e-mail address',
  { todo: 'DEFECT (low, flag only): the git user of an SSH remote reads as an address, so the lesson shows "Possible personal data"' },
  () => {
    assert.deepEqual(personalKinds('clone git@bitbucket.org:acme/payments.git first'), []);
  },
);

test(
  'an address on a host named example under a real domain is flagged',
  () => {
    assert.deepEqual(personalKinds(`mail ${join('oncall', '@', 'example.', 'payments', '.corp')}`), ['EMAIL']);
  },
);

test('phone numbers with a country code or an area code in parentheses are flagged, never blocked; names are not personal data the scan looks for', () => {
  for (const text of ['call +44 20 7946 0958', 'call (555) 123-4567', 'call +1 555 123 4567']) {
    assert.deepEqual(scanText(text), { secrets: [], personal: [{ kind: 'PHONE', label: 'a phone number' }] }, text);
  }
  // README and the design list the kinds flagged; a person's name is not one of them.
  assert.deepEqual(scanText('Alice Smith confirmed the rollback with Bob Jones.'), { secrets: [], personal: [] });
});

test(
  'phone numbers without a country code or parentheses are flagged',
  { todo: 'DEFECT (low, flag only): 555-123-4567, 555.123.4567 and 8 (800) 555-35-35 are not flagged' },
  () => {
    for (const text of ['call 555-123-4567', 'call 555.123.4567', 'call 8 (800) 555-35-35']) {
      assert.deepEqual(personalKinds(text), ['PHONE'], text);
    }
  },
);

// --- Robustness: odd input, state, failures -----------------------------------

test('null, undefined, numbers, objects, arrays and String objects scan as empty and never throw', () => {
  const empty = { secrets: [], personal: [] };
  for (const value of [null, undefined, '', 0, 42, true, {}, [], [awsKey()], { value: awsKey() }]) {
    assert.deepEqual(scanText(value), empty, String(value));
  }
  assert.deepEqual(scanFields(null), { secrets: [], personal: [], fields: { secrets: [], personal: [] } });
  assert.deepEqual(scanFields(undefined), { secrets: [], personal: [], fields: { secrets: [], personal: [] } });
  assert.deepEqual(redactSecrets(42), { text: '', removed: 0 });
  assert.deepEqual(screenProposals({ proposals: null }), { kept: [], blocked: 0, rationale: null, rationaleBlocked: false, secrets: [] });
});

test('every field of a lesson and every check title is scanned, whichever holds the secret', () => {
  const key = awsKey();
  for (const name of ['title', 'statement', 'excerpt', 'quote', 'reason']) {
    const scan = scanFields({ [name]: `rotate ${key}` });
    assert.deepEqual(scan.fields.secrets, [name], name);
  }
  assert.deepEqual(scanFields({ checks: ['ok', `rotate ${key}`] }).fields.secrets, ['checks']);
  const screened = screenProposals({ proposals: [{ title: 'ok', statement: 'ok', checks: [{ title: `rotate ${key}` }] }] });
  assert.equal(screened.blocked, 1, 'a secret in a check title drops the proposal');
});

test('scanning the same text twice gives the same answer: no expression keeps state between calls', () => {
  const text = [awsKey(), join('sk', '-proj-', 'Ab1'.repeat(20)), grouped(card('4')), 'oncall@payments-team.corp'].join(' and ');
  const first = scanText(text);
  for (let round = 0; round < 5; round += 1) assert.deepEqual(scanText(text), first);
  for (const pattern of [...SECRET_PATTERNS, ...PERSONAL_PATTERNS]) assert.equal(pattern.pattern.lastIndex, 0, pattern.kind);
});

test('an exception inside the scan propagates instead of passing for a clean result, so the save stops', () => {
  const exploding = new Proxy([], {
    get(target, key) {
      if (key === Symbol.iterator || key === 'map' || key === 'length') throw new Error('scan failed');
      return target[key];
    },
  });
  assert.throws(() => scanFields({ checks: exploding }), /scan failed/);
  assert.throws(() => screenProposals({ proposals: [{ title: 'x', statement: 'x', checks: exploding }] }), /scan failed/);
});

test('the scan that refuses a save has no try or catch, and every resolver that stores a lesson or a reason scans first', () => {
  const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
  assert.doesNotMatch(read('resolvers/lessoninput.js'), /\btry\s*\{|\bcatch\s*[({]|\.catch\(/, 'a failed scan or audit must not be swallowed');
  const blocks = (source) => source.split(/(?=define\(')/).slice(1);
  for (const path of ['resolvers/index.js', 'resolvers/confluence.js']) {
    for (const block of blocks(read(path))) {
      const name = block.slice(8, block.indexOf("'", 8));
      const stores = ['createProposal(', 'updateProposal(', 'addSendBack('].map((call) => block.indexOf(call)).filter((at) => at >= 0);
      if (!stores.length) continue;
      const scans = ['refuseSecrets(', 'screenProposals('].map((call) => block.indexOf(call)).filter((at) => at >= 0);
      assert.ok(scans.length && Math.min(...scans) < Math.min(...stores), `${path} ${name}: stores before it scans`);
    }
  }
  const rovo = read('rovo.js');
  const draft = rovo.slice(rovo.indexOf('const draftFor'));
  assert.ok(draft.indexOf('screenProposals(') > 0 && draft.indexOf('screenProposals(') < draft.indexOf('createProposal('), 'the AI draft scans before it stores');
});

test('redaction removes every secret the scan finds, never leaves one behind, and the findings never carry the value', () => {
  const password = join('Tr0ub4', 'dor3');
  const found = [
    awsKey(),
    awsKey(AWS_BODY.slice(0, 12)),
    join('github', '_pat_', '11ABCDEFG0', 'a'.repeat(70)),
    join('sk', '-proj-', 'Ab1'.repeat(20)),
    join('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N'),
    `mongodb+srv://app:${password}@cluster0.invalid/orders`,
    `Server=db;${join('Pass', 'word=')}${password};`,
    grouped(card('4')),
    join('ABCDE-', '12345-', 'FGH6J-', 'K7LMN-', 'PQ8R5'),
    `${join('-----BEGIN ', 'PGP PRIVATE', ' KEY BLOCK-----')}\nlQOYBF…\n${join('-----END ', 'PGP PRIVATE', ' KEY BLOCK-----')}`,
  ];
  for (const value of found) {
    const text = `before ${value} after`;
    assert.ok(scanText(text).secrets.length > 0, value.slice(0, 16));
    const { text: clean, removed } = redactSecrets(text);
    assert.ok(removed >= 1, value.slice(0, 16));
    assert.ok(clean.includes(REDACTED) && clean.startsWith('before ') && clean.endsWith(' after'), clean);
    assert.deepEqual(scanText(clean).secrets, [], `left behind: ${clean}`);
    assert.ok(!JSON.stringify(scanFields({ statement: text })).includes(value), 'a finding carries the value');
  }
});

// --- Performance --------------------------------------------------------------

// Near matches of every rule, repeated to 80 KB and 200 KB. An earlier set of
// expressions took 12 s on 80 KB; linear expressions take milliseconds. The
// bound is generous so that a slow CI runner does not flake.
const NEAR_MISSES = [
  'a.', 'A-', 'sk-', 'sk-a1', 'eyJaaaaaaaaa.', 'eyJaaaaaaaa.eyJaaaaaaaa.', 'x://', 'x://a:', 'a@a.', 'aaaa@', 'password ',
  'password=', 'password:                ', 'pwd=a', 'AKIA', 'AKIA1', join('AKIA', 'AAAAAAAAAAA1'), 'ABCD-', 'ABCD-1234-', 'ABCD1-',
  '4111 ', '4 ', '4-', '1 ', '1-', '4 1', '+1 ', '+1 (1) ', '+1 2 33 ', '(555) ', join('-----BEGIN ', 'A '),
  join('-----BEGIN ', 'RSA PRIVATE', ' KEY-----'), 'ghp_', 'xoxb-', 'hooks.slack.com/services/T1/B', 'Bearer ', 'Bearer a',
  'AccountKey=', '123456789:', '1234567890:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ', 'DE89 ', 'DE89 3704 ', 'DE89 ABCD ',
  '123-45-', 'a:a@', '://a:b@', 'secret:"', '"api_key": "', 'SG.', 'hf_', 'npm_', 'glpat-', 'ATATT', 'AIza', 'sk_live_',
  'aws_secret_access_key=', '0123456789abcdef',
];
const fill = (unit, size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);

for (const size of [80_000, 200_000]) {
  test(`${size / 1000} KB of near matches of every rule scan, redact and screen in under 2 s each`, () => {
    let slowest = { ms: 0, unit: '' };
    for (const unit of NEAR_MISSES) {
      const text = fill(unit, size);
      const started = performance.now();
      scanText(text);
      redactSecrets(text);
      scanFields({ statement: text });
      const ms = performance.now() - started;
      if (ms > slowest.ms) slowest = { ms, unit };
      assert.ok(ms < 2000, `${Math.round(ms)} ms on ${JSON.stringify(unit)} × ${size}`);
    }
    // Single long runs: a prefix followed by one character class to the end.
    for (const text of [`AKIA${'A'.repeat(size)}a`, `+${'1'.repeat(size)}`, `x://${'a'.repeat(64)}:${'b'.repeat(size)}`, `${'a'.repeat(size)}@`, `eyJ${'a'.repeat(size)}`]) {
      const started = performance.now();
      scanText(text);
      redactSecrets(text);
      assert.ok(performance.now() - started < 2000, `${Math.round(performance.now() - started)} ms on ${text.slice(0, 8)}…`);
    }
  });
}

// --- The pattern list shared with the git hooks -------------------------------

const hookRules = PATTERN_FILE.split('\n')
  .filter((line) => line && !line.startsWith('#'))
  .map((line) => {
    const [kind, regex, also] = line.split('\t');
    return { kind, regex, also };
  });

// What secret_hits of scripts/hooks/lib.sh counts, rule by rule, on a text.
const hookKinds = (text) => {
  const script =
    '. scripts/hooks/lib.sh; f="$(mktemp)"; cat > "$f"; ' +
    'grep -v "^#" scripts/hooks/secret-patterns.txt | cut -f1 | while read -r k; do [ -n "$k" ] && printf "%s=%s\\n" "$k" "$(secret_hits "$f" "$k")"; done; rm -f "$f"';
  const run = spawnSync('bash', ['-c', script], { cwd: ROOT, input: text, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout
    .trim()
    .split('\n')
    .map((line) => line.split('='))
    .filter(([, count]) => Number(count) > 0)
    .map(([kind]) => kind);
};

test('every line of the hook pattern list has a kind, a tab-separated expression that grep -E accepts, and at most one extra expression', () => {
  assert.ok(hookRules.length >= 20, `only ${hookRules.length} rules`);
  for (const { kind, regex, also } of hookRules) {
    assert.match(kind, /^[A-Z][A-Z0-9_]+$/, kind);
    for (const expression of [regex, also].filter(Boolean)) {
      const run = spawnSync('grep', ['-c', '-E', '--', expression, '/dev/null'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
      assert.equal(run.status, 1, `${kind}: grep -E refused ${expression}: ${run.stderr}`);
    }
  }
  for (const line of PATTERN_FILE.split('\n').filter((row) => row && !row.startsWith('#'))) {
    assert.ok(line.split('\t').length <= 3, `more than three fields: ${line.split('\t')[0]}`);
    assert.doesNotMatch(line, /\s$/, `trailing white space would become part of ${line.split('\t')[0]}`);
  }
});

test('the hook rules scan 50 KB of crafted near matches in under 2 s each', () => {
  const size = 50_000;
  for (const unit of ['AKIA', 'ABCD-1234-', 'sk-', 'eyJaaaaaaaa.', 'Bearer ', '123456789:', 'ghp_', 'a'.repeat(40) + '/', ' -ABCD']) {
    const started = performance.now();
    hookKinds(fill(unit, size));
    const ms = performance.now() - started;
    assert.ok(ms < 2000, `${Math.round(ms)} ms on ${JSON.stringify(unit)}`);
  }
});

test('the app and the hooks refuse the same bent values of the kinds they share', () => {
  const shared = new Set(hookRules.map((rule) => rule.kind));
  for (const value of [
    awsKey(AWS_BODY.slice(0, 12)),
    `${awsKey()}${AWS_BODY.slice(0, 3)}`,
    join('github', '_pat_', '11ABCDEFG0', 'a'.repeat(70)),
    join('sk', '-proj-', 'Ab1'.repeat(20)),
    join('sk', '-ant-', 'x'.repeat(24)),
    `${join('Account', 'Key=', 'Zm9vYmFy'.repeat(6))}==`,
    join('ABCDE-', '12345-', 'FGH6J-', 'K7LMN-', 'PQ8R5', ' and ', 'ZXCVB-', '2ASDF-', 'QWE9R-', 'TY5UI'),
    join('12345678', '9:', 'AA', 'k3Lm9P'.repeat(5), 'Zq1'),
    join('-----BEGIN ', 'PGP PRIVATE', ' KEY BLOCK-----'),
  ]) {
    const app = secretKinds(value).filter((kind) => shared.has(kind)).sort();
    assert.deepEqual(hookKinds(value).filter((kind) => app.includes(kind)).sort(), app, value.slice(0, 16));
  }
});

test('the app refuses a GitHub token that runs on past 255 characters, as the hooks do', () => {
  const longToken = join('gh', 'p_', 'a'.repeat(300));
  assert.deepEqual([secretKinds(longToken), hookKinds(longToken)], [['GITHUB_TOKEN'], ['GITHUB_TOKEN']]);
});

test(
  'the hooks refuse a bearer token after a no-break space, as the app does',
  { todo: 'DEFECT (low, drift, hook side): the hook\'s [[:space:]] in the C locale misses U+00A0, which the app reads as a space' },
  () => {
    const bearer = join('Bea', 'rer\u00a0', 'abc123DEF456ghi789JKL0');
    assert.deepEqual([secretKinds(bearer), hookKinds(bearer)], [['BEARER_TOKEN'], ['BEARER_TOKEN']]);
  },
);
