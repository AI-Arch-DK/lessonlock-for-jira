import { parseJson, run } from './sql';

// App-wide settings, edited on the admin page. Every key has a default here,
// so a fresh installation works before anyone opens the admin page.
export const DEFAULT_SETTINGS = Object.freeze({
  // Single-user trial sites (and judges) need to approve their own work items.
  allowSelfApproval: false,
});

export const getSettings = async () => {
  const rows = await run('SELECT setting_key, value_json FROM settings');
  const stored = Object.fromEntries(rows.map((row) => [row.setting_key, parseJson(row.value_json, undefined)]));
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (stored[key] !== undefined) settings[key] = stored[key];
  }
  return settings;
};

export const setSetting = async (key, value, accountId) => {
  if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${key}`);
  await run(
    `INSERT INTO settings (setting_key, value_json, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_by = VALUES(updated_by), updated_at = NOW()`,
    key, JSON.stringify(value), accountId ?? null,
  );
};
