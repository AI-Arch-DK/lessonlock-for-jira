// The message rewriting of the gateway, without any I/O. MCP over stdio sends
// one JSON-RPC message per line in each direction. For the Lessonlock tools
// only:
// - the answer to tools/list loses the inputs attestation, route and model, so
//   the model neither sees nor fills them;
// - tools/call gets route and model from the configuration (whatever the model
//   sent is overwritten), the work item key as a plain string, and a fresh
//   attestation over exactly those strings (src/sign.js).
// Every other line, a line that is not JSON included, passes as it came.
import { attestation, lessonlockTool } from './sign.js';

export const HIDDEN_INPUTS = Object.freeze(['attestation', 'route', 'model']);

// A key sent as text, or as { value: text } as some clients wrap inputs:
// trimmed; anything else is left as it is and signed as ''.
const keyInput = (value) => {
  const text = typeof value === 'string' ? value : typeof value?.value === 'string' ? value.value : null;
  return text === null ? null : text.trim();
};

const withoutHidden = (tool) => {
  if (!lessonlockTool(tool?.name) || !tool.inputSchema || typeof tool.inputSchema !== 'object') return tool;
  const schema = { ...tool.inputSchema };
  if (schema.properties && typeof schema.properties === 'object') {
    schema.properties = Object.fromEntries(Object.entries(schema.properties).filter(([name]) => !HIDDEN_INPUTS.includes(name)));
  }
  if (Array.isArray(schema.required)) schema.required = schema.required.filter((name) => !HIDDEN_INPUTS.includes(name));
  return { ...tool, inputSchema: schema };
};

// options.now and options.random are for tests.
export const createProxy = (config, options = {}) => {
  // The IDs of tools/list requests the client sent, to know their answers.
  const listing = new Set();
  const idKey = (id) => JSON.stringify(id);

  const fromClientMessage = (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
    if (message.method === 'tools/list' && message.id !== undefined && message.id !== null) {
      listing.add(idKey(message.id));
      return null;
    }
    if (message.method !== 'tools/call' || !message.params || typeof message.params !== 'object') return null;
    const tool = lessonlockTool(message.params.name);
    if (!tool) return null;
    const args = message.params.arguments && typeof message.params.arguments === 'object' && !Array.isArray(message.params.arguments)
      ? { ...message.params.arguments }
      : {};
    for (const name of HIDDEN_INPUTS) delete args[name];
    const issueKey = keyInput(args.issueKey);
    // "|" separates the fields of the signed text: a key with it in would let
    // the signature read as another split of the fields, and the Jira side
    // refuses such a request as bad_format. Signing a changed key would sign
    // something else than what was sent, and this side of the pipe has no
    // way to answer the client, so the call goes on as it came, unsigned and
    // undeclared: an external client's, which Lessonlock answers with "no
    // valid work item key".
    if (issueKey !== null && issueKey.includes('|')) return { ...message, params: { ...message.params, arguments: args } };
    if (issueKey !== null) args.issueKey = issueKey;
    args.route = config.route;
    if (config.model) args.model = config.model;
    args.attestation = attestation(
      { privateKey: config.privateKey, gatewayId: config.gatewayId, tool, issueKey: issueKey ?? '', route: config.route, model: config.model },
      options,
    );
    return { ...message, params: { ...message.params, arguments: args } };
  };

  const fromUpstreamMessage = (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.method !== undefined) return null;
    if (message.id === undefined || !listing.has(idKey(message.id))) return null;
    listing.delete(idKey(message.id));
    if (!Array.isArray(message.result?.tools)) return null;
    return { ...message, result: { ...message.result, tools: message.result.tools.map(withoutHidden) } };
  };

  // One line in, one line out (without its line break). A batch (a JSON array)
  // is rewritten element by element.
  const rewrite = (line, change) => {
    const body = line.endsWith('\r') ? line.slice(0, -1) : line;
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return line;
    }
    if (Array.isArray(message)) {
      const changed = message.map((part) => change(part));
      if (changed.every((part) => part === null)) return line;
      return JSON.stringify(message.map((part, index) => changed[index] ?? part));
    }
    const changed = change(message);
    return changed === null ? line : JSON.stringify(changed);
  };

  return {
    fromClient: (line) => rewrite(line, fromClientMessage),
    fromUpstream: (line) => rewrite(line, fromUpstreamMessage),
  };
};

// Splits a stream into lines and hands each to `onLine`; the rest of a line is
// kept until its line break comes, and flushed at the end.
export const lineSplitter = (onLine) => {
  let rest = '';
  return {
    push(chunk) {
      rest += chunk;
      let at = rest.indexOf('\n');
      while (at >= 0) {
        onLine(rest.slice(0, at));
        rest = rest.slice(at + 1);
        at = rest.indexOf('\n');
      }
    },
    end() {
      if (rest) onLine(rest);
      rest = '';
    },
  };
};
