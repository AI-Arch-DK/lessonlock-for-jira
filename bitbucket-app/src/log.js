// Structured logs, one JSON object per line. No account IDs, names or text of
// pull requests: event names, UUIDs, numbers, codes and timings only.
export const logEvent = (event, fields = {}) => {
  console.log(JSON.stringify({ event, ...fields }));
};

export const logError = (event, error, fields = {}) => {
  console.error(JSON.stringify({ event, ...fields, error: { name: error?.name, message: String(error?.message ?? '').slice(0, 300) } }));
};
