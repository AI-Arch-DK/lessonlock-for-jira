// Validation of what people type into the panel. Pure, so it is unit-tested;
// the resolvers reject anything that does not pass, whatever the UI sent.
import { normalizeComponent, normalizeComponents } from './components.js';
import { labelCheckTitle, MAX_RULE_LABEL } from './extract.js';
import { parseLinkRule } from './linkrule.js';
import { MAX_QUOTE, MIN_QUOTE } from './provenance.js';

export const LIMITS = Object.freeze({
  title: 255,
  statement: 2000,
  evidence: 2000,
  label: 255,
  components: 10,
  checks: 10,
  quote: MAX_QUOTE,
});

export class InputError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Zero-width characters are not white space to trim(), so a title of three of
// them would pass for text. They do not count towards "is there anything" or
// the minimum; they stay in the text that is kept, because a quote or an
// identifier is matched as written.
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/g;
// Trimmed again after they are gone: zero-width characters around spaces
// ("\u200b" + ten spaces + "\u200b") would otherwise count the spaces.
export const visibleLength = (value) => value.replace(ZERO_WIDTH, '').trim().length;
const blank = (value) => value.replace(ZERO_WIDTH, '').trim() === '';

// Control characters other than tab, line breaks and carriage returns, and the
// characters that reorder text (embeddings, overrides, isolates): in a title
// they would be shown as typed, with the text around them flipped or hidden.
const HOSTILE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/;
export const hostileCharacters = (value) => HOSTILE.test(value);

// `plain: false` for text that is compared with a page as written (a quote).
const text = (value, field, max, { required = true, min = 1, plain = true } = {}) => {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (blank(clean) && required) throw new InputError('INVALID_INPUT', `${field} is required.`);
  if (blank(clean)) return '';
  if (visibleLength(clean) < min) throw new InputError('INVALID_INPUT', `${field} needs at least ${min} characters.`);
  if (clean.length > max) throw new InputError('INVALID_INPUT', `${field} is longer than ${max} characters.`);
  if (plain && HOSTILE.test(clean)) {
    throw new InputError('INVALID_INPUT', `${field} contains control or text-direction characters, which cannot be shown.`);
  }
  return clean;
};

// Jira labels cannot contain spaces.
const LABEL = /^\S{1,255}$/;
// 'Label "' + label + '" is present' must fit the 255 of a check's title:
// core/extract.js, shared with the checks rules suggest.
const labelTitle = labelCheckTitle;

// Components arrive as a comma-separated string or a list of strings. Anything
// else is refused rather than read as its string form, and a name the
// normaliser would drop (over 255 characters) is refused too: the lesson would
// otherwise apply to fewer components than the person typed.
export const parseComponents = (value) => {
  if (value !== undefined && value !== null && typeof value !== 'string' && !Array.isArray(value)) {
    throw new InputError('INVALID_INPUT', 'Components are a list of names or a comma-separated text.');
  }
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  if (list.some((name) => typeof name !== 'string')) throw new InputError('INVALID_INPUT', 'Every component is a name.');
  const dropped = list.find((name) => name.trim() && normalizeComponent(name) === null);
  if (dropped !== undefined) throw new InputError('INVALID_INPUT', 'A component name has at most 255 characters.');
  const components = normalizeComponents(list);
  if (components.length > LIMITS.components) {
    throw new InputError('INVALID_INPUT', `A lesson can name at most ${LIMITS.components} components.`);
  }
  return components;
};

// A check as the panel sends it: { kind: 'ATTESTATION', title } or
// { kind: 'FIELD_RULE', label } or { kind: 'FIELD_RULE', fieldId, title } or
// { kind: 'FIELD_RULE', link: { linkTypeId, direction, targetTypeId } } (IDs
// only: the resolver names it from Jira, core/linkrule.js).
export const parseCheck = (check) => {
  if (check?.kind === 'ATTESTATION') {
    return { kind: 'ATTESTATION', title: text(check.title, 'The check', LIMITS.title), rule: null };
  }
  if (check?.kind === 'FIELD_RULE' && check.label !== undefined) {
    const label = text(check.label, 'The label', LIMITS.label);
    if (!LABEL.test(label)) throw new InputError('INVALID_INPUT', 'A Jira label cannot contain spaces.');
    // The check is titled after the label and its title is stored in 255.
    if (label.length > MAX_RULE_LABEL) {
      throw new InputError('INVALID_INPUT', `A label for a check is at most ${MAX_RULE_LABEL} characters: the check is titled after it.`);
    }
    return { kind: 'FIELD_RULE', title: labelTitle(label), rule: { type: 'label', label } };
  }
  if (check?.kind === 'FIELD_RULE' && typeof check.fieldId === 'string') {
    const fieldId = text(check.fieldId, 'The field', 64, { plain: false });
    if (!/^[A-Za-z0-9_]+$/.test(fieldId)) throw new InputError('INVALID_INPUT', 'The field ID is not valid.');
    const title = text(check.title ?? `Field ${fieldId} is filled in`, 'The check', LIMITS.title);
    return { kind: 'FIELD_RULE', title, rule: { type: 'field', fieldId } };
  }
  if (check?.kind === 'FIELD_RULE' && check.link !== undefined) {
    const rule = parseLinkRule(check.link);
    if (!rule) throw new InputError('INVALID_INPUT', 'The link is not valid.');
    return { kind: 'FIELD_RULE', title: 'Link rule', rule };
  }
  throw new InputError('INVALID_INPUT', 'Unknown kind of check.');
};

// A lesson edit: title, statement, components, checks.
export const parseLessonEdit = (payload) => {
  const checks = (Array.isArray(payload?.checks) ? payload.checks : []).map(parseCheck);
  if (checks.length > LIMITS.checks) {
    throw new InputError('INVALID_INPUT', `A lesson can have at most ${LIMITS.checks} checks.`);
  }
  return {
    title: text(payload?.title, 'The title', LIMITS.title),
    statement: text(payload?.statement, 'The lesson', LIMITS.statement),
    components: parseComponents(payload?.components),
    checks,
  };
};

// The revision of a proposal an edit was made on (v030), as the panel showed
// it: a non-negative whole number. Missing or anything else is refused, never
// read as "no check": an edit that cannot say what it changes is not saved.
export const parseRevision = (value) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InputError('INVALID_INPUT', 'This edit does not say which version of the proposal it changes. Reload the panel and edit the proposal again.');
  }
  return value;
};

// A text input of an AI action. Some MCP clients wrap a string argument in an
// object — a local model through ollmcp sent { "issueKey": { "value": "PAY-5" } }
// (seen 2026-11-07) — so a { value } object counts as its string. Anything
// else is no text.
export const textInput = (value) => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.value === 'string') return value.value;
  return undefined;
};

export const parseEvidence = (value) => text(value, 'Evidence', LIMITS.evidence, { min: 3 });

export const parseStatement = (value) => text(value, 'The lesson', LIMITS.statement);

// A quote from a work item's description that shows it confirms a lesson.
// Whether it really is in the description is checked against the description
// itself (core/provenance.js).
export const parseQuote = (value) => text(value, 'The quote', LIMITS.quote, { min: MIN_QUOTE, plain: false });

// --- Secrets and personal data in lesson text (decision J) ------------------
// A lesson is shown on every work item that shares its component, quoted in
// approvals and answers to AI clients, and kept for good. Before anything is
// stored, its text is scanned: a secret blocks the save (it would be copied
// everywhere and could never be taken back), personal data is only flagged
// for the person who confirms the lesson. The patterns are Lessonlock's own
// and aim at what turns up in postmortems: keys and tokens of common
// services, private keys, credentials in URLs and assignments, card numbers,
// e-mail addresses, phone numbers. They report what was found, never the value.

// Card numbers pass the Luhn check, so order and invoice numbers do not count.
const luhn = (digits) => {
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

// IBANs pass the ISO 13616 check (mod 97 = 1).
const ibanValid = (text) => {
  const compact = text.replace(/\s+/g, '').toUpperCase();
  const moved = compact.slice(4) + compact.slice(0, 4);
  const numeric = moved.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of numeric) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1;
};

// A value assigned to a word like "password" counts when it looks like a real
// value (letters and digits, or long), so "password: required" does not, nor
// does a placeholder such as $DB_PASSWORD, <token>, {secret} or ********.
const PLACEHOLDER = /^[$<{%*]/;
// Words people write where a password goes in an example: "user:password@",
// "secret: changeme". Compared whole, without letter case.
const PLACEHOLDER_WORDS = /^(?:password|passwd|pass|pwd|secret|changeme|change[-_]me|example|placeholder|redacted|your[-_]?password|my[-_]?password|x{3,}|\*{3,}|\.{3})$/i;
const isPlaceholder = (value) => PLACEHOLDER.test(value) || PLACEHOLDER_WORDS.test(value);
// Words joined by hyphens are prose however long: a lesson may well say
// "password: rotated-every-quarter" as the rule it is.
const PROSE = /^[a-z]+(?:-[a-z]+)+$/i;
const looksLikeValue = (value) =>
  !isPlaceholder(value) && ((/\d/.test(value) && /[A-Za-z]/.test(value)) || (value.length >= 16 && !PROSE.test(value)));

// The user:password behind "Basic …", base64-encoded. Only a value that
// decodes to printable text with a colon counts, so prose such as "basic
// responsibilities" does not, and a placeholder password is an example.
const basicCredentials = (encoded) => {
  let decoded;
  try {
    decoded = atob(encoded);
  } catch {
    return false;
  }
  const parts = /^[\x21-\x39\x3b-\x7e]{1,128}:([\x20-\x7e]{1,128})$/.exec(decoded);
  return Boolean(parts) && !isPlaceholder(parts[1]);
};

// Domains reserved for documentation and testing (RFC 2606, RFC 6761): an
// address there names nobody. "example" counts as the label right before the
// top-level domain (example.com, mail.example.org), not anywhere: a host
// named example under somebody's domain is theirs.
const RESERVED_DOMAIN = /(?:^|\.)(?:example\.[a-z]{2,}|[^.]+\.(?:invalid|test|localhost|example))$|^(?:invalid|test|localhost|example)$/i;

// Issuer prefixes of the card networks, so a 13-digit timestamp in
// milliseconds (it starts with 1) is not taken for a card even when it passes
// the Luhn check: Visa 4; Mastercard 51–55 and 22–27; American Express 34 and
// 37; Diners 30, 36, 38, 39; JCB 35; Maestro 50 and 56–69, a range that takes
// in Discover (6011, 644–649, 65) and UnionPay (62).
const CARD_PREFIX = /^(?:4|5[1-5]|2[2-7]|3[47]|3[05689]|50|5[6-9]|6)/;

// Whether a run of digit groups ("4111 1111 1111 1111 123") starts with a card
// number that ends at one of its group boundaries. A run without separators is
// tried whole only, so a long identifier does not get several chances to pass.
const cardInRun = (run) => {
  const digits = run.replace(/\D/g, '');
  if (!CARD_PREFIX.test(digits)) return false;
  let length = 0;
  for (const group of run.split(/[ -]/)) {
    length += group.length;
    if (length >= 13 && length <= 19 && luhn(digits.slice(0, length))) return true;
  }
  return false;
};

// kind: a stable code for the audit log; label: words for the person.
// `valid` re-checks a match that the regular expression alone over-reports.
export const SECRET_PATTERNS = Object.freeze([
  {
    kind: 'AWS_ACCESS_KEY',
    label: 'an AWS access key ID',
    // A key has 16 characters after the prefix; a pasted one may be cut short
    // or run on, also straight into the next word ("…was rotated"), so 12 or
    // more count, up to the first character that is not a capital or a digit.
    // With a digit among them, so a word in capitals such as ASIAPACIFICREGION
    // does not; without one, only exactly 16 of the key alphabet (A–Z, 2–7)
    // count, since about one real key in 28 has no digit.
    pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)([0-9A-Z]{12,})(?![0-9A-Z])/g,
    valid: (match) => /\d/.test(match[1]) || /^[A-Z2-7]{16}$/.test(match[1]),
  },
  // The variable names below may carry a prefix such as MY_ or DB_: "_" is a
  // word character, so they start after anything but a letter or a digit.
  { kind: 'AWS_SECRET_KEY', label: 'an AWS secret access key', pattern: /(?<![A-Za-z0-9])aws_?secret_?access_?key\b\W{0,5}[A-Za-z0-9/+]{40}\b/i },
  // A pasted token may be cut short: 20 characters after the prefix count.
  // No upper bound, as in the hooks: a token that runs on is still a token.
  { kind: 'GITHUB_TOKEN', label: 'a GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { kind: 'GITLAB_TOKEN', label: 'a GitLab token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  // Bot, user and other tokens, xoxe- refresh tokens and xapp- app-level tokens.
  { kind: 'SLACK_TOKEN', label: 'a Slack token', pattern: /\b(?:xox[abposre]|xapp)-[A-Za-z0-9-]{10,}/ },
  { kind: 'SLACK_WEBHOOK', label: 'a Slack webhook URL', pattern: /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/ },
  {
    kind: 'PRIVATE_KEY',
    label: 'a private key',
    pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,
    // Redaction takes the whole block, up to its END line or, without one, to
    // the end of the text: the header alone is not the secret.
    redact: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$(?![\s\S]))/g,
  },
  { kind: 'JWT', label: 'a JSON Web Token', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { kind: 'ATLASSIAN_TOKEN', label: 'an Atlassian API token', pattern: /\bATATT[A-Za-z0-9_=-]{20,}/ },
  { kind: 'GOOGLE_API_KEY', label: 'a Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: 'STRIPE_KEY', label: 'a Stripe secret key', pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/ },
  {
    kind: 'OPENAI_KEY',
    label: 'an OpenAI-compatible API key',
    // "sk-" keys of OpenAI and of the many servers that copy its API; with
    // letters and digits and a run of 16 of them without a hyphen, as random
    // key material has, so a name such as sk-payments-migration-runbook does
    // not count, nor does one with a version number or a ticket number among
    // its words. Anthropic's "sk-ant-" keys have their own rule.
    pattern: /\bsk-(?!ant-)([A-Za-z0-9_-]{20,200})/g,
    valid: (match) => /\d/.test(match[1]) && /[A-Za-z]/.test(match[1]) && /[A-Za-z0-9]{16}/.test(match[1]),
  },
  { kind: 'ANTHROPIC_KEY', label: 'an Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: 'HUGGING_FACE_TOKEN', label: 'a Hugging Face token', pattern: /\bhf_[A-Za-z0-9]{30,}\b/ },
  { kind: 'NPM_TOKEN', label: 'an npm token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { kind: 'SENDGRID_KEY', label: 'a SendGrid API key', pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/ },
  { kind: 'AZURE_ACCOUNT_KEY', label: 'an Azure storage account key', pattern: /\bAccountKey=[A-Za-z0-9+/]{40,}={0,2}/ },
  {
    kind: 'BEARER_TOKEN',
    label: 'a bearer token',
    // The credentials of an Authorization header, in any letter case (HTTP
    // does not care, and logs print it either way): a bearer token that is not
    // hyphen-joined words, or the base64 user:password of Basic.
    pattern: /\b(?:Bearer\s+([A-Za-z0-9._~+/-]{20,})=*|Basic\s+([A-Za-z0-9+/]{8,}={0,2}))/gi,
    valid: (match) => (match[1] !== undefined ? !PROSE.test(match[1]) : basicCredentials(match[2])),
  },
  {
    kind: 'TELEGRAM_BOT_TOKEN',
    label: 'a Telegram bot token',
    // The bot's numeric ID, a colon and 35 characters.
    pattern: /\b\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/,
  },
  {
    kind: 'URL_CREDENTIALS',
    label: 'a password in a URL',
    // scheme://user:password@host. Every part has a bound, so a long run of
    // URL-like text costs linear time; a placeholder password such as
    // user:password@localhost is an example, not a secret.
    pattern: /\b[a-z][a-z0-9+.-]{0,14}:\/\/[^\s:/@]{1,64}:(?![$<{%*])([^\s/@]{3,128})@[^\s/]{1,253}/gi,
    valid: (match) => !isPlaceholder(match[1]),
  },
  {
    kind: 'PASSWORD_ASSIGNMENT',
    label: 'a password or key assigned in text',
    // password=…, secret: …, the JSON or YAML form "API_KEY": "…", and the
    // command-line option "--password …". A name may end in _KEY or _TOKEN
    // (SECRET_KEY, GITHUB_TOKEN), and a password may be glued to a word in
    // front of it (PGPASSWORD); the short names (pass, pwd, token) start a
    // word, so "bypass" and "compass" do not count. Every part has a bound.
    pattern:
      /(?:(?<![A-Za-z0-9])(?:[A-Za-z]{0,16}pass(?:word|wd|phrase)|pass|pwd|secret|token|private[_-]?key|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)(?:[_-]?(?:key|token))?["']?\s{0,16}[:=]|--(?:pass(?:word|wd)?|token|secret|api[_-]?key)\s)\s{0,16}["']?([^\s"']{8,})/gi,
    valid: (match) => looksLikeValue(match[1]),
  },
  {
    kind: 'LICENSE_KEY',
    label: 'a license or product key',
    // Four to six groups of four to six capital letters and digits joined by
    // hyphens ("ABCDE-12345-…"), the whole token, so a date, an uppercase UUID
    // or a run of words does not count. At least two of the groups mix letters
    // and digits, as generated key groups do, so an order or release name (a
    // word, then a date and a number) does not count either.
    pattern: /(?<![A-Za-z0-9-])[A-Z0-9]{4,6}(?:-[A-Z0-9]{4,6}){3,5}(?![A-Za-z0-9-])/g,
    valid: (match) => match[0].split('-').filter((group) => /\d/.test(group) && /[A-Z]/.test(group)).length >= 2,
  },
  {
    kind: 'CARD_NUMBER',
    label: 'a payment card number',
    // A run of digit groups; the card may be followed by more digits (a CVV,
    // an expiry date), so every group boundary of the run is tried as its end.
    pattern: /\b(?:\d[ -]?){12,30}\d(?!\d)/g,
    valid: (match) => cardInRun(match[0]),
  },
]);

export const PERSONAL_PATTERNS = Object.freeze([
  {
    kind: 'EMAIL',
    label: 'an e-mail address',
    // It starts where the run of address characters starts (the look-behind),
    // and every part has the length the standard allows, so a long run of
    // dots and letters costs linear time. Reserved test domains name nobody.
    pattern: /(?<![\w.%+-])[\w.%+-]{1,64}@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24})\b/g,
    valid: (match) => !RESERVED_DOMAIN.test(match[1]),
  },
  {
    kind: 'PHONE',
    label: 'a phone number',
    pattern: /(?:\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]?\d{2,4}){2,4}|\(\d{3}\)\s?\d{3}[\s.-]\d{4})(?!\d)/,
  },
  { kind: 'ACCOUNT_ID', label: 'an Atlassian account ID', pattern: /\b(?:\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})\b/ },
  { kind: 'US_SSN', label: 'a US social security number', pattern: /\b\d{3}-\d{2}-\d{4}\b/ },
  {
    kind: 'IBAN',
    label: 'a bank account number (IBAN)',
    pattern: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?\b/g,
    valid: (match) => ibanValid(match[0]),
  },
]);

const matches = (pattern, text) => {
  if (!pattern.valid) return pattern.pattern.test(text);
  const global = pattern.pattern.global ? pattern.pattern : new RegExp(pattern.pattern.source, `${pattern.pattern.flags}g`);
  for (const match of text.matchAll(global)) {
    if (pattern.valid(match)) return true;
  }
  return false;
};

// Characters that show nothing (Unicode format characters: zero-width space,
// soft hyphen, word joiner, byte order mark) are dropped, and no-break spaces
// read as spaces, before the scan: text pasted from a rich editor carries
// them, and one inside a key must not hide it. Only the scan reads this form;
// a lesson is stored as it was typed.
const INVISIBLE = /\p{Cf}/gu;
const NO_BREAK_SPACE = /[\u00a0\u2007\u202f]/g;
const forScan = (text) => text.replace(INVISIBLE, '').replace(NO_BREAK_SPACE, ' ');

const found = (patterns, text) =>
  patterns.filter((pattern) => matches(pattern, text)).map(({ kind, label }) => ({ kind, label }));

// Scans one text. Returns { secrets: [{ kind, label }], personal: [...] },
// each kind at most once; a card number is a secret, not personal data:
// storing one would break the card rules wherever the lesson is shown.
export const scanText = (value) => {
  const text = forScan(typeof value === 'string' ? value : '');
  if (!text) return { secrets: [], personal: [] };
  return { secrets: found(SECRET_PATTERNS, text), personal: found(PERSONAL_PATTERNS, text) };
};

// Scans the fields of something about to be stored: { name: text }. Returns
// the kinds found (each once) and the names of the fields they were found in.
export const scanFields = (fields) => {
  const secrets = new Map();
  const personal = new Map();
  const where = { secrets: [], personal: [] };
  for (const [name, value] of Object.entries(fields ?? {})) {
    const values = Array.isArray(value) ? value : [value];
    for (const text of values) {
      const result = scanText(text);
      for (const hit of result.secrets) secrets.set(hit.kind, hit);
      for (const hit of result.personal) personal.set(hit.kind, hit);
      if (result.secrets.length && !where.secrets.includes(name)) where.secrets.push(name);
      if (result.personal.length && !where.personal.includes(name)) where.personal.push(name);
    }
  }
  return { secrets: [...secrets.values()], personal: [...personal.values()], fields: where };
};

// "an AWS access key ID and a GitHub token"
export const describeFindings = (hits) => {
  const labels = (hits ?? []).map((hit) => hit.label);
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
};

// Labels by kind, for the audit log, which stores only the kinds.
export const FINDING_LABELS = Object.freeze(
  Object.fromEntries([...SECRET_PATTERNS, ...PERSONAL_PATTERNS].map(({ kind, label }) => [kind, label])),
);

// The fields of a proposal that end up stored and shown.
const proposalFields = (proposal) => ({
  title: proposal?.title,
  statement: proposal?.statement,
  excerpt: proposal?.excerpt,
  checks: (proposal?.checks ?? []).map((check) => check?.title),
});

// Where the secrets that run over several lines sit in a text: those whose
// pattern has a redaction of its own, a private key above all. Its body
// follows the header on lines that match nothing alone, so a text split into
// lines before it is scanned (one lesson per line, one per paragraph) would
// keep the body. Without its END line the key runs to the end of the text,
// as redactSecrets takes it: where the body stops cannot be told, so
// everything after the header counts. Returns [{ start, end, kind, label }].
export const multilineSecretSpans = (value) => {
  const text = typeof value === 'string' ? value : '';
  const spans = [];
  for (const pattern of SECRET_PATTERNS) {
    if (!pattern.redact) continue;
    for (const match of text.matchAll(pattern.redact)) {
      if (pattern.valid && !pattern.valid(match)) continue;
      spans.push({ start: match.index, end: match.index + match[0].length, kind: pattern.kind, label: pattern.label });
    }
  }
  return spans;
};

// Splits extracted or drafted proposals into the ones that may be stored and
// the ones that may not. A proposal with a secret is dropped whole; so is
// every proposal that holds a part of a secret running over several of them,
// in their order (a private key pasted as one paragraph or line per row of
// its body). The rationale, shared by all proposals of one incident, is
// scanned once and dropped (stored as none) when it holds a secret. Kept
// proposals carry the personal data found in them, for the flag.
export const screenProposals = ({ proposals, rationale = null }) => {
  const secrets = new Map();
  const kept = [];
  let blocked = 0;
  const why = scanText(rationale ?? '');
  for (const hit of why.secrets) secrets.set(hit.kind, hit);
  const list = Array.isArray(proposals) ? proposals : [];
  const texts = list.map((proposal) => (typeof proposal?.statement === 'string' ? proposal.statement : ''));
  const ranges = [];
  let at = 0;
  for (const text of texts) {
    ranges.push([at, at + text.length]);
    at += text.length + 1;
  }
  const spans = multilineSecretSpans(texts.join('\n'));
  const spanned = (index) => spans.filter((span) => span.start < ranges[index][1] && span.end > ranges[index][0]);
  for (const [index, proposal] of list.entries()) {
    const scan = scanFields(proposalFields(proposal));
    for (const { kind, label } of spanned(index)) {
      if (!scan.secrets.some((hit) => hit.kind === kind)) scan.secrets.push({ kind, label });
    }
    if (scan.secrets.length) {
      blocked += 1;
      for (const hit of scan.secrets) secrets.set(hit.kind, hit);
      continue;
    }
    const personal = new Map([...scan.personal, ...(why.secrets.length ? [] : why.personal)].map((hit) => [hit.kind, hit]));
    kept.push({ proposal, personal: [...personal.values()] });
  }
  return {
    kept,
    blocked,
    rationale: why.secrets.length ? null : rationale,
    rationaleBlocked: why.secrets.length > 0,
    secrets: [...secrets.values()],
  };
};

// Text that goes to an AI client with every secret replaced (P5): the Rovo
// agent drafts lessons from an incident's description and comments, and a key
// pasted into a comment has no business in its prompt. Returns the text and
// how many secrets were taken out.
export const REDACTED = '[secret removed]';

// The text is redacted in the form the scan reads (forScan): a key with a
// zero-width space inside would otherwise reach the AI client, and the quote
// a draft stores is cut from this text. Text without such characters comes
// back unchanged apart from the secrets.
export const redactSecrets = (value) => {
  let text = forScan(typeof value === 'string' ? value : '');
  let removed = 0;
  for (const pattern of SECRET_PATTERNS) {
    const source = pattern.redact ?? pattern.pattern;
    const global = new RegExp(source.source, source.flags.includes('g') ? source.flags : `${source.flags}g`);
    text = text.replace(global, (...args) => {
      // The arguments are the match, its groups, then the offset (the first
      // number) and the whole text.
      const match = args.slice(0, args.findIndex((arg) => typeof arg === 'number'));
      if (pattern.valid && !pattern.valid(match)) return args[0];
      removed += 1;
      return REDACTED;
    });
  }
  return { text, removed };
};
