// The gateway's configuration: a JSON file
//   { "gatewayId": "…", "privateKeyFile": "gateway-key.pem", "route": "host-local", "model": "qwen2.5:7b-instruct" }
// gatewayId is what the Lessonlock admin page shows when an admin adds the
// gateway's public key; privateKeyFile is the file `lessonlock-gateway keygen`
// wrote (a path relative to the configuration file is taken from its folder);
// route and model are the gateway owner's. The private key is read from that
// file only, never from the command line, and is never printed: messages name
// the file, not its content.
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { publicKeyText } from './sign.js';

export const ROUTES = Object.freeze(['host-local', 'org-internal']);
export const CONFIG_ENV = 'LESSONLOCK_GATEWAY_CONFIG';
// What Lessonlock keeps of a model name (core/declared.js in the Jira app):
// a name it would change is refused here, so the audit log shows it as set.
const MAX_MODEL = 80;
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;

export class ConfigError extends Error {}

const parseModel = (value) => {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new ConfigError('"model" must be a string');
  if (HIDDEN.test(value) || value !== value.trim() || /\s{2,}/.test(value) || [...value].length > MAX_MODEL || value.toWellFormed() !== value) {
    throw new ConfigError(`"model" must be a plain name of at most ${MAX_MODEL} characters, without control characters or extra spaces`);
  }
  return value;
};

// Validates a parsed configuration, without reading anything. Returns
// { gatewayId, privateKeyFile, route, model }.
export const parseConfig = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('the configuration must be a JSON object');
  if (raw.key !== undefined) throw new ConfigError('"key" is not used any more: run "lessonlock-gateway keygen" and name the file in "privateKeyFile"');
  const gatewayId = typeof raw.gatewayId === 'string' ? raw.gatewayId.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(gatewayId)) throw new ConfigError('"gatewayId" must be the ID from the admin page (letters, digits, "-" and "_", at most 64)');
  const privateKeyFile = typeof raw.privateKeyFile === 'string' ? raw.privateKeyFile.trim() : '';
  if (!privateKeyFile) throw new ConfigError('"privateKeyFile" must name the file "lessonlock-gateway keygen" wrote');
  if (!ROUTES.includes(raw.route)) throw new ConfigError(`"route" must be one of ${ROUTES.join(', ')}`);
  return { gatewayId, privateKeyFile, route: raw.route, model: parseModel(raw.model) };
};

// Reads the private key. A file others can read is a warning, not a refusal
// (some systems cannot set the mode).
export const loadPrivateKey = (path, { platform = process.platform } = {}) => {
  let pem;
  let mode;
  try {
    pem = readFileSync(path, 'utf8');
    mode = statSync(path).mode;
  } catch (error) {
    throw new ConfigError(`cannot read the private key file ${path}: ${error.code ?? 'error'}`);
  }
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: pem, format: 'pem' });
  } catch {
    throw new ConfigError(`the private key file ${path} holds no private key in PEM form; run "lessonlock-gateway keygen"`);
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new ConfigError(`the private key in ${path} is not an Ed25519 key; run "lessonlock-gateway keygen"`);
  const warnings = [];
  if (platform !== 'win32' && (mode & 0o077) !== 0) {
    warnings.push(`the private key file ${path} can be read by others (mode ${(mode & 0o777).toString(8)}); run: chmod 600 ${path}`);
  }
  return { privateKey, warnings };
};

// Reads the configuration and its private key. Returns { config: { gatewayId,
// privateKey, route, model }, warnings }.
export const loadConfig = (path, options = {}) => {
  if (!path) throw new ConfigError(`no configuration: pass --config <file> or set ${CONFIG_ENV}`);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ConfigError(`cannot read the configuration ${path}: ${error.code ?? 'error'}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`the configuration ${path} is not valid JSON`);
  }
  const { gatewayId, privateKeyFile, route, model } = parseConfig(raw);
  const { privateKey, warnings } = loadPrivateKey(resolve(dirname(path), privateKeyFile), options);
  return { config: { gatewayId, privateKey, route, model }, warnings };
};

// Writes a new key pair: the private key (PKCS8 PEM) to `out`, readable by its
// owner only, and returns the public key for the admin page. An existing file
// is replaced only with `force`, and then in one step (a new file renamed over
// it), so the old key is never half overwritten.
export const keygen = ({ out, force = false }) => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const target = force ? `${out}.${randomBytes(6).toString('hex')}.tmp` : out;
  try {
    writeFileSync(target, pem, { mode: 0o600, flag: 'wx' });
    chmodSync(target, 0o600);
    if (force) renameSync(target, out);
  } catch (error) {
    if (force) {
      try {
        unlinkSync(target);
      } catch {
        // Nothing was written.
      }
    }
    if (error.code === 'EEXIST') throw new ConfigError(`${out} exists; pass --force to replace it (then add the new public key on the admin page)`);
    throw new ConfigError(`cannot write ${out}: ${error.code ?? 'error'}`);
  }
  return publicKeyText(publicKey);
};

const KEY_OPTION = /^--?(private[-_]?)?key\b/i;

// Command line: [--config <file> | --config=<file>] -- <upstream command> [args…].
export const parseArgs = (argv, env = process.env) => {
  let config = env[CONFIG_ENV] || null;
  let index = 0;
  for (; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      index += 1;
      break;
    }
    if (arg === '--config') {
      config = argv[index + 1] ?? null;
      index += 1;
    } else if (arg.startsWith('--config=')) {
      config = arg.slice('--config='.length);
    } else if (KEY_OPTION.test(arg)) {
      throw new ConfigError('the private key is read from its file only, never from the command line');
    } else {
      // Named without its value: what follows "=" or stands alone may be a key
      // under a name this gateway does not know, and nothing of a key is printed.
      const what = arg.startsWith('-') ? `unknown option ${arg.split('=')[0]}` : 'an unexpected argument before "--"';
      throw new ConfigError(`${what}; usage: lessonlock-gateway --config <file> -- <upstream command> [args…]`);
    }
  }
  const upstream = argv.slice(index);
  if (!upstream.length) throw new ConfigError('no upstream command after "--", for example: -- npx -y mcp-remote@0.18.1 https://mcp.atlassian.com/forge/<appId> --header MCP-Protocol-Version:2025-03-26');
  return { configPath: config, upstream };
};

// Atlassian's Forge MCP endpoint answers a request that carries `Mcp-Method`
// without `MCP-Protocol-Version` with HTTP 400, "Protocol or method header
// mismatch" (seen from 2026-12-11). mcp-remote 0.16.8 and later send
// `Mcp-Method` on every request, and no `MCP-Protocol-Version` on the first,
// unless it is given as a header. The gateway passes the upstream command as
// it is and only warns when mcp-remote is started without that header.
export const PROTOCOL_HEADER = 'MCP-Protocol-Version:2025-03-26';
const MCP_REMOTE = /(^|[/\\])mcp-remote(@[^/\\]*)?(\.cmd)?$/i;
const PROTOCOL_HEADER_ARG = /^\s*mcp-protocol-version\s*:/i;

export const upstreamWarnings = (upstream) => {
  if (!upstream.some((arg) => MCP_REMOTE.test(arg))) return [];
  if (upstream.some((arg, index) => upstream[index - 1] === '--header' && PROTOCOL_HEADER_ARG.test(arg))) return [];
  return [
    `mcp-remote is started without "--header ${PROTOCOL_HEADER}"; Atlassian's MCP endpoint refuses mcp-remote 0.16.8 and later without it (HTTP 400, "Protocol or method header mismatch")`,
  ];
};

// keygen --out <file> [--force]
export const parseKeygenArgs = (argv) => {
  let out = null;
  let force = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      out = argv[index + 1] ?? null;
      index += 1;
    } else if (arg.startsWith('--out=')) {
      out = arg.slice('--out='.length);
    } else if (arg === '--force') {
      force = true;
    } else {
      throw new ConfigError(`unknown option ${arg}; usage: lessonlock-gateway keygen --out <file> [--force]`);
    }
  }
  if (!out) throw new ConfigError('usage: lessonlock-gateway keygen --out <file> [--force]');
  return { out, force };
};
