// Structured logs, one JSON object per line. Account IDs, names, emails and
// work item content never go into a log (docs/personal-data.md): log event
// names, work item keys, codes, counts and timings only.

// What a log keeps of an error: a white list. The details a database or an
// API attaches (error.context, error.debug) are left out, because they can
// carry the values of a row — the message of a duplicate key names the
// conflicting key, which may be an account ID. Of the database details only
// the codes are kept: enough to tell a duplicate from a timeout.
const DEBUG_CODES = ['code', 'errno', 'sqlState'];

const debugCodes = (error) => {
  const debug = error?.context?.debug ?? error?.debug;
  if (!debug || typeof debug !== 'object') return undefined;
  const codes = Object.fromEntries(DEBUG_CODES.filter((key) => ['string', 'number'].includes(typeof debug[key])).map((key) => [key, debug[key]]));
  return Object.keys(codes).length ? codes : undefined;
};

// The message itself can quote a row too: a database's duplicate key error
// reads "Duplicate entry '<the key>' for key '<index>'". Everything in quotes
// becomes <value>, and any long token without spaces (an account ID, a UUID,
// a hash: 20 characters or more) becomes <id>, before the cut to 300.
export const maskMessage = (text) =>
  String(text ?? '')
    .replace(/'[^']*'/g, "'<value>'")
    .replace(/"[^"]*"/g, '"<value>"')
    .replace(/[^\s'"<>]{20,}/g, '<id>')
    .slice(0, 300);

export const describeError = (error) => ({
  name: error?.name,
  code: error?.code,
  message: maskMessage(error?.message),
  debug: debugCodes(error),
});

export const logEvent = (event, fields = {}) => {
  console.log(JSON.stringify({ event, ...fields }));
};

export const logError = (event, error, fields = {}) => {
  console.error(JSON.stringify({ event, ...fields, error: describeError(error) }));
};
