import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('foundation page', () => {
  it('shows the title and the /health result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: 'ok', database: 'reachable' }, 200)));
    render(<App />);

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('SUMAN ERP — foundation');
    expect(await screen.findByText('Server: ok')).toBeDefined();
    expect(screen.getByText('Database: reachable')).toBeDefined();
  });

  it('shows "unreachable" when the server says the database is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: 'ok', database: 'unreachable' }, 503)));
    render(<App />);

    expect(await screen.findByText('Database: unreachable')).toBeDefined();
  });

  it('says so when the server itself does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Failed to fetch'); }));
    render(<App />);

    expect(await screen.findByText('Server: not reachable (Failed to fetch)')).toBeDefined();
  });
});
