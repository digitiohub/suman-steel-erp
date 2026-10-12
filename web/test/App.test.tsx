import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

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
        body: { user: { id: 1, fullName: 'Demo Sales', email: 's@example.test', username: null, roles: ['sales'], isOwner: false, permissions: [] }, totpSetUp: true, totpVerified: false },
      },
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Enter your 2-step code' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Lost your phone/ }));
    expect(await screen.findByRole('heading', { name: 'Use a recovery code' })).toBeDefined();
  });

  it('Set password — the set-up link screen greets the person by name', async () => {
    window.history.pushState(null, '', '/setup/abc123');
    fakeServer({ 'GET /auth/setup/abc123': { status: 200, body: { fullName: 'Demo Cutting', loginName: 'cutting1' } } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Choose your password' })).toBeDefined();
    expect((await screen.findByText('Demo Cutting')).textContent).toBe('Demo Cutting');
  });

  it('Shell — a logged-in Owner sees the dark side menu with Users & roles; Sales does not', async () => {
    const me = (roles: string[], isOwner: boolean, permissions: string[]) => ({
      status: 200,
      body: { user: { id: 1, fullName: 'Demo Person', email: 'p@example.test', username: null, roles, isOwner, permissions }, totpSetUp: true, totpVerified: true },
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
