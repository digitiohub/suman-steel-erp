// Lists (Administration, owner 25 Oct 2026): customer categories, contact
// designations and vendor types. An Owner or the Accounts head adds, renames or
// deactivates an entry; an entry is never deleted, and records that carry a
// deactivated entry keep it. Every change is in the activity log.

import { useState } from 'react';
import { api, ApiError, message } from '../api';
import { ActButton, Badge, ReasonAction } from '../masters/kit';
import { useLists, type ListEntry, type ListsReply } from '../masters/lists';
import { Card, Notice, Problem } from '../ui';

export function ListsScreen() {
  const { data, reload } = useLists();
  const [notice, setNotice] = useState<string | null>(null);
  if (!data) return <Problem message="Loading…" />;
  const done = (text: string) => async () => {
    setNotice(text);
    await reload();
  };
  return (
    <>
      <p className="muted">
        These lists fill the pickers on the customer, contact, vendor and enquiry forms and the import. An entry is never deleted: deactivate it, and it is no longer offered — the records that already carry it keep it.
        Every change is in the activity log.
      </p>
      {notice ? <Notice>{notice}</Notice> : null}
      {data.lists.map((l) => (
        <Card key={l.key} title={`${l.title} (${l.entries.filter((e) => e.isActive).length})`} wide>
          <table className="lists-table" aria-label={l.title}>
            <thead>
              <tr>
                <th>Name</th>
                {l.key === 'vendor_type' ? <th>May be used for</th> : null}
                <th>Used by</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {l.entries.map((e) => (
                <EntryRow key={e.id} e={e} data={data} onDone={done} />
              ))}
            </tbody>
          </table>
          <AddEntry list={l.key} one={l.one} uses={data.uses} onDone={done} />
        </Card>
      ))}
    </>
  );
}

function usesText(data: ListsReply, uses: string[]): string {
  return uses.map((u) => data.uses.find((x) => x.key === u)?.label ?? u).join(', ');
}

function EntryRow({ e, data, onDone }: { e: ListEntry; data: ListsReply; onDone: (text: string) => () => Promise<void> }) {
  const [editingUses, setEditingUses] = useState(false);
  return (
    <tr className={e.isActive ? '' : 'greyed'}>
      <td>
        <strong>{e.name}</strong>
        {e.systemKey === 'transporter' ? <div className="small muted">Runs the Transporters list, freight contracts and vehicles</div> : null}
      </td>
      {e.list === 'vendor_type' ? (
        <td className="small">
          {editingUses ? (
            <UsesEditor
              e={e}
              data={data}
              onCancel={() => setEditingUses(false)}
              onSaved={async () => {
                setEditingUses(false);
                await onDone(`Uses of “${e.name}” saved.`)();
              }}
            />
          ) : (
            usesText(data, e.uses)
          )}
        </td>
      ) : null}
      <td className="small">{e.usedBy === 1 ? '1 record' : `${e.usedBy} records`}</td>
      <td>
        {e.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off" title={e.statusReason ?? undefined}>Inactive</Badge>}
        {!e.isActive && e.statusReason ? <div className="small muted">{e.statusReason}</div> : null}
      </td>
      <td>
        <span className="row">
          <ReasonAction label="Rename" confirmLabel="Save name" placeholder="New name" onConfirm={(name) => api('PUT', `/list-entries/${e.id}`, { name, uses: e.uses }).then(onDone(`Renamed to “${name}”.`))} />
          {e.list === 'vendor_type' && !editingUses ? (
            <button type="button" className="secondary" onClick={() => setEditingUses(true)}>
              Change uses
            </button>
          ) : null}
          {e.systemKey === 'transporter' ? null : e.isActive ? (
            <ReasonAction label="Deactivate" placeholder="Why? e.g. merged into another entry" onConfirm={(reason) => api('POST', `/list-entries/${e.id}/deactivate`, { reason }).then(onDone(`“${e.name}” deactivated.`))} />
          ) : (
            <ActButton label="Make active" run={() => api('POST', `/list-entries/${e.id}/activate`, {}).then(onDone(`“${e.name}” is active again.`))} />
          )}
        </span>
      </td>
    </tr>
  );
}

function UsesPicker({ uses, value, onChange, name }: { uses: ListsReply['uses']; value: string[]; onChange: (v: string[]) => void; name: string }) {
  return (
    <span className="checks" role="group" aria-label={name}>
      {uses.map((u) => (
        <label key={u.key}>
          <input type="checkbox" checked={value.includes(u.key)} onChange={(ev) => onChange(ev.target.checked ? [...value, u.key] : value.filter((x) => x !== u.key))} /> {u.label}
        </label>
      ))}
    </span>
  );
}

function UsesEditor({ e, data, onSaved, onCancel }: { e: ListEntry; data: ListsReply; onSaved: () => Promise<void>; onCancel: () => void }) {
  const [uses, setUses] = useState(e.uses);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="add-box">
      <UsesPicker uses={data.uses} value={uses} onChange={setUses} name={`Uses of ${e.name}`} />
      {problem ? <span className="field-error">{problem}</span> : null}
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={uses.length === 0}
          onClick={async () => {
            try {
              await api('PUT', `/list-entries/${e.id}`, { name: e.name, uses });
              await onSaved();
            } catch (err) {
              setProblem(err instanceof ApiError && Object.keys(err.fields).length ? Object.values(err.fields).join(' ') : message(err));
            }
          }}
        >
          Save uses
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function AddEntry({ list, one, uses, onDone }: { list: string; one: string; uses: ListsReply['uses']; onDone: (text: string) => () => Promise<void> }) {
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const isType = list === 'vendor_type';
  return (
    <div className="add-box list-add">
      <label className="field">
        <span className="field-label">New {one}</span>
        <input type="text" aria-label={`New ${one}`} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {isType ? <UsesPicker uses={uses} value={chosen} onChange={setChosen} name={`Uses of the new ${one}`} /> : null}
      {problem ? (
        <p className="field-error" role="alert">
          {problem}
        </p>
      ) : null}
      <button
        type="button"
        className="primary"
        disabled={!name.trim() || (isType && chosen.length === 0)}
        onClick={async () => {
          setProblem(null);
          try {
            await api('POST', `/lists/${list}`, { name, uses: chosen });
            setName('');
            setChosen([]);
            await onDone(`“${name.trim()}” added.`)();
          } catch (err) {
            setProblem(err instanceof ApiError && Object.keys(err.fields).length ? Object.values(err.fields).join(' ') : message(err));
          }
        }}
      >
        Add {one}
      </button>
    </div>
  );
}
