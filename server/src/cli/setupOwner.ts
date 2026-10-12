// npm run setup:owner -- --name "Naitull Shah" --email "owner@example.com"
//
// Creates the first Owner without a password and prints a single-use link,
// valid 30 minutes, on which the Owner sets his own password and 2-step
// verification. Nobody else ever chooses a password for anyone.

import { parseArgs } from 'node:util';
import { buildApp } from '../app.js';
import { issueSetupLink } from '../auth/flows.js';
import { createUser, findUserByLogin, setRoles } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { createPool, withTransaction } from '../db.js';

const { values } = parseArgs({ options: { name: { type: 'string' }, email: { type: 'string' } } });
if (!values.name?.trim() || !values.email?.trim()) {
  console.error('Usage: npm run setup:owner -- --name "Full Name" --email "owner@example.com"');
  process.exit(2);
}

const config = loadConfig();
const app = await buildApp(createPool(config.databaseUrl), { auth: config.auth });
const now = app.clock.now();

try {
  const { rows } = await app.db.query<{ full_name: string; email: string; has_password: boolean }>(
    `SELECT u.full_name, u.email, u.password_hash IS NOT NULL AS has_password
     FROM erp.app_user u JOIN erp.user_role ur ON ur.user_id = u.id JOIN erp.role r ON r.id = ur.role_id
     WHERE r.is_owner AND u.is_active`,
  );
  const ready = rows.find((r) => r.has_password);
  if (ready) {
    console.error(`An active Owner already exists (${ready.full_name}, ${ready.email}). Nothing was changed.`);
    process.exit(1);
  }

  // An Owner whose link expired before use gets a fresh link; anyone else is refused.
  const pending = rows[0];
  if (pending && pending.email.toLowerCase() !== values.email.trim().toLowerCase()) {
    console.error(`An Owner is already waiting to set up (${pending.full_name}, ${pending.email}). Use that email to issue a new link.`);
    process.exit(1);
  }

  let userId: number;
  if (pending) {
    userId = (await findUserByLogin(app.db, pending.email))!.id;
  } else {
    userId = await withTransaction(app.db, async (db) => {
      const id = await createUser(db, { fullName: values.name!, email: values.email!, createdBy: null, at: now });
      await setRoles(db, id, ['owner'], null, now);
      return id;
    });
  }

  const link = await issueSetupLink(app, userId, 'owner_setup', null, { ip: null, userAgent: 'setup:owner command' });
  console.log(`Owner ${pending ? 'link renewed' : 'created'}: ${values.name} <${values.email}>`);
  console.log('');
  console.log(`Open this link within ${30} minutes to set the password and 2-step verification:`);
  console.log(`  ${link.url}`);
  console.log('');
  console.log('The link works once. Do not send it by WhatsApp or email to anyone else.');
} finally {
  await app.close();
}
