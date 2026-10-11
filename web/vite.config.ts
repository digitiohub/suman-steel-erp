import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // In development the page is served by Vite and /health is passed on to the server.
  server: { proxy: { '/health': 'http://127.0.0.1:3000' } },
  test: { environment: 'happy-dom' },
});
