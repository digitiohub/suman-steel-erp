// SC07 — settings in one place (Owner only): company, sales, purchase, money and stock limits on one screen. Each part
// saves through its own server route; every change is in the history.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, FormField, Section } from '../masters/kit';
import { Problem } from '../ui';
import { PurchaseSettingsScreen } from './PurchaseOrders';
import { SalesSettingsScreen } from './Sales';
import { CompanyScreen } from './Tax';

type Values = Record<string, string | boolean>;
const MONEY: [string, string, string][] = [
  ['writeoffLimit', 'Write-off limit (₹)', 'Up to this Accounts writes off a small difference; above it the Owner approves.'],
  ['graceDays', 'Grace days', 'Days after the due date before an invoice counts as overdue.'],
  ['interestRatePct', 'Interest on late payment (% a year)', 'Used when interest is worked out on a late invoice.'],
  ['cashReceiptLimit', 'Cash from one customer in a day (₹)', 'At or above this a cash receipt is refused (₹2 lakh rule).'],
  ['cashPaymentLimit', 'Cash to a vendor (₹)', 'Above this a cash payment shows a warning.'],
  ['cashTransporterLimit', 'Cash to a transporter (₹)', 'Above this a cash payment to a transporter shows a warning.'],
];
const STOCK: [string, string, string][] = [
  ['adjustLimitValue', 'Stock adjustment limit (₹)', 'Up to this value a write-off goes through at once (the Owner hears); above it the Owner approves.'],
  ['slowMovingDays', 'Slow-moving after (days)', 'A bar that has not moved for this many days shows as slow-moving.'],
];
const DISPATCH: [string, string, string][] = [
  ['overSendPct', 'Send more than ordered, up to (%)', 'Above this the Owner approves the challan.'],
  ['weightTolerancePct', 'Weight difference to warn about (%)', 'When the scale differs from the worked-out weight by more than this.'],
  ['discountLimitPct', 'Discount on an invoice, up to (%)', 'A bigger cut in the order’s rate waits for the Owner.'],
  ['invoiceBackDays', 'Invoice dated back, up to (days)', 'An older date is refused.'],
  ['ewayInterLimit', 'E-way bill needed above, to another state (₹)', 'The invoice waits for the e-way bill number above this value.'],
  ['ewayIntraLimit', 'E-way bill needed above, within Maharashtra (₹)', 'The invoice waits for the e-way bill number above this value.'],
];

function LimitsForm({ title, fields, values, url, choice, tick }: { tick?: { key: string; label: string }; title: string; fields: [string, string, string][]; values: Values; url: string; choice?: { key: string; label: string; hint: string; options: { id: number; name: string }[] } }) {
  const [v, setV] = useState(values);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      await api('PUT', url, v);
      toast.success(`${title} saved.`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <Section title={title}>
        {fields.map(([k, label, hint]) => (
          <FormField key={k} label={label} hint={hint} error={errors[k]}>
            <input type="text" name={k} inputMode="decimal" value={String(v[k] ?? '')} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
          </FormField>
        ))}
        {choice ? (
          <FormField label={choice.label} hint={choice.hint} error={errors[choice.key]}>
            <select name={choice.key} value={String(v[choice.key] ?? '')} onChange={(e) => setV({ ...v, [choice.key]: e.target.value })}>
              <option value="">Not chosen</option>
              {choice.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </FormField>
        ) : null}
      </Section>
      {tick ? <p><label><input type="checkbox" checked={v[tick.key] === true} onChange={(e) => setV({ ...v, [tick.key]: e.target.checked })} /> {tick.label}</label></p> : null}
      <Problem message={problem} />
      <button type="button" className="primary" onClick={() => void save()}>
        Save
      </button>
    </section>
  );
}

interface TdsRule { section: string; what: string; ratePct: string; personRatePct: string; noPanRatePct: string; billLimit: string | null; yearLimit: string }
const TDS_FIELDS: [keyof TdsRule, string][] = [['ratePct', 'Company or firm %'], ['personRatePct', 'Individual %'], ['noPanRatePct', 'No PAN %'], ['billLimit', 'One bill above ₹'], ['yearLimit', 'Year above ₹']];

/** X01, X02: the rates and limits the ERP suggests TDS from; a person decides at each payment. */
function TdsForm({ rules }: { rules: TdsRule[] }) {
  const [v, setV] = useState(rules);
  return (
    <section className="card card-wide">
      <Section title="TDS on vendor bills" aside="Your CA confirms these">
        <table className="list">
          <thead><tr><th>Section</th>{TDS_FIELDS.map(([k, l]) => <th key={k}>{l}</th>)}<th /></tr></thead>
          <tbody>
            {v.map((r, i) => (
              <tr key={r.section}>
                <td><strong>{r.section}</strong><div className="small muted">{r.what}</div></td>
                {TDS_FIELDS.map(([k, l]) => (
                  <td key={k}><input type="text" aria-label={`${r.section} ${l}`} size={9} inputMode="decimal" value={r[k] ?? ''} onChange={(e) => setV(v.map((x, n) => (n === i ? { ...x, [k]: e.target.value } : x)))} /></td>
                ))}
                <td><ActButton label="Save" run={() => api('PUT', `/settings/tds/${r.section}`, { ...r, billLimit: r.billLimit || null }).then(() => void toast.success(`${r.section} saved.`))} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </section>
  );
}

const PARTS = ['Company', 'Sales', 'Purchase', 'Challans & invoices', 'Money', 'Stock', 'All data'] as const;

export function SettingsScreen() {
  const [part, setPart] = useState<(typeof PARTS)[number]>('Company');
  const [ms, setMs] = useState<{ money: Values; stock: Values; dispatch: Values; charges: { id: number; name: string }[]; tds: TdsRule[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<NonNullable<typeof ms>>('GET', '/settings/money-stock').then(setMs).catch((e) => setProblem(message(e)));
  }, []);
  return (
    <>
      <p className="muted">
        Every setting of the ERP in one place. Only an Owner changes them; every change is in the history. <HowToButton slug="settings" />
      </p>
      <nav className="chips" aria-label="Settings">
        {PARTS.map((p) => (
          <button key={p} type="button" className={p === part ? 'primary' : 'secondary'} aria-pressed={p === part} onClick={() => setPart(p)}>
            {p}
          </button>
        ))}
      </nav>
      <Problem message={problem} />
      {part === 'Company' ? <CompanyScreen /> : null}
      {part === 'Sales' ? <SalesSettingsScreen /> : null}
      {part === 'Purchase' ? <PurchaseSettingsScreen /> : null}
      {part === 'Challans & invoices' && ms ? (
        <LimitsForm title="Challan and invoice settings" fields={DISPATCH} values={ms.dispatch} url="/settings/dispatch" tick={{ key: 'einvoiceOn', label: 'We must register every invoice on the e-invoice portal (your CA tells you when): a posted invoice then prints only with its e-invoice number.' }}
          choice={{ key: 'cutChargeId', label: 'Charge used for cutting', hint: 'An order’s cutting charge goes on the invoice under this charge, with its SAC.', options: ms.charges }} />
      ) : null}
      {part === 'Money' && ms ? (
        <>
          <LimitsForm title="Money settings" fields={MONEY} values={ms.money} url="/settings/money" />
          <TdsForm rules={ms.tds} />
        </>
      ) : null}
      {part === 'Stock' && ms ? <LimitsForm title="Stock settings" fields={STOCK} values={ms.stock} url="/settings/stock" /> : null}
      {part === 'All data' ? (
        <section className="card card-wide">
          <Section title="Download all data">
            <p>One Excel file with every record of the ERP, one sheet for each kind. Passwords and login secrets are never in it; attached bills and certificates stay in the ERP.</p>
            <p>Keep the file safe: it holds every customer, price and bank account. Each download is written in the activity log.</p>
            <a className="button-link" href="/settings/all-data.xlsx">Download all data (Excel)</a>
          </Section>
        </section>
      ) : null}
    </>
  );
}
