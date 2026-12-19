// SC07 — settings in one place: the money limits (M12, U03, U05, X04, X05) and the stock limits (SK01, SK06) that had no
// screen yet. The sales, purchase and company settings keep their own routes; the one Settings screen shows them all.
// Owner only (company.settings); every change is logged by the audit trigger.

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { anyObject, idField, must, rupeesField, throwIfAny, type Body, type Errors } from '../sales/common.js';

/** A whole number from min to max, checked on its text. */
export function whole(v: unknown, label: string, min: number, max: number, errors: Errors, key: string): string {
  const t = clean(v);
  if (!/^\d{1,4}$/.test(t) || Number(t) < min || Number(t) > max) errors[key] = `The ${label} is a whole number from ${min} to ${max}.`;
  return t;
}

export function registerSettingsRoutes(app: FastifyInstance): void {
  app.get('/settings/money-stock', { config: { permission: 'company.settings' } }, async () => {
    const [m, s, d, c, t] = await Promise.all([
      app.db.query(`SELECT cash_receipt_limit::text AS "cashReceiptLimit", cash_payment_limit::text AS "cashPaymentLimit", cash_transporter_limit::text AS "cashTransporterLimit",
                           writeoff_limit::text AS "writeoffLimit", grace_days::text AS "graceDays", interest_rate_pct::text AS "interestRatePct" FROM erp.money_settings ORDER BY company_id LIMIT 1`),
      app.db.query(`SELECT adjust_limit_value::text AS "adjustLimitValue", slow_moving_days::text AS "slowMovingDays" FROM erp.stock_settings ORDER BY company_id LIMIT 1`),
      app.db.query(`SELECT trim_scale(over_send_pct)::text AS "overSendPct", trim_scale(weight_tolerance_pct)::text AS "weightTolerancePct", trim_scale(discount_limit_pct)::text AS "discountLimitPct",
                           invoice_back_days::text AS "invoiceBackDays", eway_inter_limit::text AS "ewayInterLimit", eway_intra_limit::text AS "ewayIntraLimit", cut_charge_id::int AS "cutChargeId", einvoice_on AS "einvoiceOn"
                      FROM erp.sales_settings ORDER BY company_id LIMIT 1`),
      app.db.query(`SELECT id::int AS id, name FROM erp.charge WHERE is_active ORDER BY name`),
      app.db.query(`SELECT section, what, rate_pct::text AS "ratePct", person_rate_pct::text AS "personRatePct", no_pan_rate_pct::text AS "noPanRatePct", bill_limit::text AS "billLimit", year_limit::text AS "yearLimit" FROM erp.tds_rule ORDER BY section DESC`),
    ]);
    return { money: m.rows[0], stock: s.rows[0], dispatch: d.rows[0], charges: c.rows, tds: t.rows };
  });

  app.put<{ Body: Body }>('/settings/money', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: Errors = {};
    const values = [
      rupeesField(b.cashReceiptLimit, 'cash receipt limit', errors, 'cashReceiptLimit', true), rupeesField(b.cashPaymentLimit, 'cash payment limit', errors, 'cashPaymentLimit', true),
      rupeesField(b.cashTransporterLimit, 'cash limit for a transporter', errors, 'cashTransporterLimit', true), rupeesField(b.writeoffLimit, 'write-off limit', errors, 'writeoffLimit', true),
      whole(b.graceDays, 'grace days', 0, 60, errors, 'graceDays'),
    ];
    const rate = clean(b.interestRatePct);
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(rate) || Number(rate.split('.')[0]) > 36) errors.interestRatePct = 'The interest rate is a percentage a year from 0 to 36, for example 18 or 12.50.';
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => db.query(
      `UPDATE erp.money_settings SET cash_receipt_limit = $1::numeric, cash_payment_limit = $2::numeric, cash_transporter_limit = $3::numeric, writeoff_limit = $4::numeric,
              grace_days = $5::int, interest_rate_pct = $6::numeric`, [...values, rate])).catch(rethrowDb);
    return { ok: true };
  });

  // X01: the TDS rates and limits the ERP suggests from; the CA confirms them.
  app.put<{ Params: { section: string }; Body: Body }>('/settings/tds/:section', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: Errors = {};
    const percent = (key: string, label: string) => {
      const v = rupeesField(b[key], label, errors, key, true);
      if (v && Number(v.split('.')[0]) > 99) errors[key] = `The ${label} is a percentage below 100.`;
      return v;
    };
    const values = [percent('ratePct', 'rate for a company or firm'), percent('personRatePct', 'rate for an individual'), percent('noPanRatePct', 'rate without a PAN'),
      rupeesField(b.billLimit, 'limit of one bill', errors, 'billLimit'), rupeesField(b.yearLimit, 'limit of the year', errors, 'yearLimit', true)];
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => must(db, `UPDATE erp.tds_rule SET rate_pct = $2::numeric, person_rate_pct = $3::numeric, no_pan_rate_pct = $4::numeric, bill_limit = $5::numeric, year_limit = $6::numeric WHERE section = $1`,
      [request.params.section, ...values], 'There is no such TDS section.')).catch(rethrowDb);
    return { ok: true };
  });

  app.put<{ Body: Body }>('/settings/stock', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request) => {
    const errors: Errors = {};
    const values = [rupeesField(request.body.adjustLimitValue, 'adjustment limit', errors, 'adjustLimitValue', true), whole(request.body.slowMovingDays, 'days before a bar counts as slow-moving', 7, 3650, errors, 'slowMovingDays')];
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => db.query(`UPDATE erp.stock_settings SET adjust_limit_value = $1::numeric, slow_moving_days = $2::int`, values)).catch(rethrowDb);
    return { ok: true };
  });

  // L04, L13, L19, I06, I09, I10: the limits of challans and invoices, and the charge a line's cutting is invoiced under.
  app.put<{ Body: Body }>('/settings/dispatch', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: Errors = {};
    const percent = (key: string, label: string): string | null => {
      const v = rupeesField(b[key], label, errors, key, true);
      if (v && Number(v.split('.')[0]) > 100) errors[key] = `The ${label} is a percentage from 0 to 100.`;
      return v;
    };
    const values = [
      percent('overSendPct', 'limit for sending more than ordered'), percent('weightTolerancePct', 'weight difference'), percent('discountLimitPct', 'discount limit'),
      whole(b.invoiceBackDays, 'number of days an invoice may be dated back', 0, 30, errors, 'invoiceBackDays'),
      rupeesField(b.ewayInterLimit, 'e-way bill limit to another state', errors, 'ewayInterLimit', true), rupeesField(b.ewayIntraLimit, 'e-way bill limit within Maharashtra', errors, 'ewayIntraLimit', true),
      idField(b.cutChargeId, 'charge for cutting', errors, 'cutChargeId'), b.einvoiceOn === true,
    ];
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => db.query(
      `UPDATE erp.sales_settings SET over_send_pct = $1::numeric, weight_tolerance_pct = $2::numeric, discount_limit_pct = $3::numeric, invoice_back_days = $4::int,
              eway_inter_limit = $5::numeric, eway_intra_limit = $6::numeric, cut_charge_id = $7, einvoice_on = $8, updated_by = $9, updated_at = now()`, [...values, request.user!.id])).catch(rethrowDb);
    return { ok: true };
  });
}
