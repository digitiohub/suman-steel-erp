// Command line: `npm run migrate` from the repository root.

import pg from 'pg';
import { migrate } from './migrate.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();
try {
  const result = await migrate(client);
  for (const file of result.applied) console.log(`applied  ${file}`);
  for (const file of result.skipped) console.log(`skipped  ${file} (already applied)`);
  if (result.applied.length === 0) console.log('Database is up to date.');
} finally {
  await client.end();
}
