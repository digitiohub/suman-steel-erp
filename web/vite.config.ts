import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// In development the page is served by Vite and the server's routes are passed on.
const server = 'http://127.0.0.1:3000';
const apiPaths = ['/health', '/auth', '/users', '/roles', '/settings', '/security-log', '/alerts', '/activity-log', '/numbering', '/financial-years'];

export default defineConfig({
  plugins: [react()],
  server: { proxy: Object.fromEntries(apiPaths.map((p) => [p, server])) },
  test: { environment: 'happy-dom' },
});
