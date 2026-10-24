// Customers and vendors alike (owner, 24 Oct 2026):
//   PartyPicker   — offers only active parties; typing an old name or code shows
//                   one greyed line pointing to the party that replaced it
//   ReplaceAction — "Replaced by → new code", with a reason (2A-REPL); only an
//                   Owner or the Accounts head, others see it disabled
//   ReplaceLinks  — "Replaced by C-00078" / "Replaces C-00012" on both records
//   CorrectGstin  — a GSTIN typed wrongly, corrected before first use (2A-REPL)
//   SimilarNames  — a similar name is a warning, never a refusal (C06, V04)

import { useEffect, useRef, useState } from 'react';
import { api, ApiError, message } from '../api';
import { navigate } from '../router';
import { gstinLooksRight } from './kit';

type Kind = 'customer' | 'vendor';

export interface PartyRef {
  id: number;
  code: string;
  legalName: string;
}

interface ReplacedHint extends PartyRef {
  status: string;
  replacedBy: (PartyRef & { status: string }) | null;
}

const path = (kind: Kind, id: number) => `/${kind}s/${id}`;

function go(e: React.MouseEvent, to: string) {
  e.preventDefault();
  navigate(to);
}

/** A search box that offers active parties only (pickers never show inactive or blocked ones). */
export function PartyPicker({
  kind,
  label,
  value,
  onChange,
  type,
  exceptId,
}: {
  kind: Kind;
  label: string;
  value: PartyRef | null;
  onChange: (p: PartyRef | null) => void;
  type?: string;
  exceptId?: number;
}) {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<{ rows: PartyRef[]; replaced: ReplacedHint[] } | null>(null);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = typed.trim();
    if (q.length < 2) {
      setFound(null);
      return;
    }
    let live = true;
    const h = setTimeout(() => {
      const p = new URLSearchParams({ forPicker: 'true', q, pageSize: '8' });
      if (type) p.set('type', type);
      api<Record<string, unknown>>('GET', `/${kind}s?${p}`)
        .then((r) => {
          if (!live) return;
          const rows = ((r[`${kind}s`] as PartyRef[]) ?? []).filter((x) => x.id !== exceptId);
          setFound({ rows, replaced: ((r.replaced as ReplacedHint[]) ?? []).filter((x) => x.id !== exceptId) });
        })
        .catch(() => live && setFound(null));
    }, 200);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [typed, kind, type, exceptId]);

  function pick(p: PartyRef) {
    onChange({ id: p.id, code: p.code, legalName: p.legalName });
    setTyped('');
    setFound(null);
  }

  if (value)
    return (
      <div className="field">
        <span className="field-label">{label}</span>
        <div className="picked">
          <code>{value.code}</code> {value.legalName}{' '}
          <button type="button" className="link-button" onClick={() => (onChange(null), setTimeout(() => box.current?.focus(), 0))}>
            Change
          </button>
        </div>
      </div>
    );

  return (
    <div className="field picker">
      <label>
        <span className="field-label">{label}</span>
        <input ref={box} type="search" aria-label={label} placeholder="Type a name or code" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      {found ? (
        <ul className="picker-list" role="listbox" aria-label={`${label}: matches`}>
          {found.rows.map((p) => (
            <li key={p.id}>
              <button type="button" role="option" aria-selected={false} onClick={() => pick(p)}>
                <code>{p.code}</code> {p.legalName}
              </button>
            </li>
          ))}
          {found.replaced.map((h) => (
            <li key={`r${h.id}`} className="greyed replaced-hint">
              <span>
                <code>{h.code}</code> {h.legalName} — {h.status}
                {h.replacedBy ? (
                  <>
                    , replaced by <code>{h.replacedBy.code}</code> {h.replacedBy.legalName}
                  </>
                ) : null}
              </span>
              {h.replacedBy && h.replacedBy.status === 'active' && h.replacedBy.id !== exceptId ? (
                <button type="button" className="secondary" onClick={() => pick(h.replacedBy!)}>
                  Pick {h.replacedBy.code}
                </button>
              ) : null}
            </li>
          ))}
          {found.rows.length === 0 && found.replaced.length === 0 ? <li className="muted small">Nothing active matches.</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

/** "Replaced by C-00078 New Name" on the old record; "Replaces C-00012 Old Name" on the new one. */
export function ReplaceLinks({ kind, replacedBy, replaces }: { kind: Kind; replacedBy: PartyRef | null; replaces: PartyRef[] }) {
  if (!replacedBy && replaces.length === 0) return null;
  return (
    <div className="replace-links">
      {replacedBy ? (
        <p>
          <strong>Replaced by</strong>{' '}
          <a href={path(kind, replacedBy.id)} onClick={(e) => go(e, path(kind, replacedBy.id))}>
            {replacedBy.code} {replacedBy.legalName}
          </a>
        </p>
      ) : null}
      {replaces.map((r) => (
        <p key={r.id}>
          <strong>Replaces</strong>{' '}
          <a href={path(kind, r.id)} onClick={(e) => go(e, path(kind, r.id))}>
            {r.code} {r.legalName}
          </a>
        </p>
      ))}
    </div>
  );
}

/** Mark this party "Replaced by" another, with a reason. It becomes inactive at once. */
export function ReplaceAction({ kind, self, type, allowed, onDone }: { kind: Kind; self: PartyRef; type?: string; allowed: boolean; onDone: (newOne: PartyRef) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<PartyRef | null>(null);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!allowed)
    return (
      <span className="act">
        <button type="button" className="secondary" disabled aria-describedby={`replace-note-${self.id}`}>
          Replaced by…
        </button>
        <span id={`replace-note-${self.id}`} className="small muted">
          Ask an Owner or the Accounts head
        </span>
      </span>
    );
  if (!open)
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Replaced by…
      </button>
    );
  return (
    <div className="add-box replace-box">
      <h3>Mark {self.code} as replaced</h3>
      <p className="small muted">
        Add the new {kind} first. This one then becomes inactive and points to the new one. Old documents keep working; nothing new can be started on {self.code}.
      </p>
      <PartyPicker kind={kind} label={`New ${kind} that replaces it`} value={target} onChange={setTarget} type={type} exceptId={self.id} />
      <label className="field wide">
        <span className="field-label">
          Reason <span className="required">*</span>
        </span>
        <input type="text" aria-label="Reason for the replacement" placeholder="e.g. GSTIN changed after the firm became a company" value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {problem ? (
        <p className="field-error" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={!target || !reason.trim() || busy}
          onClick={async () => {
            setBusy(true);
            setProblem(null);
            try {
              await api('POST', `/${kind}s/${self.id}/replace`, { replacedById: target!.id, reason: reason.trim() });
              setOpen(false);
              await onDone(target!);
            } catch (err) {
              setProblem(err instanceof ApiError && err.fields ? Object.values(err.fields).join(' ') || message(err) : message(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          Mark as replaced
        </button>
        <button type="button" className="secondary" onClick={() => (setOpen(false), setTarget(null), setReason(''), setProblem(null))}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Correct a GSTIN typed wrongly: Owner or Accounts head, with a reason, only before the party is used. */
export function CorrectGstin({ kind, id, current, onDone }: { kind: Kind; id: number; current: string; onDone: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [gstin, setGstin] = useState(current);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  if (!open)
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Correct GSTIN
      </button>
    );
  const g = gstin.trim().toUpperCase();
  const looksRight = g.length === 15 && gstinLooksRight(g);
  return (
    <div className="add-box">
      <h3>Correct a GSTIN typed wrongly</h3>
      <p className="small muted">Only before the {kind} is used on any document. If the party really has a new GSTIN, add it as a new {kind} and mark this one “Replaced by”.</p>
      <label className="field">
        <span className="field-label">Correct GSTIN</span>
        <input type="text" aria-label="Correct GSTIN" value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} />
      </label>
      {g && !looksRight ? <p className="field-error">GSTIN check digit wrong — please look for a typing mistake.</p> : null}
      <label className="field wide">
        <span className="field-label">
          Reason <span className="required">*</span>
        </span>
        <input type="text" aria-label="Reason for the correction" value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {problem ? (
        <p className="field-error" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={!looksRight || g === current || !reason.trim()}
          onClick={async () => {
            setProblem(null);
            try {
              await api('POST', `/${kind}s/${id}/correct-gstin`, { gstin: g, reason: reason.trim() });
              setOpen(false);
              await onDone();
            } catch (err) {
              setProblem(err instanceof ApiError && err.fields ? Object.values(err.fields).join(' ') || message(err) : message(err));
            }
          }}
        >
          Save the correction
        </button>
        <button type="button" className="secondary" onClick={() => (setOpen(false), setGstin(current), setReason(''), setProblem(null))}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export interface SimilarParty extends PartyRef {
  stateName: string;
  status: string;
}

/** Warn, as the name is typed, when another customer's name looks the same. */
export function useSimilarCustomers(name: string, exceptId?: number): SimilarParty[] {
  const [similar, setSimilar] = useState<SimilarParty[]>([]);
  useEffect(() => {
    const n = name.trim();
    if (n.length < 3) {
      setSimilar([]);
      return;
    }
    let live = true;
    const h = setTimeout(() => {
      const p = new URLSearchParams({ name: n });
      if (exceptId) p.set('except', String(exceptId));
      api<{ similar: SimilarParty[] }>('GET', `/customers/check?${p}`)
        .then((r) => live && setSimilar(r.similar))
        .catch(() => live && setSimilar([]));
    }, 300);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [name, exceptId]);
  return similar;
}

export function SimilarNames({ kind, similar }: { kind: Kind; similar: SimilarParty[] }) {
  if (similar.length === 0) return null;
  return (
    <p className="warn-line small" role="status">
      Similar name already in the ERP:{' '}
      {similar.map((s, i) => (
        <span key={s.id}>
          {i ? ', ' : ''}
          <a href={path(kind, s.id)} onClick={(e) => go(e, path(kind, s.id))}>
            {s.legalName}
          </a>{' '}
          ({s.code}, {s.stateName}
          {s.status === 'active' ? '' : `, ${s.status}`})
        </span>
      ))}
      . Check it is not the same {kind}.
    </p>
  );
}
