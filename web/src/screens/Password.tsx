import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { Card, Centred, Field, Notice, Problem } from '../ui';

const PASSWORD_HINT = 'At least 8 characters; 12 or more is better. Not a common password, and not your name or "suman".';

/** Opened from the single-use link the Owner gives a new user (or the first Owner's own link). */
export function SetPasswordScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [who, setWho] = useState<{ fullName: string; loginName: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ fullName: string; loginName: string }>('GET', `/auth/setup/${token}`)
      .then(setWho)
      .catch((err) => setProblem(err instanceof ApiError ? err.message : 'Something went wrong.'));
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== again) {
      setProblem('The two passwords are not the same.');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await api('POST', `/auth/setup/${token}`, { password });
      onDone();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Centred>
      <Card title="Choose your password">
        {who ? (
          <form onSubmit={submit}>
            <p>
              Welcome, <strong>{who.fullName}</strong>. Your login name is <strong>{who.loginName}</strong>. Choose a password that only you know; nobody else will
              ever set it for you.
            </p>
            <Field label="New password" hint={PASSWORD_HINT}>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required autoFocus />
            </Field>
            <Field label="The same password again">
              <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
            </Field>
            <Problem message={problem} />
            <button className="primary" type="submit" disabled={busy}>
              Save and continue
            </button>
          </form>
        ) : (
          <Problem message={problem ?? 'Checking the link…'} />
        )}
      </Card>
    </Centred>
  );
}

/** Own password, from the menu. Needs the current password and a 2-step code. */
export function ChangePasswordScreen({ twoStepLogin }: { twoStepLogin: boolean }) {
  const [currentPassword, setCurrent] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNew] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== again) {
      setProblem('The two new passwords are not the same.');
      return;
    }
    setBusy(true);
    setProblem(null);
    setDone(false);
    try {
      await api('POST', '/auth/password/change', { currentPassword, code: code || undefined, newPassword });
      setDone(true);
      setCurrent('');
      setCode('');
      setNew('');
      setAgain('');
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Change my password">
      <form onSubmit={submit}>
        <Field label="Current password">
          <input type="password" value={currentPassword} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        </Field>
        {twoStepLogin ? (
          <Field label="2-step code from your app">
            <input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required />
          </Field>
        ) : null}
        <Field label="New password" hint={PASSWORD_HINT}>
          <input type="password" value={newPassword} onChange={(e) => setNew(e.target.value)} autoComplete="new-password" required />
        </Field>
        <Field label="The new password again">
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
        </Field>
        <Problem message={problem} />
        {done ? <Notice>Your password is changed. Any other place you were logged in has been logged out.</Notice> : null}
        <button className="primary" type="submit" disabled={busy}>
          Change password
        </button>
      </form>
    </Card>
  );
}
