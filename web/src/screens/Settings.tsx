// SC07 — settings in one place (Owner only): company, sales, purchase, money and stock limits on one screen. Each part
// saves through its own server route; every change is in the history.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { FormField, Section } from '../masters/kit';
import { Problem } from '../ui';
import { PurchaseSettingsScreen } from './PurchaseOrders';
import { SalesSettingsScreen } from './Sales';
import { CompanyScreen } from './Tax';

type Values = Record<string, string>;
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

function LimitsForm({ title, fields, values, url, choice }: { title: string; fields: [string, string, string][]; values: Values; url: string; choice?: { key: string; label: string; hint: string; options: { id: number; name: string }[] } }) {
  const [v, setV] = useState(values);
  const [errors, setErrors] = useState<Values>({});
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
            <input name={k} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
          </FormField>
        ))}
        {choice ? (
          <FormField label={choice.label} hint={choice.hint} error={errors[choice.key]}>
            <select name={choice.key} value={v[choice.key] ?? ''} onChange={(e) => setV({ ...v, [choice.key]: e.target.value })}>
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
      <Problem message={problem} />
      <button type="button" className="primary" onClick={() => void save()}>
        Save
      </button>
    </section>
  );
}

const PARTS = ['Company', 'Sales', 'Purchase', 'Challans & invoices', 'Money', 'Stock'] as const;

export function SettingsScreen() {
  const [part, setPart] = useState<(typeof PARTS)[number]>('Company');
  const [ms, setMs] = useState<{ money: Values; stock: Values; dispatch: Values; charges: { id: number; name: string }[] } | null>(null);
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
        <LimitsForm title="Challan and invoice settings" fields={DISPATCH} values={ms.dispatch} url="/settings/dispatch"
          choice={{ key: 'cutChargeId', label: 'Charge used for cutting', hint: 'An order’s cutting charge goes on the invoice under this charge, with its SAC.', options: ms.charges }} />
      ) : null}
      {part === 'Money' && ms ? <LimitsForm title="Money settings" fields={MONEY} values={ms.money} url="/settings/money" /> : null}
      {part === 'Stock' && ms ? <LimitsForm title="Stock settings" fields={STOCK} values={ms.stock} url="/settings/stock" /> : null}
    </>
  );
}
