import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// In development the page is served by Vite and the server's routes are passed on.
const server = process.env.ERP_API_URL ?? 'http://127.0.0.1:3000';
const apiPaths = ['/health', '/demo', '/auth', '/users', '/roles', '/settings', '/security-log', '/alerts', '/activity-log', '/numbering', '/financial-years', '/parties', '/customers', '/branches', '/branch-transfers', '/nests', '/customer-material', '/gst-check', '/vendors', '/bank-accounts', '/bank-documents', '/vehicles', '/lists', '/list-entries', '/freight-contracts', '/change-requests', '/vendor-requests', '/approvals', '/imports', '/import-batches', '/company', '/hsn-codes', '/charges', '/tally-ledgers', '/gst-ledgers', '/stock-items', '/materials', '/shapes', '/grades', '/grade-equivalents', '/products', '/requisitions', '/purchase-orders', '/purchase-settings', '/purchase', '/grns', '/grn-documents', '/racks', '/stock', '/opening-stock', '/qc', '/vendor-returns', '/mtc', '/mtc-files', '/grn-reversals', '/purchase-bills', '/purchase-bill-amendments', '/transporter-bills', '/debit-notes', '/payables', '/tally', '/sales', '/prospects', '/enquiries', '/enquiry-documents', '/follow-ups', '/quotations', '/sales-orders', '/rfqs', '/sales-settings', '/cutting', '/challans', '/invoices', '/credit-notes', '/receipts', '/month-close', '/receipt-allocations', '/receivables', '/payments', '/money', '/stock-adjustments', '/stock-control', '/rack-moves', '/stock-counts', '/stock-report', '/complaints', '/complaint-returns', '/job-work', '/job-work-lines', '/job-work-challans', '/scrap', '/reports', '/collections', '/reminders', '/promises', '/pdc-cheques', '/interest-claims', '/writeoffs'];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // A page opened or refreshed in the browser (it asks for HTML) gets the app itself; data requests and
  // file downloads (a path ending in .xlsx, .pdf …) go to the server.
  server: {
    // The DEMO preview in Codespaces is opened on the codespace's own address (.devcontainer/demo-env.sh);
    // Vite refuses unknown addresses unless they are named here. `vite preview` uses the same settings.
    allowedHosts: process.env.ERP_WEB_ALLOWED_HOSTS?.split(',').filter(Boolean),
    proxy: Object.fromEntries(
      apiPaths.map((p) => [p, { target: server, bypass: (req: { url?: string; headers: { accept?: string } }) => (req.headers.accept?.includes('text/html') && !/\.[a-z0-9]+$/i.test((req.url ?? '').split('?')[0]!) ? '/index.html' : undefined) }]),
    ),
  },
  test: { environment: 'happy-dom' },
});
