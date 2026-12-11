// SC07 — settings in one place: the money limits (M12, U03, U05, X04, X05) and the stock limits (SK01, SK06) that had no
// screen yet. The sales, purchase and company settings keep their own routes; the one Settings screen shows them all.
// Owner only (company.settings); every change is logged by the audit trigger.

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { anyObject, rupeesField, throwIfAny, type Body, type Errors } from '../sales/common.js';

/** A whole number from min to max, checked on its text. */
function whole(v: unknown, label: string, min: number, max: number, errors: Errors, key: string): string {
  const t = clean(v);
  if (!/^\d{1,4}$/.test(t) || Number(t) < min || Number(t) > max) errors[key] = `The ${label} is a whole number from ${min} to ${max}.`;
  return t;
}

export function registerSettingsRoutes(app: FastifyInstance): void {
  app.get('/settings/money-stock', { config: { permission: 'company.settings' } }, async () => {
    const [m, s] = await Promise.all([
      app.db.query(`SELECT cash_receipt_limit::text AS "cashReceiptLimit", cash_payment_limit::text AS "cashPaymentLimit", cash_transporter_limit::text AS "cashTransporterLimit",
                           writeoff_limit::text AS "writeoffLimit", grace_days::text AS "graceDays", interest_rate_pct::text AS "interestRatePct" FROM erp.money_settings ORDER BY company_id LIMIT 1`),
      app.db.query(`SELECT adjust_limit_value::text AS "adjustLimitValue", slow_moving_days::text AS "slowMovingDays" FROM erp.stock_settings ORDER BY company_id LIMIT 1`),
    ]);
    return { money: m.rows[0], stock: s.rows[0] };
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

  app.put<{ Body: Body }>('/settings/stock', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request) => {
    const errors: Errors = {};
    const values = [rupeesField(request.body.adjustLimitValue, 'adjustment limit', errors, 'adjustLimitValue', true), whole(request.body.slowMovingDays, 'days before a bar counts as slow-moving', 7, 3650, errors, 'slowMovingDays')];
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => db.query(`UPDATE erp.stock_settings SET adjust_limit_value = $1::numeric, slow_moving_days = $2::int`, values)).catch(rethrowDb);
    return { ok: true };
  });
}
