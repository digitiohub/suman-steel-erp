// Session limits (Owner only): idle minutes and the absolute limit.

import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { Card, Field, Notice, Problem } from '../ui';

interface Limits {
  idleMinutes: number;
  absoluteHours: number;
  limits: { idleMinutes: { min: number; max: number; default: number }; absoluteHours: { min: number; max: number; default: number } };
}

export function SessionLimitsScreen() {
  const [limits, setLimits] = useState<Limits | null>(null);
  const [idle, setIdle] = useState('');
  const [absolute, setAbsolute] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    api<Limits>('GET', '/settings/session-limits')
      .then((l) => {
        if (!live) return;
        setLimits(l);
        setIdle(String(l.idleMinutes));
        setAbsolute(String(l.absoluteHours));
      })
      .catch((err) => live && setProblem(err instanceof ApiError ? err.message : 'Something went wrong.'));
    return () => {
      live = false;
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setProblem(null);
    setNotice(null);
    try {
      await api('PUT', '/settings/session-limits', { idleMinutes: Number(idle), absoluteHours: Number(absolute) });
      setNotice('Saved. The new limits apply to everyone from their next request, and the change is in the security log.');
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  if (!limits) return <Problem message={problem ?? 'Loading…'} />;

  return (
    <Card title="Session limits">
      <p className="small muted">How long a person stays logged in. Both limits apply to everyone, including Owners.</p>
      <form onSubmit={submit}>
        <Field label="Log out after this many minutes without activity" hint={`${limits.limits.idleMinutes.min} to ${limits.limits.idleMinutes.max}; usual ${limits.limits.idleMinutes.default}`}>
          <input type="number" min={limits.limits.idleMinutes.min} max={limits.limits.idleMinutes.max} value={idle} onChange={(e) => setIdle(e.target.value)} required />
        </Field>
        <Field label="Log out after this many hours, whatever the activity" hint={`${limits.limits.absoluteHours.min} to ${limits.limits.absoluteHours.max}; usual ${limits.limits.absoluteHours.default}`}>
          <input type="number" min={limits.limits.absoluteHours.min} max={limits.limits.absoluteHours.max} value={absolute} onChange={(e) => setAbsolute(e.target.value)} required />
        </Field>
        <Problem message={problem} />
        {notice ? <Notice>{notice}</Notice> : null}
        <button className="primary" type="submit">
          Save
        </button>
      </form>
    </Card>
  );
}
