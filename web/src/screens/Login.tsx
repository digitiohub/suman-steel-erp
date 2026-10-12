import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { Card, Centred, Field, Problem } from '../ui';

export function LoginScreen({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api('POST', '/auth/login', { login, password });
      onLoggedIn();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Centred>
      <Card title="Log in">
        <form onSubmit={submit}>
          <Field label="Email or user name">
            <input type="text" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" required autoFocus />
          </Field>
          <Field label="Password">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </Field>
          <Problem message={problem} />
          <button className="primary" type="submit" disabled={busy}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </form>
        <p className="muted small" style={{ marginTop: '1rem' }}>
          After your password you will enter the code from your authenticator app. No password? Ask the Owner for a set-up link.
        </p>
      </Card>
    </Centred>
  );
}
