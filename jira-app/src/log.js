// Structured logs, one JSON object per line. Account IDs, names, emails and
// work item content never go into a log (docs/personal-data.md): log event
// names, work item keys, codes, counts and timings only.

export const describeError = (error) => ({
  name: error?.name,
  code: error?.code,
  message: String(error?.message ?? '').slice(0, 300),
  context: error?.context,
  debug: error?.debug,
});

export const logEvent = (event, fields = {}) => {
  console.log(JSON.stringify({ event, ...fields }));
};

export const logError = (event, error, fields = {}) => {
  console.error(JSON.stringify({ event, ...fields, error: describeError(error) }));
};
