// The connector program on the office computer proves itself with a key issued in the ERP (TL01). The key travels as
// "Authorization: Bearer tck_…"; only its SHA-256 hash is kept. No cookie is read, so a web page cannot make a browser
// act as the connector. Tally itself is never reached from here: it stays on the office computer.

import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha256Hex } from '../auth/crypto.js';

export interface ConnectorCaller {
  companyId: number;
  keyId: number;
}
declare module 'fastify' {
  interface FastifyRequest {
    connector?: ConnectorCaller;
  }
}

/** A new key: shown to the Owner once. */
export function newConnectorKey(): { key: string; prefix: string; hash: string } {
  const key = `tck_${randomBytes(32).toString('base64url')}`;
  return { key, prefix: key.slice(0, 8), hash: sha256Hex(key) };
}

export async function authenticateConnector(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const m = /^Bearer (tck_[A-Za-z0-9_-]{20,80})$/.exec(request.headers.authorization ?? '');
  const found = m
    ? await app.db.query<{ id: number; company_id: number }>(`SELECT id::int AS id, company_id::int AS company_id FROM erp.tally_connector_key WHERE key_hash = $1 AND revoked_at IS NULL`, [sha256Hex(m[1]!)])
    : null;
  if (!found?.rows[0]) {
    await reply.code(401).send({ error: 'The connector key is missing, wrong or revoked.' });
    return false;
  }
  request.connector = { companyId: found.rows[0].company_id, keyId: found.rows[0].id };
  return true;
}
