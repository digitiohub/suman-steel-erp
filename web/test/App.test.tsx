import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

// No animations here: one cut short by the next test is an unhandled error in the test browser, and fails the run.
MotionGlobalConfig.skipAnimations = true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.pushState(null, '', '/');
});

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A fake server: a map of "METHOD /path" to a reply. */
function fakeServer(replies: Record<string, { status: number; body: unknown }>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${input}`;
      calls.push(key);
      const reply = replies[key];
      if (!reply) return jsonResponse({ error: `no fake reply for ${key}` }, 500);
      return jsonResponse(reply.body, reply.status);
    }),
  );
  return calls;
}

const loggedOut = { 'GET /auth/me': { status: 401, body: { error: 'Please log in.', code: 'login_required' } } };

describe('Screens', () => {
  it('Login — the login screen is shown when nobody is logged in', async () => {
    fakeServer(loggedOut);
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeDefined();
    expect(screen.getByLabelText('Email or user name')).toBeDefined();
    expect(screen.getByLabelText('Password')).toBeDefined();
  });

  it('Login — a refused outside-office login shows the message for the screen', async () => {
    fakeServer({
      ...loggedOut,
      'POST /auth/login': { status: 403, body: { error: 'You can log in only from the office. Contact the Owner.', code: 'outside_office' } },
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'Log in' });
    fireEvent.change(screen.getByLabelText('Email or user name'), { target: { value: 'ravi' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'something-long-enough' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await screen.findByRole('alert')).textContent).toBe('You can log in only from the office. Contact the Owner.');
  });

  it('Login — after the password, the 2-step code screen follows', async () => {
    fakeServer({
      'GET /auth/me': {
        status: 200,
        body: { user: { id: 1, fullName: 'Demo Sales', email: 's@example.test', username: null, roles: ['sales'], isOwner: false, permissions: [] }, totpSetUp: true, totpVerified: false, twoStepLogin: true },
      },
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Enter your 2-step code' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Lost your phone/ }));
    expect(await screen.findByRole('heading', { name: 'Use a recovery code' })).toBeDefined();
  });

  it('2-step switch — when the server has 2-step off, the password alone opens the screens', async () => {
    fakeServer({
      'GET /auth/me': {
        status: 200,
        body: { user: { id: 1, fullName: 'Demo Owner', email: 'o@example.test', username: null, roles: ['owner'], isOwner: true, permissions: [] }, totpSetUp: false, totpVerified: false, twoStepLogin: false },
      },
      'GET /health': { status: 200, body: { status: 'ok', database: 'reachable' } },
    });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Users & roles' })).toBeDefined();
  });

  it('Set password — the set-up link screen greets the person by name', async () => {
    window.history.pushState(null, '', '/setup/abc123');
    fakeServer({ 'GET /auth/setup/abc123': { status: 200, body: { fullName: 'Demo Cutting', loginName: 'cutting1' } } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Choose your password' })).toBeDefined();
    expect((await screen.findByText('Demo Cutting')).textContent).toBe('Demo Cutting');
  });

  it('Shell — a logged-in Owner sees the side menu with Users & roles; Sales does not', async () => {
    const me = (roles: string[], isOwner: boolean, permissions: string[]) => ({
      status: 200,
      body: { user: { id: 1, fullName: 'Demo Person', email: 'p@example.test', username: null, roles, isOwner, permissions }, totpSetUp: true, totpVerified: true, twoStepLogin: true },
    });
    fakeServer({ 'GET /auth/me': me(['owner'], true, []), 'GET /health': { status: 200, body: { status: 'ok', database: 'reachable' } } });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Users & roles' })).toBeDefined();
    cleanup();
    vi.unstubAllGlobals();

    fakeServer({ 'GET /auth/me': me(['sales'], false, ['customer.view']), 'GET /health': { status: 200, body: { status: 'ok', database: 'reachable' } } });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Change my password' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Users & roles' })).toBeNull();
  });
});

describe('DEMO banner', () => {
  it('DEMO-BANNER — a demo server shows the orange banner on the login screen, with no way to close it', async () => {
    fakeServer({ ...loggedOut, 'GET /health': { status: 200, body: { status: 'ok', database: 'reachable', demo: true } } });
    render(<App />);
    await screen.findByRole('heading', { name: 'Log in' });
    const banner = await screen.findByRole('note', { name: 'Demo server' });
    expect(banner.textContent).toBe('DEMO — never enter real customer, vendor or price data here');
    expect(banner.querySelector('button')).toBeNull();
  });

  it.each([
    ['a test or live server (demo: false)', { status: 200, body: { status: 'ok', database: 'reachable', demo: false } }],
    ['a server that does not answer', { status: 503, body: { status: 'ok', database: 'unreachable', demo: false } }],
  ])('DEMO-BANNER — %s never shows the banner', async (_name, health) => {
    fakeServer({ ...loggedOut, 'GET /health': health });
    render(<App />);
    await screen.findByRole('heading', { name: 'Log in' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('note', { name: 'Demo server' })).toBeNull();
    expect(screen.queryByText(/DEMO — never enter/)).toBeNull();
  });
});

describe('DEMO diagnostics', () => {
  const seen = { origin: 'https://localhost:5173', refererOrigin: 'https://x-5173.app.github.dev', secFetchSite: 'same-origin', host: 'x-5173.app.github.dev', forwardedHost: 'x-5173.app.github.dev', forwardedProto: 'https' };

  it('DEMO-DIAGNOSTICS — without logging in, the page shows what the server received and whether a save is accepted', async () => {
    window.history.pushState(null, '', '/demo/diagnostics');
    const calls = fakeServer({
      ...loggedOut,
      'POST /demo/diagnostics': { status: 200, body: { erpEnv: 'demo', appUrl: 'https://x-5173.app.github.dev', allowed: ['https://x-5173.app.github.dev'], ok: true, reason: 'the browser says the request comes from this same address (Sec-Fetch-Site: same-origin)', seen } },
    });
    render(<App />);
    expect((await screen.findByRole('status')).textContent).toBe('Saving from this page is accepted. Why: the browser says the request comes from this same address (Sec-Fetch-Site: same-origin).');
    const table = screen.getByRole('table', { name: 'What the server receives' });
    expect(table.textContent).toContain('Origin (as the server received it)https://localhost:5173');
    expect(table.textContent).toContain('X-Forwarded-Hostx-5173.app.github.dev');
    expect(table.textContent).toContain('Addresses this preview acceptshttps://x-5173.app.github.dev');
    expect(calls).toContain('POST /demo/diagnostics');
  });

  it('DEMO-DIAGNOSTICS — on any other server the page only says it exists on the DEMO preview', async () => {
    window.history.pushState(null, '', '/demo/diagnostics');
    fakeServer({ ...loggedOut, 'POST /demo/diagnostics': { status: 404, body: { error: 'Not found.' } } });
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toBe('This page exists only on the DEMO preview.');
    expect(screen.queryByRole('table')).toBeNull();
  });
});
