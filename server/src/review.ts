// Every approval confirms exactly what the approver saw (review, Codex P1; owner, 26 Oct 2026).
// The screen gets each record's `version` (erp.review_version(kind, id) in the query that loads it) and sends it back with Approve, Reject,
// Confirm, Verify, Finalize or Undo. The database compares it with the current version
// (erp.require_reviewed) and refuses an approval that did not say which version was reviewed
// (erp.review_guard) — see db/schema/013_reviewed_version.sql.

import pg from 'pg';
import { FlowError } from './auth/flows.js';

export type ReviewKind = 'gst_ledger' | 'bank_account' | 'change_request' | 'charge' | 'hsn_code' | 'freight_contract' | 'import_batch' | 'grade_equivalent' | 'purchase_order' | 'grn' | 'opening_stock' | 'stock_piece' | 'grn_reversal';

export const CHANGED_SINCE_OPENED = 'This was changed after you opened it — please review again.';
/** For Undo, the owner's words (26 Oct 2026): what changed is one of the import's records. */
export const IMPORT_CHANGED_SINCE_OPENED = 'This import was changed after you opened it — please review again.';
/** The error code the screens use to offer "Show the latest". */
export const CHANGED_CODE = 'changed_since_opened';

export const changedSinceOpened = (kind?: ReviewKind): FlowError =>
  new FlowError(409, kind === 'import_batch' ? IMPORT_CHANGED_SINCE_OPENED : CHANGED_SINCE_OPENED, CHANGED_CODE);

/**
 * Inside the approval's transaction, after locking the record and before changing anything: refuses unless
 * `version` is the record's current version, and tells the database this record was reviewed.
 */
export async function requireReviewed(db: pg.PoolClient, kind: ReviewKind, id: number, version: unknown): Promise<void> {
  if (typeof version !== 'string' || version === '') throw changedSinceOpened(kind);
  try {
    await db.query('SELECT erp.require_reviewed($1, $2, $3)', [kind, id, version]);
  } catch (err) {
    if (err instanceof pg.DatabaseError && err.message === CHANGED_SINCE_OPENED) throw changedSinceOpened(kind);
    throw err;
  }
}

/** The body of an approve or reject: an optional note and the version reviewed. */
export const decisionBody = {
  type: 'object',
  properties: { note: { type: 'string', maxLength: 500 }, version: { type: 'string', maxLength: 100 } },
} as const;

/**
 * A change request's version includes the customer, plant or vendor it changes: lock that record too, so it
 * cannot change between the version check and the decision.
 */
export async function lockRequestTarget(db: pg.PoolClient, cr: { entity: string; entity_id: number }): Promise<void> {
  if (cr.entity === 'customer') await db.query('SELECT 1 FROM erp.customer WHERE id = $1 FOR UPDATE', [cr.entity_id]);
  else if (cr.entity === 'customer_site') await db.query('SELECT 1 FROM erp.customer_site WHERE id = $1 FOR UPDATE', [cr.entity_id]);
  else if (cr.entity === 'vendor') await db.query('SELECT 1 FROM erp.vendor WHERE id = $1 FOR UPDATE', [cr.entity_id]);
}
