// The gateway's configuration: a JSON file
//   { "gatewayId": "…", "key": "…", "route": "host-local", "model": "qwen2.5:7b-instruct" }
// gatewayId and key are what the Lessonlock admin page shows once when an
// admin adds the gateway; route and model are the gateway owner's. The key is
// read from this file only, never from the command line, and is never
// printed: messages name the field, not its value.
import { readFileSync, statSync } from 'node:fs';

export const ROUTES = Object.freeze(['host-local', 'org-internal']);
export const CONFIG_ENV = 'LESSONLOCK_GATEWAY_CONFIG';
// What Lessonlock keeps of a model name (core/declared.js in the Jira app):
// a name it would change is refused here, so the audit log shows it as set.
const MAX_MODEL = 80;
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;

export class ConfigError extends Error {}

const parseKey = (value) => {
  const text = typeof value === 'string' ? value.trim().replace(/=+$/, '') : '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) throw new ConfigError('"key" must be the 32-byte key from the admin page, in base64url (43 characters)');
  const key = Buffer.from(text, 'base64url');
  if (key.length !== 32) throw new ConfigError('"key" must decode to 32 bytes');
  return key;
};

const parseModel = (value) => {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new ConfigError('"model" must be a string');
  if (HIDDEN.test(value) || value !== value.trim() || /\s{2,}/.test(value) || [...value].length > MAX_MODEL || value.toWellFormed() !== value) {
    throw new ConfigError(`"model" must be a plain name of at most ${MAX_MODEL} characters, without control characters or extra spaces`);
  }
  return value;
};

// Validates a parsed configuration. Returns { gatewayId, key (Buffer), route, model }.
export const parseConfig = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('the configuration must be a JSON object');
  const gatewayId = typeof raw.gatewayId === 'string' ? raw.gatewayId.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(gatewayId)) throw new ConfigError('"gatewayId" must be the ID from the admin page (letters, digits, "-" and "_", at most 64)');
  const key = parseKey(raw.key);
  if (!ROUTES.includes(raw.route)) throw new ConfigError(`"route" must be one of ${ROUTES.join(', ')}`);
  return { gatewayId, key, route: raw.route, model: parseModel(raw.model) };
};

// Reads the file. Returns { config, warnings }; a file others can read is a
// warning, not a refusal (some systems cannot set the mode).
export const loadConfig = (path, { platform = process.platform } = {}) => {
  if (!path) throw new ConfigError(`no configuration: pass --config <file> or set ${CONFIG_ENV}`);
  let text;
  let mode;
  try {
    text = readFileSync(path, 'utf8');
    mode = statSync(path).mode;
  } catch (error) {
    throw new ConfigError(`cannot read the configuration ${path}: ${error.code ?? 'error'}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`the configuration ${path} is not valid JSON`);
  }
  const warnings = [];
  if (platform !== 'win32' && (mode & 0o077) !== 0) {
    warnings.push(`the configuration ${path} holds the gateway's key and can be read by others (mode ${(mode & 0o777).toString(8)}); run: chmod 600 ${path}`);
  }
  return { config: parseConfig(raw), warnings };
};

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
    } else if (/^--?key\b/.test(arg)) {
      throw new ConfigError('the key is read from the configuration file only, never from the command line');
    } else {
      throw new ConfigError(`unknown option ${arg}; usage: lessonlock-gateway --config <file> -- <upstream command> [args…]`);
    }
  }
  const upstream = argv.slice(index);
  if (!upstream.length) throw new ConfigError('no upstream command after "--", for example: -- npx -y mcp-remote https://mcp.atlassian.com/forge/<appId>');
  return { configPath: config, upstream };
};
