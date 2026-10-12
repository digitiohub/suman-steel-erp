// The numbering service every future document uses. Numbers are taken only
// at posting, inside the posting transaction (the database locks the series
// row), so they are never duplicated or skipped. Series are data in
// erp.number_series; see db/schema/004_audit_numbering.sql.

import type pg from 'pg';
import type { Db } from './db.js';

export interface DocumentNumber {
  id: number;
  seriesKey: string;
  fyLabel: string;
  number: number;
  formatted: string;
  documentType: string;
  status: 'draft' | 'posted' | 'cancelled';
  documentDate: string;
}

interface Row {
  id: number;
  series_key: string;
  fy_label: string;
  number: number;
  formatted: string;
  document_type: string;
  status: DocumentNumber['status'];
  document_date: string;
}

function toDoc(r: Row): DocumentNumber {
  return { id: r.id, seriesKey: r.series_key, fyLabel: r.fy_label, number: r.number, formatted: r.formatted, documentType: r.document_type, status: r.status, documentDate: r.document_date };
}

const DOC_COLUMNS = `id, series_key, fy_label, number, formatted, document_type, status, to_char(document_date, 'YYYY-MM-DD') AS document_date`;

/** Takes the next number of a series for a document type. Call inside the posting transaction. */
export async function nextDocumentNumber(db: pg.PoolClient, seriesKey: string, documentType: string, date: string, userId: number | null, status: DocumentNumber['status'] = 'posted'): Promise<DocumentNumber> {
  const { rows } = await db.query<Row>(
    `SELECT ${DOC_COLUMNS} FROM erp.next_document_number($1, $2, $3::date, $4, $5)`,
    [seriesKey, documentType, date, userId, status],
  );
  return toDoc(rows[0]!);
}

/**
 * Posting a delivery challan (L05, I05): the challan takes the next number
 * of the shared series, and when its sales order has rates a DRAFT invoice
 * with the same number is created for Accounts to check and post.
 */
export async function postChallanNumber(db: pg.PoolClient, date: string, userId: number | null, orderHasRates: boolean): Promise<{ challan: DocumentNumber; draftInvoice: DocumentNumber | null }> {
  const challan = await nextDocumentNumber(db, 'challan_invoice', 'delivery_challan', date, userId);
  let draftInvoice: DocumentNumber | null = null;
  if (orderHasRates) {
    const { rows } = await db.query<Row>(
      `SELECT ${DOC_COLUMNS} FROM erp.claim_shared_number('challan_invoice', 'sales_invoice', $1, $2::date, $3, 'draft')`,
      [challan.number, date, userId],
    );
    draftInvoice = toDoc(rows[0]!);
  }
  return { challan, draftInvoice };
}

/** A cancelled document keeps its number: only the status changes. */
export async function cancelDocumentNumber(db: Db, id: number): Promise<void> {
  await db.query(`UPDATE erp.document_number SET status = 'cancelled' WHERE id = $1`, [id]);
}

export interface SeriesView {
  key: string;
  name: string;
  prefixPattern: string;
  restartsYearly: boolean;
  padding: number;
  maxLength: number | null;
  documentTypes: string[];
  startNumber: number | null;
  startLocked: boolean;
  lastNumber: number;
  nextNumber: string;
  issued: number;
}

/** The series list for the Numbering screen, with the next number each would give today. */
export async function listSeries(db: Db, today: string): Promise<SeriesView[]> {
  const { rows } = await db.query<{
    key: string; name: string; prefix_pattern: string; restarts_yearly: boolean; padding: number; max_length: number | null;
    document_types: string[]; start_number: number | null; start_locked: boolean; last_number: number; next_formatted: string; issued: number;
  }>(
    `SELECT s.key, s.name, s.prefix_pattern, s.restarts_yearly, s.padding, s.max_length, s.document_types, s.start_number, s.start_locked,
            coalesce(c.last_number, 0) AS last_number,
            erp.format_document_number(s, erp.financial_year_label($1::date), coalesce(c.last_number, 0) + 1) AS next_formatted,
            (SELECT count(*) FROM erp.document_number d WHERE d.series_key = s.key) AS issued
     FROM erp.number_series s
     LEFT JOIN erp.number_counter c ON c.series_key = s.key AND c.fy_label = CASE WHEN s.restarts_yearly THEN erp.financial_year_label($1::date) ELSE '' END
     ORDER BY s.sort_order, s.key`,
    [today],
  );
  return rows.map((r) => ({
    key: r.key, name: r.name, prefixPattern: r.prefix_pattern, restartsYearly: r.restarts_yearly, padding: r.padding, maxLength: r.max_length,
    documentTypes: r.document_types, startNumber: r.start_number, startLocked: r.start_locked, lastNumber: r.last_number, nextNumber: r.next_formatted, issued: Number(r.issued),
  }));
}
