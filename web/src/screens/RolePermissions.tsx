// "What each role may do" — Owner only. The owner-approved table as a grid
// of ticks; the Owner column is fixed; every change is written to the
// security log by the server and applies on the next request.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { Card, Notice, Problem } from '../ui';

interface Grid {
  groups: { name: string; permissions: { key: string; description: string }[] }[];
  roles: { key: string; name: string; isOwner: boolean; permissions: string[] }[];
}

export function RolePermissionsScreen() {
  const [grid, setGrid] = useState<Grid | null>(null);
  const [draft, setDraft] = useState<Record<string, Set<string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const g = await api<Grid>('GET', '/roles/permissions');
      setGrid(g);
      setDraft(Object.fromEntries(g.roles.map((r) => [r.key, new Set(r.permissions)])));
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (!grid) return <Problem message={problem ?? 'Loading…'} />;

  const changedRoles = grid.roles.filter((r) => !r.isOwner && !sameSet(draft[r.key] ?? new Set(), new Set(r.permissions)));

  function toggle(roleKey: string, perm: string) {
    setDraft((d) => {
      const next = new Set(d[roleKey]);
      if (next.has(perm)) next.delete(perm);
      else next.add(perm);
      return { ...d, [roleKey]: next };
    });
  }

  async function save() {
    setProblem(null);
    setNotice(null);
    try {
      for (const r of changedRoles) {
        await api('PUT', `/roles/${r.key}/permissions`, { permissions: [...(draft[r.key] ?? [])] });
      }
      setNotice(`Saved for ${changedRoles.map((r) => r.name).join(', ')}. The change is in the security log and applies from the next request.`);
      await reload();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  return (
    <Card title="What each role may do" wide>
      <p className="small muted">
        A tick means people with that role may do it. Everything not ticked is refused by the server. Owners always have everything, so their column
        cannot be changed. Every change you save is recorded in the security log.
      </p>
      <Problem message={problem} />
      {notice ? <Notice>{notice}</Notice> : null}
      <div style={{ overflowX: 'auto' }}>
        <table className="grid">
          <thead>
            <tr>
              <th>Permission</th>
              {grid.roles.map((r) => (
                <th key={r.key} className="centre">
                  {r.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.groups.map((g) => (
              <GroupRows key={g.name} group={g} roles={grid.roles} draft={draft} onToggle={toggle} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ marginTop: '1rem' }}>
        <button className="primary" type="button" disabled={changedRoles.length === 0} onClick={save}>
          Save changes{changedRoles.length ? ` (${changedRoles.length} role${changedRoles.length === 1 ? '' : 's'})` : ''}
        </button>
        <button className="secondary" type="button" disabled={changedRoles.length === 0} onClick={reload}>
          Discard changes
        </button>
      </div>
    </Card>
  );
}

function GroupRows({
  group,
  roles,
  draft,
  onToggle,
}: {
  group: Grid['groups'][number];
  roles: Grid['roles'];
  draft: Record<string, Set<string>>;
  onToggle: (roleKey: string, perm: string) => void;
}) {
  return (
    <>
      <tr className="group-row">
        <td colSpan={roles.length + 1}>{group.name}</td>
      </tr>
      {group.permissions.map((p) => (
        <tr key={p.key}>
          <td>
            <div>{p.description}</div>
            <div className="muted small">
              <code>{p.key}</code>
            </div>
          </td>
          {roles.map((r) => (
            <td key={r.key} className="centre">
              <input
                type="checkbox"
                aria-label={`${r.name}: ${p.description}`}
                checked={r.isOwner || (draft[r.key]?.has(p.key) ?? false)}
                disabled={r.isOwner}
                onChange={() => onToggle(r.key, p.key)}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
