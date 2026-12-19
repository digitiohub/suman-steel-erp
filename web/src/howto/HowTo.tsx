// How-to guides (owner, 13 Nov 2026): one simple page per screen, written once in docs/sop/*.md and shown here
// read-only — the same text, one source. Every new screen ships with its guide (docs/sop/README.md).
// The pages are plain Markdown; this small reader shows headings, numbered and bulleted steps, bold words,
// `code` and the pictures in docs/sop/img. Nothing from a page is ever run or inserted as HTML.

import { Fragment, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { navigate } from '../router';
import { Card } from '../ui';

const PAGES = import.meta.glob('../../../docs/sop/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const PICTURES = import.meta.glob('../../../docs/sop/img/*.{png,jpg}', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

/** The screens with a guide: the button on each screen opens its page. */
export const HOW_TO: Record<string, { title: string; file: string }> = {
  home: { title: 'Home', file: 'home.md' },
  customers: { title: 'Customers', file: 'customers.md' },
  vendors: { title: 'Vendors', file: 'vendors.md' },
  products: { title: 'Products', file: 'products.md' },
  requisition: { title: 'Purchase requisition', file: 'requisition.md' },
  'purchase-order': { title: 'Purchase order', file: 'purchase_order.md' },
  grn: { title: 'Goods receipt (GRN)', file: 'grn.md' },
  'stores-receiving': { title: 'Stores: receiving at the unloading bay', file: 'stores_receiving.md' },
  stock: { title: 'Stock enquiry', file: 'stock_enquiry.md' },
  'opening-stock': { title: 'Opening stock', file: 'opening_stock.md' },
  approvals: { title: 'Approvals', file: 'approvals.md' },
  qc: { title: 'Quality check', file: 'quality_check.md' },
  'vendor-returns': { title: 'Return challan to the vendor', file: 'vendor_returns.md' },
  mtc: { title: 'MTC (mill test certificate)', file: 'mtc.md' },
  reorder: { title: 'Proposed requisitions', file: 'reorder_proposals.md' },
  'purchase-bill': { title: 'Purchase bill', file: 'purchase_bill.md' },
  'transporter-bill': { title: 'Transporter bill', file: 'transporter_bill.md' },
  'debit-note': { title: 'Debit note', file: 'debit_note.md' },
  enquiry: { title: 'Enquiry', file: 'enquiry.md' },
  'follow-ups': { title: 'My follow-ups', file: 'follow_ups.md' },
  quotation: { title: 'Quotation', file: 'quotation.md' },
  sales_order: { title: 'Sales order', file: 'sales_order.md' },
  rfq: { title: 'Vendor RFQ', file: 'vendor_rfq.md' },
  pipeline: { title: 'Pipeline', file: 'pipeline.md' },
  'sales-reports': { title: 'Sales reports', file: 'sales_reports.md' },
  'sales-settings': { title: 'Sales settings', file: 'sales_settings.md' },
  'tally-connection': { title: 'Tally connection', file: 'tally_connection.md' },
  'tally-vouchers': { title: 'Tally voucher queue', file: 'tally_vouchers.md' },
  'tally-reconciliation': { title: 'ERP against Tally', file: 'tally_reconciliation.md' },
  cutting: { title: 'Cutting', file: 'cutting.md' },
  challan: { title: 'Delivery challan', file: 'challan.md' },
  'sales-invoice': { title: 'Sales invoice', file: 'sales_invoice.md' },
  'credit-note': { title: 'Credit note', file: 'credit_note.md' },
  receipt: { title: 'Receipt', file: 'receipt.md' },
  outstanding: { title: 'Outstanding', file: 'outstanding.md' },
  'month-close': { title: 'Closing a month', file: 'month_close.md' },
  'vendor-payment': { title: 'Vendor payment', file: 'vendor_payment.md' },
  'stock-control': { title: 'Stock control', file: 'stock_control.md' },
  'stock-count': { title: 'Physical count', file: 'stock_count.md' },
  'stock-report': { title: 'Stock reports', file: 'stock_report.md' },
  complaint: { title: 'Complaint', file: 'complaint.md' },
  'job-work': { title: 'Job work', file: 'job_work.md' },
  reports: { title: 'Reports', file: 'reports.md' },
  collections: { title: 'Collections', file: 'collections.md' },
  settings: { title: 'Settings', file: 'settings.md' },
  'branch-transfer': { title: 'Branch transfer', file: 'branch_transfer.md' },
  nesting: { title: 'Plate layout', file: 'nesting.md' },
  'customer-material': { title: 'Customer’s own material', file: 'customer_material.md' },
  'scrap-sale': { title: 'Selling scrap', file: 'scrap_sale.md' },
  'gstr-2b': { title: 'GSTR-2B check', file: 'gstr2b.md' },
  'customer-360': { title: 'Customer 360', file: 'customer_360.md' },
};

export function howToText(slug: string): string | null {
  const page = HOW_TO[slug];
  if (!page) return null;
  const key = Object.keys(PAGES).find((k) => k.endsWith(`/docs/sop/${page.file}`));
  return key ? PAGES[key]! : null;
}

function picture(src: string): string | null {
  const name = src.replace(/^\.?\/?img\//, '');
  const key = Object.keys(PICTURES).find((k) => k.endsWith(`/docs/sop/img/${name}`));
  return key ? PICTURES[key]! : null;
}

/** Bold (**…**), code (`…`) and links to another guide ([text](other.md)) inside a line. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > at) out.push(text.slice(at, m.index));
    if (m[1] !== undefined) out.push(<strong key={m.index}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={m.index}>{m[2]}</code>);
    else {
      const target = Object.entries(HOW_TO).find(([, p]) => p.file === m![4]);
      out.push(
        target ? (
          <a key={m.index} href={`/how-to/${target[0]}`} onClick={(e) => (e.preventDefault(), navigate(`/how-to/${target[0]}`))}>
            {m[3]}
          </a>
        ) : (
          <Fragment key={m.index}>{m[3]}</Fragment>
        ),
      );
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The page, block by block. */
export function GuideText({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r/g, '').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const img = /^!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line);
    if (!line.trim()) {
      i++;
    } else if (line.startsWith('# ')) {
      blocks.push(<h2 key={i}>{inline(line.slice(2))}</h2>);
      i++;
    } else if (line.startsWith('## ')) {
      blocks.push(<h3 key={i}>{inline(line.slice(3))}</h3>);
      i++;
    } else if (img) {
      const src = picture(img[2]!);
      blocks.push(src ? <img key={i} className="guide-picture" src={src} alt={img[1]} /> : <p key={i} className="muted small">[Picture: {img[1]}]</p>);
      i++;
    } else if (/^\d+\.\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\d+\.\s/, ''));
      blocks.push(
        <ol key={i}>
          {items.map((t, k) => (
            <li key={k}>{inline(t)}</li>
          ))}
        </ol>,
      );
    } else if (/^[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^[-*]\s/, ''));
      blocks.push(
        <ul key={i}>
          {items.map((t, k) => (
            <li key={k}>{inline(t)}</li>
          ))}
        </ul>,
      );
    } else {
      const para: string[] = [];
      while (i < lines.length && lines[i]!.trim() && !/^(#|!\[|\d+\.\s|[-*]\s)/.test(lines[i]!)) para.push(lines[i++]!);
      blocks.push(<p key={i}>{inline(para.join(' '))}</p>);
    }
  }
  return <div className="guide">{blocks}</div>;
}

export function HowToScreen({ slug }: { slug: string }) {
  const text = howToText(slug);
  return (
    <Card title={HOW_TO[slug] ? `How to — ${HOW_TO[slug].title}` : 'How to'} wide>
      {text ? <GuideText text={text} /> : <p className="muted">There is no guide for this screen yet.</p>}
      <p className="small muted">
        All guides:{' '}
        {Object.entries(HOW_TO).map(([k, p], n) => (
          <Fragment key={k}>
            {n ? ' · ' : ''}
            <a href={`/how-to/${k}`} onClick={(e) => (e.preventDefault(), navigate(`/how-to/${k}`))}>
              {p.title}
            </a>
          </Fragment>
        ))}
      </p>
    </Card>
  );
}

/** The "How to" button on a screen: opens its guide. */
export function HowToButton({ slug }: { slug: keyof typeof HOW_TO }) {
  // Every screen's button appears in the page heading (shell/Layout.tsx), so it is always in the same place.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById('page-actions')), []);
  const link = (
    <a className="secondary button-link" href={`/how-to/${slug}`} onClick={(e) => (e.preventDefault(), navigate(`/how-to/${slug}`))}>
      How to
    </a>
  );
  return slot ? createPortal(link, slot) : link;
}
