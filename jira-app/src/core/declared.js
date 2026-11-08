// What an AI client outside Atlassian says about the model behind a request
// (N1, decision N): the model's name as the client calls it and the route it
// takes. Lessonlock cannot check either, so both are shown as declared, not
// verified; this changes nothing about what the client receives (that is N2).

import { scanText, textInput } from './input.js';

// The routes a client may name. The route decides, not the model family: a
// Qwen model reached through OpenRouter or Hugging Face leaves the
// organisation like any vendor's API.
export const ROUTES = Object.freeze(['vendor-api', 'openrouter', 'huggingface', 'org-internal', 'host-local']);
// Anything else, or nothing: counted as external (fail closed).
export const UNDECLARED_ROUTE = 'undeclared';

// The model name is cut to this many characters, so the stored JSON fits the
// VARCHAR(255) column even when every character is escaped (see declaredJson).
export const MAX_MODEL = 80;
export const MAX_DECLARED_JSON = 255;

// Control and format characters (line breaks, bidi overrides, zero-width
// marks) that could disguise a name; removed before anything else.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

const wellFormed = (text) => (typeof text.toWellFormed === 'function' ? text.toWellFormed() : text.replace(/[\ud800-\udfff]/g, '\ufffd'));

// Inputs come as strings or, from some MCP clients, as { value } objects.
export const parseModel = (input) => {
  const value = textInput(input);
  if (typeof value !== 'string') return null;
  const clean = wellFormed(value).replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  return clean ? [...clean].slice(0, MAX_MODEL).join('') : null;
};

export const parseRoute = (input) => {
  const value = textInput(input);
  const route = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return ROUTES.includes(route) ? route : UNDECLARED_ROUTE;
};

// local: the user's own machine; internal: inside the organisation; external:
// everything else, an undeclared route included.
export const routeClass = (route) => (route === 'host-local' ? 'local' : route === 'org-internal' ? 'internal' : 'external');

// { model, route, withheld } from an action's payload. The model name is free
// text a model wrote and is shown wherever the lesson is, so it is scanned
// like a lesson (decision J): a name that looks like a secret or holds
// personal data is not kept (model null) and `withheld` says why, never what.
export const declarationOf = (payload) => {
  const route = parseRoute(payload?.route);
  const model = parseModel(payload?.model);
  if (!model) return { model: null, route, withheld: null };
  const { secrets, personal } = scanText(model);
  if (secrets.length) return { model: null, route, withheld: 'secret' };
  if (personal.length) return { model: null, route, withheld: 'personal' };
  return { model, route, withheld: null };
};

// The declaration as stored with a lesson (v016) and kept in audit details.
export const declaredJson = (declared) => {
  let model = declared?.model ?? null;
  let text = JSON.stringify({ model, route: declared?.route ?? UNDECLARED_ROUTE });
  // MAX_MODEL already keeps this under the column size; this only guards it.
  while (text.length > MAX_DECLARED_JSON && model) {
    model = [...model].slice(0, -1).join('') || null;
    text = JSON.stringify({ model, route: declared?.route ?? UNDECLARED_ROUTE });
  }
  return text;
};

export const parseDeclared = (text) => {
  try {
    const value = typeof text === 'string' && text ? JSON.parse(text) : null;
    return value && typeof value === 'object' ? { model: parseModel(value.model), route: parseRoute(value.route) } : null;
  } catch {
    return null;
  }
};

const ROUTE_WORDS = Object.freeze({
  'host-local': "on the user's machine",
  'org-internal': 'inside the organization',
  openrouter: 'through OpenRouter',
  huggingface: 'through Hugging Face',
  'vendor-api': "through the model vendor's API",
  [UNDECLARED_ROUTE]: 'route not declared',
});

export const routeWords = (route) => ROUTE_WORDS[route] ?? ROUTE_WORDS[UNDECLARED_ROUTE];

// "qwen2.5:7b, on the user's machine (declared, not verified)", "model not
// named, …" or "model not declared" when the client named neither.
export const describeDeclared = (declared) => {
  if (!declared || (!declared.model && declared.route === UNDECLARED_ROUTE)) return 'model not declared';
  return `${declared.model ?? 'model not named'}, ${routeWords(declared.route)} (declared, not verified)`;
};
