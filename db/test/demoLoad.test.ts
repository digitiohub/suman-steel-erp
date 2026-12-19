// Demo data rules (owner, 13 Oct 2026): demo data is loaded only by
// `npm run demo:load`, only with ERP_ENV=demo, only into a database whose
// name ends in _demo. Every name starts with "DEMO ".

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DemoRefused, loadDemo } from '../src/demoLoad.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');

const names = { demo: `erp_demoload_${process.pid}_demo`, plain: `erp_demoload_${process.pid}_plain` };
const clients: Record<string, pg.Client> = {};
let admin: pg.Client;

function urlFor(db: string): string {
  const u = URL.parse(databaseUrl!)!;
  u.pathname = `/${db}`;
  return u.href;
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  for (const [key, db] of Object.entries(names)) {
    await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(db)}`);
    clients[key] = new pg.Client({ connectionString: urlFor(db) });
    await clients[key]!.connect();
  }
});

afterAll(async () => {
  for (const [key, db] of Object.entries(names)) {
    await clients[key]!.end();
    await admin.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(db)}`);
  }
  await admin.end();
});

describe('Demo data — loaded only where it belongs', () => {
  it.each([undefined, 'test', 'live', 'dev'])('Demo data — demo:load refuses when ERP_ENV is %s', async (erpEnv) => {
    await expect(loadDemo(clients.demo!, { ERP_ENV: erpEnv })).rejects.toThrow(DemoRefused);
  });

  it('Demo data — demo:load refuses a database whose name does not end in _demo, even with ERP_ENV=demo', async () => {
    await expect(loadDemo(clients.plain!, { ERP_ENV: 'demo' })).rejects.toThrow(/does not end in _demo/);
    const { rows } = await clients.plain!.query(`SELECT to_regclass('erp.customer') AS t`);
    expect(rows[0].t).toBeNull(); // nothing was touched
  });

  it('Demo data — demo:load fills a _demo database with the small, tidy demo set', async () => {
    const r = await loadDemo(clients.demo!, { ERP_ENV: 'demo' });
    expect(r).toMatchObject({ customers: 6, plants: 7, vendors: 8, freightContracts: 2, hsnCodes: 9, charges: 3, tallyLedgers: 17, stockItems: 3, grades: 9, products: 9, requisitions: 4, purchaseOrders: 7 });
    // Phase 4a1: a quotation in every status, and the Owner alert of the low margin.
    const q = await clients.demo!.query(`SELECT (SELECT string_agg(DISTINCT status, ',' ORDER BY status) FROM erp.quotation) AS statuses, (SELECT count(*)::int FROM erp.enquiry) AS enquiries, (SELECT count(*)::int > 0 FROM erp.owner_alert WHERE kind = 'low_margin') AS low_margin`);
    expect(q.rows[0]).toEqual({ statuses: 'accepted,cancelled,draft,lost,prepared,sent', enquiries: 8, low_margin: true });
    const c = clients.demo!;
    const twoPlants = await c.query(`SELECT count(*)::int AS n FROM erp.customer_site s JOIN erp.customer cu ON cu.id = s.customer_id GROUP BY cu.id ORDER BY 1 DESC LIMIT 1`);
    expect(twoPlants.rows[0].n).toBe(2);
    const kinds = await c.query(`SELECT
        (SELECT count(*)::int FROM erp.customer WHERE is_unregistered) AS unregistered,
        (SELECT count(*)::int FROM erp.customer WHERE status = 'blocked') AS blocked,
        (SELECT count(*)::int FROM erp.vendor WHERE msme_size = 'micro' AND msme_activity = 'manufacturing') AS msme_micro,
        (SELECT count(*)::int FROM erp.customer WHERE is_overseas AND country_code = 'AE') AS overseas,
        (SELECT count(*)::int FROM erp.vendor WHERE is_overseas AND country_code = 'SE') AS overseas_vendors,
        (SELECT count(*)::int FROM erp.address WHERE kind = 'delivery' AND country_code IS NULL
            AND customer_site_id IN (SELECT s.id FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE c.is_overseas)) AS consignee_in_india,
        (SELECT count(*)::int FROM erp.vendor_vehicle) AS vehicles,
        (SELECT array_agg(DISTINCT e.name ORDER BY e.name) FROM erp.vendor v, unnest(v.type_ids) t JOIN erp.list_entry e ON e.id = t) AS types`);
    expect(kinds.rows[0]).toMatchObject({ unregistered: 1, blocked: 1, msme_micro: 1, overseas: 1, overseas_vendors: 1, consignee_in_india: 1, vehicles: 2 });
    expect(kinds.rows[0].types).toEqual(['Broker', 'Machining & Grinding', 'Supplier', 'Transporter']);
  });

  it('Demo data — 3a: requisitions and orders in several statuses; one order waits for the Owner, one is partly received, one vendor is on purchase hold', async () => {
    const c = clients.demo!;
    const { rows } = await c.query(`SELECT
        (SELECT string_agg(erp.requisition_progress(id), ',' ORDER BY id) FROM erp.purchase_requisition) AS requisitions,
        (SELECT string_agg(status || ':' || approval, ',' ORDER BY id) FROM erp.purchase_order) AS orders,
        (SELECT count(*)::int FROM erp.vendor WHERE purchase_hold) AS held`);
    expect(rows[0]).toEqual({
      requisitions: 'partly_ordered,submitted,closed,draft',
      // …and (3b2) PO7, 4 bars received with one rejected: partially received.
      orders: 'sent:not_needed,partially_received:not_needed,confirmed:pending,cancelled:not_needed,draft:not_needed,draft:not_needed,partially_received:not_needed',
      held: 1,
    });
  });

  it('Demo data — 3b1: racks; a GRN in part, one against a draft without rates (rate pending), one over 5% waiting for an Owner; opening stock across shapes', async () => {
    const c = clients.demo!;
    const { rows } = await c.query(`SELECT
        (SELECT count(*)::int FROM erp.rack) AS racks,
        (SELECT string_agg(coalesce(number, '—') || ':' || status || ':' || over_approval, ',' ORDER BY id) FROM erp.grn) AS grns,
        (SELECT count(*)::int FROM erp.stock_piece WHERE value IS NULL) AS rate_pending,
        (SELECT string_agg(DISTINCT p.shape_code, ',' ORDER BY p.shape_code) FROM erp.stock_piece s JOIN erp.product p ON p.id = s.product_id WHERE s.source = 'opening') AS opening_shapes,
        (SELECT count(*)::int FROM erp.demo_rows() WHERE kind = 'rack') AS locked_racks,
        (SELECT (SELECT sum(weight_kg) FROM erp.stock_movement) = (SELECT sum(weight_kg) FROM erp.stock_balance)) AS balanced`);
    expect(rows[0]).toEqual({
      racks: 7,
      // …and (3b2) GRN4 posted with its bars checked, GRN5 reversed.
      grns: expect.stringMatching(/^GRN\/\d\d-\d\d\/0001:posted:not_needed,GRN\/\d\d-\d\d\/0002:posted:not_needed,—:waiting:pending,GRN\/\d\d-\d\d\/0003:posted:not_needed,GRN\/\d\d-\d\d\/0004:reversed:not_needed$/),
      rate_pending: 2,
      opening_shapes: 'BLOCK,HEX,PLATE,RING,ROUND,SEAMLESS_TUBE',
      locked_racks: 7,
      balanced: true,
    });
  });

  it('Demo data — 3b2: bars on QC hold, a sample, one bar rejected and returned, an MTC clearing "MTC pending", a reversed GRN, products below their reorder level', async () => {
    const c = clients.demo!;
    const { rows } = await c.query(`SELECT
        (SELECT count(*)::int FROM erp.stock_balance WHERE location = 'qc_hold') AS held,
        (SELECT count(*)::int FROM erp.stock_balance WHERE location = 'samples') AS samples,
        (SELECT string_agg(vr.number || ':' || vr.settlement || ':' || (SELECT count(*) FROM erp.vendor_return_line l WHERE l.return_id = vr.id), ',') FROM erp.vendor_return vr) AS returns,
        (SELECT string_agg(d.heat_no || ':' || (SELECT count(*) FROM erp.mtc_link k WHERE k.mtc_id = d.id), ',') FROM erp.mtc_document d) AS mtc,
        (SELECT count(*)::int FROM erp.stock_piece sp JOIN erp.mtc_link k ON k.piece_id = sp.id WHERE sp.mtc_pending) AS still_pending,
        (SELECT string_agg(r.status || ':' || g.status, ',') FROM erp.grn_reversal r JOIN erp.grn g ON g.id = r.grn_id) AS reversal,
        (SELECT o.status || ':' || l.received_qty FROM erp.purchase_order o JOIN erp.purchase_order_line l ON l.po_id = o.id
          WHERE o.id = (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id JOIN erp.grn g ON g.id = gl.grn_id WHERE g.challan_no = 'DEMO-GSM/1199')) AS po7,
        (SELECT count(*)::int FROM erp.product p WHERE p.reorder_level IS NOT NULL AND erp.reorder_stock(p.id) < p.reorder_level) AS below`);
    expect(rows[0]).toEqual({
      held: 3, samples: 1, returns: expect.stringMatching(/^RC\/\d\d-\d\d\/0001:debit_note:1$/), mtc: 'DEMO-H6080:3', still_pending: 0,
      reversal: 'posted:reversed', po7: 'partially_received:3.000', below: 6,
    });
  });

  it('Demo data — 2b1: HSN codes with rates, one provisional; charges, one confirmed by the CA; no GST head mapped yet', async () => {
    const c = clients.demo!;
    const { rows } = await c.query(`SELECT
        (SELECT count(*)::int FROM erp.hsn_code WHERE status = 'provisional') AS provisional,
        (SELECT erp.gst_rate_on(id, DATE '2026-10-25')::text FROM erp.hsn_code WHERE code = '7228') AS rate_7228,
        (SELECT string_agg(code, ',' ORDER BY code) FROM erp.charge WHERE confirmed_at IS NOT NULL) AS confirmed,
        (SELECT count(*)::int FROM erp.tax_ledger_map) AS mapped,
        (SELECT count(*)::int FROM erp.demo_rows() WHERE kind IN ('HSN/SAC code', 'charge', 'Tally ledger', 'Tally stock item')) AS locked`);
    expect(rows[0]).toEqual({ provisional: 1, rate_7228: '18.00', confirmed: 'FRT', mapped: 0, locked: 9 + 3 + 17 + 3 });
  });

  it('Demo data — every demo name starts with "DEMO " and every phone is 90000 0000x (+ a country code abroad)', async () => {
    const c = clients.demo!;
    const bad = await c.query(`
      SELECT legal_name AS n FROM erp.customer WHERE legal_name NOT LIKE 'DEMO %'
      UNION ALL SELECT plant_name FROM erp.customer_site WHERE plant_name NOT LIKE 'DEMO %'
      UNION ALL SELECT legal_name FROM erp.vendor WHERE legal_name NOT LIKE 'DEMO %'
      UNION ALL SELECT name FROM erp.contact WHERE name NOT LIKE 'DEMO %'
      UNION ALL SELECT mobile FROM erp.contact WHERE mobile !~ '^(\\+[1-9][0-9]{0,2})?900000000[0-9]$'
      UNION ALL SELECT whatsapp FROM erp.contact WHERE whatsapp !~ '^(\\+[1-9][0-9]{0,2})?900000000[0-9]$'
      UNION ALL SELECT email::text FROM erp.contact WHERE email IS NOT NULL AND email::text NOT LIKE '%@example.test'`);
    expect(bad.rows).toEqual([]);
  });

  it('Demo data — demo:load refuses to load twice into the same database', async () => {
    await expect(loadDemo(clients.demo!, { ERP_ENV: 'demo' })).rejects.toThrow(/already holds demo data/);
  });
});
