import { Queue } from '@forge/events';
import { migrations } from './store/schema';

const queue = new Queue({ key: 'lessonlock-migrations' });

// Install and upgrade events only enqueue the work; the consumer has the long
// timeout that schema changes may need.
export const enqueueMigration = async (event) => {
  await queue.push({ body: { reason: event?.eventType ?? 'unknown' } });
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
