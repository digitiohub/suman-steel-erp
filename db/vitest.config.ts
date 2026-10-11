import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Local convenience only: settings still come from environment variables.
// A developer's .env at the repository root is loaded if it exists; CI sets
// the variables directly.
try {
  process.loadEnvFile(path.resolve(import.meta.dirname, '../.env'));
} catch {
  // no .env — fine
}

export default defineConfig({
  test: { environment: 'node', testTimeout: 30_000, hookTimeout: 30_000 },
});
