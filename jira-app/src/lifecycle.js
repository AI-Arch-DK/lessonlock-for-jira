import { Queue } from '@forge/events';
import { listMigrations, migrations, MIGRATION_NAMES } from './store/schema';

const queue = new Queue({ key: 'lessonlock-migrations' });

// Install and upgrade events only enqueue the work; the consumer has the long
// timeout that schema changes may need.
export const enqueueMigration = async (event) => {
  await queue.push({ body: { reason: event?.eventType ?? 'unknown' } });
};

// A deploy that is not a major version may not send the upgrade event, so the
// panel also checks: when this installation has applied fewer migrations than
// the code declares, it enqueues the job and reports false. Running the job
// twice is harmless: the runner applies only what is missing.
export const ensureSchema = async () => {
  const applied = new Set((await listMigrations()).map((migration) => migration.name));
  if (MIGRATION_NAMES.every((name) => applied.has(name))) return true;
  await queue.push({ body: { reason: 'schema-behind' } });
  return false;
};

const RETRY_WINDOW_MS = 60000;

// The database is provisioned asynchronously after install, so the first
// attempts may fail; retry for a minute before giving up.
export const runMigration = async () => {
  const deadline = Date.now() + RETRY_WINDOW_MS;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const applied = await migrations.run();
      console.log(JSON.stringify({ event: 'migrations-applied', applied }));
      return;
    } catch (error) {
      lastError = error;
      console.warn(JSON.stringify({ event: 'migration-retry', message: String(error?.message ?? error) }));
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  throw lastError;
};
