import { startServer } from './start.js';

try {
  await startServer();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
