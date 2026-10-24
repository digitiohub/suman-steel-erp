// Users & roles — Owner only. Users are added with a set-up link, given
// roles, disabled with a reason (never deleted), and may have their 2-step
// verification reset. Also the office-only login setting and exceptions.

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { Card, Field, Notice, Problem } from '../ui';

interface UserRow {
  id: number;
  fullName: string;
  email: string | null;
  username: string | null;
  roles: string[];
  isOwner: boolean;
  isActive: boolean;
  disabledReason: string | null;
  hasPassword: boolean;
  totpSetUp: boolean;
  lockedUntil: string | null;
  loginAnywhere: boolean;
  loginAnywhereReason: string | null;
  loginAnywhereUntil: string | null;
  lastLoginAt: string | null;
}

interface Role {
  key: string;
  name: string;
  isOwner: boolean;
}

interface OfficeLogin {
  enabled: boolean;
  ranges: string[];
}

function message(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong.';
}

/** Date and time in the office's time zone, e.g. "12 Oct 2026, 09:41". */
function officeTime(iso: string | null): string {
  if (!iso) return 'Never';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

export function UsersRolesScreen({ myId }: { myId: number }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [office, setOffice] = useState<OfficeLogin>({ enabled: false, ranges: [] });
  const [problem, setProblem] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);

  const reload = useCallback(async () => {
    try {
      const [u, r, o] = await Promise.all([
        api<{ users: UserRow[] }>('GET', '/users'),
        api<{ roles: Role[] }>('GET', '/roles'),
        api<OfficeLogin>('GET', '/settings/office-login'),
      ]);
      setUsers(u.users);
      setRoles(r.roles);
      setOffice(o);
      setProblem(null);
    } catch (err) {
      setProblem(message(err));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const roleName = (key: string) => roles.find((r) => r.key === key)?.name ?? key;
  const selectedUser = users.find((u) => u.id === selected) ?? null;

  return (
    <>
      <Problem message={problem} />
      <Card title="Users" wide>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Login</th>
              <th>Roles</th>
              <th>Status</th>
              <th>Last login</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.fullName}
                  {u.id === myId ? <span className="muted small"> (you)</span> : null}
                </td>
                <td>
                  {u.email ? <div>{u.email}</div> : null}
                  {u.username ? <div className="muted small">user name: {u.username}</div> : null}
                </td>
                <td>
                  {u.roles.map((r) => (
                    <span className="tag" key={r}>
                      {roleName(r)}
                    </span>
                  ))}
                </td>
                <td>
                  {!u.isActive ? <span className="tag off">Disabled: {u.disabledReason}</span> : null}
                  {u.isActive && !u.hasPassword ? <span className="tag warn">Waiting for set-up</span> : null}
                  {u.isActive && u.hasPassword && !u.totpSetUp ? <span className="tag warn">2-step not set up</span> : null}
                  {u.isActive && u.hasPassword && u.totpSetUp ? <span className="tag">Active</span> : null}
                  {u.lockedUntil && new Date(u.lockedUntil) > new Date() ? <span className="tag off">Locked</span> : null}
                  {u.loginAnywhere ? <span className="tag warn">May log in from anywhere{u.loginAnywhereUntil ? ` until ${u.loginAnywhereUntil}` : ''}</span> : null}
                </td>
                <td className="small">{officeTime(u.lastLoginAt)}</td>
                <td>
                  <button className="secondary" type="button" onClick={() => setSelected(u.id === selected ? null : u.id)}>
                    {u.id === selected ? 'Close' : 'Manage'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {selectedUser ? <ManageUser key={selectedUser.id} user={selectedUser} roles={roles} myId={myId} onChanged={reload} /> : null}

      <AddUser roles={roles} onAdded={reload} />
      <OfficeLoginCard office={office} onChanged={reload} />
    </>
  );
}

function AddUser({ roles, onAdded }: { roles: Role[]; onAdded: () => Promise<void> }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [link, setLink] = useState<{ setupUrl: string; expiresAt: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setProblem(null);
    try {
      const result = await api<{ setupUrl: string; expiresAt: string }>('POST', '/users', { fullName, email: email || undefined, username: username || undefined, roles: picked });
      setLink(result);
      setFullName('');
      setEmail('');
      setUsername('');
      setPicked([]);
      await onAdded();
    } catch (err) {
      setProblem(message(err));
    }
  }

  return (
    <Card title="Add a user" wide>
      <form onSubmit={submit}>
        <div className="row">
          <Field label="Full name">
            <input type="text" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          </Field>
          <Field label="User name" hint='Letters, digits and dots, e.g. "ravi" or "cutting1"'>
            <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} />
          </Field>
          <Field label="Email" hint="Optional, except for an Owner">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        </div>
        <p className="small muted">The person logs in with either. Give at least one.</p>
        <p className="field-label">Roles</p>
        <RoleChecks roles={roles} picked={picked} onChange={setPicked} />
        <Problem message={problem} />
        <button className="primary" type="submit">
          Add user and make a set-up link
        </button>
      </form>
      {link ? (
        <div style={{ marginTop: '1rem' }}>
          <Notice>User added. Give this link to the person yourself; it works once and expires in 24 hours.</Notice>
          <p className="secret">{link.setupUrl}</p>
          <p className="small muted">They open it, choose their own password and set up 2-step verification on their phone. Nobody else sees their password.</p>
        </div>
      ) : null}
    </Card>
  );
}

function RoleChecks({ roles, picked, onChange }: { roles: Role[]; picked: string[]; onChange: (keys: string[]) => void }) {
  return (
    <div className="checks">
      {roles.map((r) => (
        <label key={r.key}>
          <input
            type="checkbox"
            checked={picked.includes(r.key)}
            onChange={(e) => onChange(e.target.checked ? [...picked, r.key] : picked.filter((k) => k !== r.key))}
          />
          {r.name}
        </label>
      ))}
    </div>
  );
}

function ManageUser({ user, roles, myId, onChanged }: { user: UserRow; roles: Role[]; myId: number; onChanged: () => Promise<void> }) {
  const [picked, setPicked] = useState<string[]>(user.roles);
  const [reason, setReason] = useState('');
  const [ownerCode, setOwnerCode] = useState('');
  const [anywhereReason, setAnywhereReason] = useState(user.loginAnywhereReason ?? '');
  const [anywhereUntil, setAnywhereUntil] = useState(user.loginAnywhereUntil ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setPicked(user.roles);
    setAnywhereReason(user.loginAnywhereReason ?? '');
    setAnywhereUntil(user.loginAnywhereUntil ?? '');
    setProblem(null);
    setNotice(null);
  }, [user]);

  async function run(action: () => Promise<unknown>, done: string) {
    setProblem(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await onChanged();
    } catch (err) {
      setProblem(message(err));
    }
  }

  return (
    <Card title={`Manage ${user.fullName}`} wide>
      <Problem message={problem} />
      {notice ? <Notice>{notice}</Notice> : null}

      <h3>Roles</h3>
      <RoleChecks roles={roles} picked={picked} onChange={setPicked} />
      <button className="primary" type="button" onClick={() => run(() => api('PUT', `/users/${user.id}/roles`, { roles: picked }), 'Roles saved.')}>
        Save roles
      </button>

      {!user.hasPassword && user.isActive ? (
        <>
          <h3 style={{ marginTop: '1.5rem' }}>Set-up link</h3>
          <p className="small muted">This person has not set a password yet. If their link has expired, make a new one.</p>
          <button
            className="secondary"
            type="button"
            onClick={() =>
              run(async () => {
                const r = await api<{ setupUrl: string }>('POST', `/users/${user.id}/setup-link`);
                setNotice(`New link (works once, 24 hours): ${r.setupUrl}`);
              }, '')
            }
          >
            Make a new set-up link
          </button>
        </>
      ) : null}

      <h3 style={{ marginTop: '1.5rem' }}>2-step verification</h3>
      <p className="small muted">If this person has lost their phone, reset their 2-step verification. They will set it up again at their next login. Enter your own current code to confirm.</p>
      <div className="row">
        <input type="text" inputMode="numeric" placeholder="Your 6-digit code" value={ownerCode} onChange={(e) => setOwnerCode(e.target.value)} />
        <button className="danger" type="button" disabled={!ownerCode} onClick={() => run(() => api('POST', `/users/${user.id}/totp-reset`, { ownerCode }), '2-step verification reset. They set it up again at their next login.')}>
          Reset 2-step verification
        </button>
      </div>

      {!user.isOwner ? (
        <>
          <h3 style={{ marginTop: '1.5rem' }}>Login from outside the office</h3>
          {user.loginAnywhere ? (
            <p className="small">
              Allowed{user.loginAnywhereUntil ? ` until ${user.loginAnywhereUntil}` : ''}: {user.loginAnywhereReason}
            </p>
          ) : (
            <p className="small muted">Not allowed. While office-only login is on, this person can log in only from the office.</p>
          )}
          <div className="row">
            <Field label="Reason">
              <input type="text" value={anywhereReason} onChange={(e) => setAnywhereReason(e.target.value)} placeholder="For example: travelling to customers in Pune" />
            </Field>
            <Field label="Until (optional)">
              <input type="date" value={anywhereUntil} onChange={(e) => setAnywhereUntil(e.target.value)} />
            </Field>
          </div>
          <div className="row">
            <button
              className="primary"
              type="button"
              onClick={() => run(() => api('PUT', `/users/${user.id}/login-anywhere`, { allowed: true, reason: anywhereReason, until: anywhereUntil || null }), 'Login from anywhere allowed; recorded in the security log.')}
            >
              Allow login from anywhere
            </button>
            {user.loginAnywhere ? (
              <button className="secondary" type="button" onClick={() => run(() => api('PUT', `/users/${user.id}/login-anywhere`, { allowed: false }), 'Back to office-only.')}>
                Remove the exception
              </button>
            ) : null}
          </div>
        </>
      ) : null}

      {user.isActive && user.id !== myId ? (
        <>
          <h3 style={{ marginTop: '1.5rem' }}>Disable this user</h3>
          <p className="small muted">Takes effect at once: they are logged out everywhere and cannot log in again. Users are never deleted.</p>
          <div className="row">
            <input type="text" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} style={{ minWidth: 280 }} />
            <button className="danger" type="button" disabled={!reason.trim()} onClick={() => run(() => api('POST', `/users/${user.id}/disable`, { reason }), 'User disabled.')}>
              Disable user
            </button>
          </div>
        </>
      ) : null}
      {user.id === myId ? <p className="small muted" style={{ marginTop: '1.5rem' }}>You cannot disable yourself.</p> : null}
    </Card>
  );
}

function OfficeLoginCard({ office, onChanged }: { office: OfficeLogin; onChanged: () => Promise<void> }) {
  const [enabled, setEnabled] = useState(office.enabled);
  const [ranges, setRanges] = useState<string[]>(office.ranges);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(office.enabled);
    setRanges(office.ranges);
  }, [office]);

  async function save() {
    setProblem(null);
    setNotice(null);
    try {
      await api('PUT', '/settings/office-login', { enabled, ranges });
      setNotice('Saved.');
      await onChanged();
    } catch (err) {
      setProblem(message(err));
    }
  }

  return (
    <Card title="Office-only login" wide>
      <p className="small muted">
        When this is on, everyone except Owners can log in only from these internet addresses. Owners can log in from anywhere, always with 2-step
        verification. Ask your internet provider for the office's fixed address if you do not know it. While it is on, the list can never be empty.
      </p>
      <div className="row" style={{ marginBottom: '0.25rem' }}>
        <button type="button" role="switch" aria-checked={enabled} className={enabled ? 'switch on' : 'switch'} onClick={() => setEnabled(!enabled)}>
          <span className="switch-knob" />
        </button>
        <span className="switch-label">Office-only login: {enabled ? 'On' : 'Off'}</span>
      </div>
      <p className="small muted" style={{ marginBottom: '1rem' }}>
        {enabled ? 'Staff can log in only from the addresses below. Owners and people with an exception can log in from anywhere.' : 'Anyone with a login can log in from anywhere. Add the office address, then switch on.'}
      </p>
      <ul className="addresses" style={{ listStyle: 'none', padding: 0, maxWidth: 420 }}>
        {ranges.map((r) => (
          <li key={r}>
            <span>{r}</span>
            <button className="link-button" type="button" onClick={() => setRanges(ranges.filter((x) => x !== r))}>
              Remove
            </button>
          </li>
        ))}
        {ranges.length === 0 ? <li className="muted">No addresses yet.</li> : null}
      </ul>
      <div className="row" style={{ marginTop: '0.75rem' }}>
        <input type="text" placeholder="For example 203.0.113.7 or 203.0.113.0/24" value={draft} onChange={(e) => setDraft(e.target.value)} style={{ minWidth: 300 }} />
        <button
          className="secondary"
          type="button"
          onClick={() => {
            if (draft.trim() && !ranges.includes(draft.trim())) setRanges([...ranges, draft.trim()]);
            setDraft('');
          }}
        >
          Add address
        </button>
        <button className="primary" type="button" onClick={save}>
          Save
        </button>
      </div>
      <Problem message={problem} />
      {notice ? <Notice>{notice}</Notice> : null}
    </Card>
  );
}
