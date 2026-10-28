import path from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

// Local convenience only: settings still come from environment variables.
// A developer's .env at the repository root is loaded if it exists; CI sets
// the variables directly.
try {
  process.loadEnvFile(path.resolve(import.meta.dirname, '../.env'));
} catch {
  // no .env — fine
}

// Upgrade tests (test/upgrade/: a database at the previous version with demo data, then the new migrations) run
// on their own, `npm run test:upgrade`, in their own CI step; `npm test` runs the rest.
const upgrade = process.env.ERP_TESTS === 'upgrade';

export default defineConfig({
  // Each test file creates and drops its own database; files run one at a time.
  test: {
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    include: [upgrade ? 'test/upgrade/**/*.test.ts' : 'test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, ...(upgrade ? [] : ['test/upgrade/**'])],
  },
});
