import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// In development the page is served by Vite and the server's routes are passed on.
const server = process.env.ERP_API_URL ?? 'http://127.0.0.1:3000';
const apiPaths = ['/health', '/auth', '/users', '/roles', '/settings', '/security-log', '/alerts', '/activity-log', '/numbering', '/financial-years', '/parties', '/customers', '/vendors', '/bank-accounts', '/freight-contracts', '/change-requests', '/approvals', '/imports', '/import-batches'];

export default defineConfig({
  plugins: [react()],
  // A page opened or refreshed in the browser (it asks for HTML) gets the app itself; data requests go to the server.
  server: {
    proxy: Object.fromEntries(
      apiPaths.map((p) => [p, { target: server, bypass: (req: { headers: { accept?: string } }) => (req.headers.accept?.includes('text/html') ? '/index.html' : undefined) }]),
    ),
  },
  test: { environment: 'happy-dom' },
});
