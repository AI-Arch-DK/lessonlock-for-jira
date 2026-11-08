// Every rule of the scan has two cases: its own kind of value, which it must
// find, and a value that only looks like one, which it must leave alone.
// Fake values are put together from pieces, so that neither the repository's
// secret scan nor a host's push protection takes this file for a leak; none
// is real. Domains are reserved (.invalid, example.com) or not delegated (.corp).
export const join = (...parts) => parts.join('');

export const CASES = {
  AWS_ACCESS_KEY: {
    hit: `key ${join('AKIA', 'Q7RT2MXP4KZBW3NV')} in the env`,
    miss: 'the ASIAPACIFICREGION cluster',
  },
  AWS_SECRET_KEY: {
    hit: `aws_secret_access_key = ${join('wJalrXUtnFEMI/K7MDENG/', 'bPxRfiCYEXAMPLEKEY')}`,
    miss: 'aws_secret_access_key = ${AWS_SECRET_ACCESS_KEY}',
  },
  GITHUB_TOKEN: {
    hit: `cut short in the log: ${join('gh', 'p_', 'q7RT2mXP4kZBw3Nv8Lc5Yd1Ta6')}`,
    miss: `too short to be one: ${join('gh', 'p_', 'q7RT2mXP4kZBw3N')}`,
  },
  GITLAB_TOKEN: { hit: `token ${join('glp', 'at-', 'x1y2z3'.repeat(4))}`, miss: 'the glpat- prefix of GitLab tokens' },
  SLACK_TOKEN: { hit: `bot ${join('xo', 'xb-', '1234567890-abcdefghij')}`, miss: 'xoxb- tokens belong in the vault' },
  SLACK_WEBHOOK: {
    hit: `https://${join('hooks.slack.com/services/', 'T0ABC123/B0DEF456/', 'abcdEFGHijklMNOP')}`,
    miss: 'post to https://hooks.slack.com/services/<your-webhook>',
  },
  PRIVATE_KEY: { hit: `${join('-----BEGIN ', 'EC PRIVATE', ' KEY-----')}`, miss: '-----BEGIN PUBLIC KEY-----' },
  JWT: {
    hit: `cookie ${join('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N')}`,
    miss: `only the header: ${join('ey', 'JhbGciOiJIUzI1NiJ9')}`,
  },
  ATLASSIAN_TOKEN: { hit: `bot:${join('ATA', 'TT3x', 'FfGF0'.repeat(6))}`, miss: 'ATATT tokens are rotated yearly' },
  GOOGLE_API_KEY: { hit: `maps key ${join('AI', 'za', 'SyD-'.repeat(8), 'abc')}`, miss: `${join('AI', 'za', 'SyD-short')}` },
  STRIPE_KEY: {
    hit: `charged with ${join('sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc')}`,
    miss: `the publishable key ${join('pk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc')}`,
  },
  OPENAI_KEY: {
    hit: `a local server took ${join('sk', '-', 'local7f3a9c2e81b44d0e9a6c')}`,
    miss: 'see the sk-payments-migration-runbook page',
  },
  ANTHROPIC_KEY: { hit: `env had ${join('sk', '-ant-', 'api03-abcdefghij1234567890')}`, miss: `${join('sk', '-ant-')}short` },
  HUGGING_FACE_TOKEN: { hit: `HF_TOKEN=${join('h', 'f_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123')}`, miss: `${join('h', 'f_', 'short1234')}` },
  NPM_TOKEN: { hit: `.npmrc ${join('np', 'm_', 'A1b2C3d4E5'.repeat(3), 'f6G7h8')}`, miss: 'npm_config_registry=https://registry.invalid' },
  SENDGRID_KEY: { hit: `mail key ${join('S', 'G.', 'a'.repeat(22), '.', 'b'.repeat(43))}`, miss: 'SG.ab.cd is a section number' },
  AZURE_ACCOUNT_KEY: { hit: `${join('Account', 'Key=', 'Zm9vYmFy'.repeat(6))}==`, miss: 'AccountKey=${STORAGE_KEY}' },
  BEARER_TOKEN: { hit: `Authorization: ${join('Bea', 'rer ', 'abc123DEF456ghi789JKL0')}`, miss: 'send a Bearer token in the header' },
  TELEGRAM_BOT_TOKEN: {
    hit: `bot ${join('12345678', '9:', 'AA', 'k3Lm9P'.repeat(5), 'Zq1')}`,
    miss: `too few digits ${join('1234567', ':', 'AA', 'k3Lm9P'.repeat(5), 'Zq1')}`,
  },
  URL_CREDENTIALS: {
    hit: `postgres://app:${join('hunt', 'er22')}@db.invalid:5432/orders`,
    miss: 'postgres://user:password@localhost:5432/orders',
  },
  PASSWORD_ASSIGNMENT: {
    hit: `{"password": "${join('Summer', '2024!')}"}`,
    miss: '{"password": "changeme"}',
  },
  LICENSE_KEY: { hit: `key ${join('ABCDE-', '12345-', 'FGH6J-', 'K7LMN-', 'PQ8R')}`, miss: 'ABCD-EFGH-IJKL-MNOP' },
  CARD_NUMBER: { hit: 'card 4111 1111 1111 1111', miss: 'card 4111 1111 1111 1112' },
  EMAIL: { hit: 'mail oncall@payments-team.corp', miss: 'mail oncall@payments.example.com' },
  PHONE: { hit: 'call +1 555 123 4567', miss: 'version 1.25.3 of the driver' },
  ACCOUNT_ID: { hit: 'assigned to 5be24ba3f91c106033269289', miss: 'commit 5be24ba3f91c10603326928' },
  US_SSN: { hit: 'the export held 078-05-1120', miss: 'ticket 078-05-112' },
  IBAN: { hit: 'refunds to DE89 3704 0044 0532 0130 00', miss: 'refunds to DE89 3704 0044 0532 0130 01' },
};
