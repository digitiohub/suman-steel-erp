// Vendors and transporters (V01–V12, T01–T06): lists, form, view with tabs
// (details, bank accounts, freight contracts for transporters, history).

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { useForm } from '../masters/form';
import { AddressFields, addressErrors, addressText, CheckIn, ContactFields, contactErrors, emptyAddress, emptyContact, SelectIn, TextIn, type AddressState, type ContactState } from '../masters/inputs';
import { ActButton, Badge, Fields, FormField, gstinLooksRight, History, ListPage, ReasonAction, rupees, Section, StatusBadge, Tabs, useStates, when } from '../masters/kit';
import { CorrectGstin, ReplaceAction, ReplaceLinks, type PartyRef } from '../masters/party';
import { decimalText, isPositive, RUPEE_PLACES } from '../masters/decimal';
import { navigate } from '../router';
import { Notice, Problem } from '../ui';
import { AddAddress, AddContact, GstinBlock, RequestList, type ChangeRequest } from './Customers';

export const TYPE_LABELS: Record<string, string> = {
  supplier: 'Supplier',
  machining: 'Machining',
  grinding: 'Grinding',
  heat_treatment: 'Heat treatment',
  transporter: 'Transporter',
  broker: 'Broker',
};
const TYPES = Object.keys(TYPE_LABELS);
const BASIS: Record<string, string> = { per_kg: 'per kg', per_tonne: 'per tonne', per_trip: 'per trip' };

interface VendorRow {
  id: number;
  code: string;
  legalName: string;
  types: string[];
  gstin: string | null;
  stateName: string;
  status: string;
  statusReason: string | null;
  city: string | null;
  phone: string | null;
  purchaseHold: boolean;
  paymentHold: boolean;
  msmeProtected: boolean;
  msmeSize: string | null;
  bankAccount: string | null;
  bankPending: number;
  paperWarnings: string[];
  insuranceValidTo: string | null;
  permitValidTo: string | null;
  creditDays: number;
  linkedByPan: number;
  replacedBy: PartyRef | null;
}

function Holds({ r }: { r: Pick<VendorRow, 'purchaseHold' | 'paymentHold'> }) {
  return (
    <>
      {r.purchaseHold ? <Badge kind="warn">Purchase hold</Badge> : null}
      {r.paymentHold ? <Badge kind="warn">Payment hold</Badge> : null}
    </>
  );
}

function MsmeBadge({ r }: { r: Pick<VendorRow, 'msmeProtected' | 'msmeSize'> }) {
  if (r.msmeProtected) return <Badge kind="info" title="Micro or Small, in manufacturing or services: pay within 15 days of accepting the goods, or up to 45 days with a written agreement (V11).">MSME 15/45 days</Badge>;
  if (r.msmeSize) return <Badge title="The MSME payment rule does not apply (Medium, or a trader).">MSME {r.msmeSize}</Badge>;
  return null;
}

export function VendorsScreen({ canCreate, transporters }: { canCreate: boolean; transporters?: boolean }) {
  return (
    <ListPage<VendorRow>
      endpoint="/vendors"
      dataKey="vendors"
      noun={transporters ? ['transporter', 'transporters'] : ['vendor', 'vendors']}
      fixed={transporters ? { type: 'transporter' } : undefined}
      searchHint="Search name, code, GSTIN, city or phone"
      greyed={(r) => r.status !== 'active'}
      open={(r) => `${transporters ? '/transporters' : '/vendors'}/${r.id}`}
      actions={
        canCreate ? (
          <button className="primary" type="button" onClick={() => navigate(transporters ? '/transporters/new' : '/vendors/new')}>
            {transporters ? 'Add a transporter' : 'Add a vendor'}
          </button>
        ) : null
      }
      filters={[
        {
          key: 'status',
          label: 'Status',
          options: [
            { value: '', label: 'All' },
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: 'Inactive' },
            { value: 'blocked', label: 'Blocked' },
            { value: 'hold', label: 'On hold' },
          ],
        },
        ...(transporters ? [] : [{ key: 'type', label: 'Type', options: [{ value: '', label: 'All' }, ...TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t]! }))] }]),
      ]}
      columns={[
        { key: 'code', label: 'Code', sort: 'code', render: (r) => <code>{r.code}</code>, width: 90 },
        {
          key: 'name',
          label: transporters ? 'Transporter' : 'Vendor',
          sort: 'name',
          render: (r) => (
            <>
              <strong>{r.legalName}</strong>
              <div className="small muted">
                {r.types.map((t) => TYPE_LABELS[t] ?? t).join(', ')}
                {r.linkedByPan ? ` · linked by PAN to ${r.linkedByPan} more` : ''}
                {r.replacedBy ? ` · replaced by ${r.replacedBy.code} ${r.replacedBy.legalName}` : ''}
              </div>
            </>
          ),
        },
        { key: 'gstin', label: 'GSTIN', render: (r) => (r.gstin ? <code>{r.gstin}</code> : <Badge>Unregistered</Badge>) },
        { key: 'state', label: 'State', sort: 'state', render: (r) => r.stateName },
        { key: 'city', label: 'City', render: (r) => r.city ?? '' },
        { key: 'phone', label: 'Phone', render: (r) => r.phone ?? '' },
        transporters
          ? { key: 'papers', label: 'Insurance / permit', render: (r) => (r.paperWarnings.length ? r.paperWarnings.map((w) => <Badge key={w} kind="warn">{w}</Badge>) : <span className="small muted">{[r.insuranceValidTo, r.permitValidTo].filter(Boolean).join(' / ') || '—'}</span>) }
          : { key: 'bank', label: 'Bank', render: (r) => (r.bankAccount ? <code>{r.bankAccount}</code> : r.bankPending ? <Badge kind="warn">Pending approval</Badge> : <span className="muted">—</span>) },
        {
          key: 'status',
          label: 'Status',
          render: (r) => (
            <>
              <StatusBadge status={r.status} reason={r.statusReason} />
              <Holds r={r} />
              <MsmeBadge r={r} />
            </>
          ),
        },
      ]}
    />
  );
}

// ---------- form (new and edit) ----------

interface VendorState {
  legalName: string;
  types: string[];
  unregistered: boolean;
  gstin: string;
  stateCode: string;
  pan: string;
  creditDays: string;
  msmeUdyam: string;
  msmeSize: string;
  msmeActivity: string;
  msmeAgreedDays: string;
  insuranceValidTo: string;
  permitValidTo: string;
  address: AddressState;
  contact: ContactState;
  tallyLedger: string;
}

function vendorErrors(v: VendorState, isNew: boolean): Record<string, string> {
  const e: Record<string, string> = {};
  if (!v.legalName.trim()) e.legalName = 'Enter the vendor’s name.';
  if (v.types.length === 0) e.types = 'Tick at least one type.';
  if (isNew) {
    if (v.unregistered) {
      if (!v.stateCode) e.stateCode = 'Choose the state.';
      if (v.pan.trim() && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v.pan.trim())) e.pan = 'A PAN has 10 characters: 5 letters, 4 digits, 1 letter.';
    } else if (!v.gstin.trim()) e.gstin = 'Enter the GSTIN, or tick Unregistered.';
    else if (v.gstin.trim().length !== 15) e.gstin = `A GSTIN has 15 characters; this one has ${v.gstin.trim().length}.`;
    else if (!gstinLooksRight(v.gstin.trim())) e.gstin = 'GSTIN check digit wrong — please look for a typing mistake.';
    addressErrors(v.address, 'address', e, false);
    contactErrors(v.contact, 'contact', e);
  }
  const d = Number(v.creditDays || '0');
  if (!Number.isInteger(d) || d < 0 || d > 365) e.creditDays = 'Credit days must be a whole number from 0 to 365.';
  const any = v.msmeUdyam || v.msmeSize || v.msmeActivity;
  if (any && (!v.msmeUdyam || !v.msmeSize || !v.msmeActivity)) e.msmeUdyam = 'Udyam number, size and activity go together: fill all three, or leave all three empty.';
  if (v.msmeUdyam && !/^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/.test(v.msmeUdyam.trim())) e.msmeUdyam = 'An Udyam number looks like UDYAM-MH-26-0000001.';
  if (v.msmeAgreedDays) {
    const a = Number(v.msmeAgreedDays);
    if (!any) e.msmeAgreedDays = 'Agreed MSME payment days apply only to an MSME vendor.';
    else if (!Number.isInteger(a) || a < 1 || a > 45) e.msmeAgreedDays = 'The written agreement can allow 1 to 45 days, never more.';
  }
  return e;
}

interface VendorFull extends VendorRow {
  pan: string | null;
  unregistered: boolean;
  purchaseHoldReason: string | null;
  paymentHoldReason: string | null;
  msmeUdyam: string | null;
  msmeActivity: string | null;
  msmeAgreedDays: number | null;
  tallyLedger: string | null;
  createdAt: string;
  createdBy: string | null;
  importBatchId: number | null;
  addresses: { id: number; kind: string; isDefault: boolean; line1: string; line2: string | null; city: string; pincode: string; stateName: string; isActive: boolean }[];
  contacts: { id: number; name: string; mobile: string | null; email: string | null; isPrimary: boolean; isActive: boolean }[];
  bankAccounts: { id: number; accountName: string; accountNumber: string; ifsc: string; status: string; requestedAt: string; requestedBy: string; requestedById: number; decidedAt: string | null; decidedBy: string | null; decisionNote: string | null; retiredBy: string | null; retireReason: string | null }[];
  freightContracts: { id: number; fromCity: string; toCity: string; vehicleType: string; rateBasis: string; rate: string; minimumCharge: string | null; effectiveFrom: string; effectiveTo: string | null; status: string; finalizedBy: string | null; finalizedAt: string | null }[];
  linked: { id: number; code: string; legalName: string; gstin: string | null; stateName: string }[];
  replaces: PartyRef[];
  inUse: string | null;
  requests: ChangeRequest[];
}

export function VendorFormScreen({ id, home = '/vendors', startType = new URLSearchParams(window.location.search).get('type') }: { id?: number; home?: string; startType?: string | null }) {
  const states = useStates();
  const isNew = id === undefined;
  const f = useForm<VendorState>(
    {
      legalName: '',
      types: startType && TYPES.includes(startType) ? [startType] : [],
      unregistered: false,
      gstin: '',
      stateCode: '',
      pan: '',
      creditDays: '',
      msmeUdyam: '',
      msmeSize: '',
      msmeActivity: '',
      msmeAgreedDays: '',
      insuranceValidTo: '',
      permitValidTo: '',
      address: emptyAddress(),
      contact: emptyContact(),
      tallyLedger: '',
    },
    (v) => vendorErrors(v, isNew),
  );
  const [loaded, setLoaded] = useState<VendorFull | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [similar, setSimilar] = useState<{ id: number; code: string; legalName: string }[]>([]);
  const [info, setInfo] = useState<{ problem: string | null; stateName?: string; pan?: string; existing?: { id: number; code: string; legalName: string; message: string } | null; samePan?: { id: number; code: string; legalName: string; stateName: string; gstin: string }[] } | null>(null);

  useEffect(() => {
    if (isNew) return;
    api<{ vendor: VendorFull }>('GET', `/vendors/${id}`)
      .then(({ vendor: v }) => {
        setLoaded(v);
        f.replace({
          ...f.value,
          legalName: v.legalName,
          types: v.types,
          unregistered: v.unregistered,
          gstin: v.gstin ?? '',
          stateCode: v.stateName,
          pan: v.pan ?? '',
          creditDays: String(v.creditDays),
          msmeUdyam: v.msmeUdyam ?? '',
          msmeSize: v.msmeSize ?? '',
          msmeActivity: v.msmeActivity ?? '',
          msmeAgreedDays: v.msmeAgreedDays ? String(v.msmeAgreedDays) : '',
          insuranceValidTo: v.insuranceValidTo ?? '',
          permitValidTo: v.permitValidTo ?? '',
          tallyLedger: v.tallyLedger ?? '',
        });
      })
      .catch((err) => setProblem(message(err)));
  }, [id]);

  // GSTIN check and similar names (V04: a warning, never a refusal).
  useEffect(() => {
    const p = new URLSearchParams();
    const g = f.value.gstin.trim();
    if (isNew && !f.value.unregistered && g.length === 15 && gstinLooksRight(g)) p.set('gstin', g);
    if (f.value.legalName.trim().length >= 3) p.set('name', f.value.legalName.trim());
    if (![...p.keys()].length) {
      setInfo(null);
      setSimilar([]);
      return;
    }
    const h = setTimeout(() => {
      api<{ similar: { id: number; code: string; legalName: string }[]; problem?: string | null; stateName?: string; pan?: string; existing?: { id: number; code: string; legalName: string; message: string } | null }>('GET', `/vendors/check?${p}`)
        .then((r) => {
          setSimilar(r.similar.filter((s) => s.id !== id));
          setInfo(p.has('gstin') ? { problem: r.problem ?? null, stateName: r.stateName, pan: r.pan, existing: r.existing, samePan: (r as { samePan?: [] }).samePan } : null);
        })
        .catch(() => undefined);
    }, 300);
    return () => clearTimeout(h);
  }, [f.value.gstin, f.value.legalName, f.value.unregistered, isNew, id]);

  const v = f.value;
  const blocked = Boolean(info?.existing);
  const valid = Object.keys(f.clientErrors).length === 0 && !blocked;
  const isTransporter = v.types.includes('transporter');
  const msmeRule = (v.msmeSize === 'micro' || v.msmeSize === 'small') && (v.msmeActivity === 'manufacturing' || v.msmeActivity === 'services');

  async function save() {
    f.setSubmitted(true);
    if (!valid) return;
    setProblem(null);
    const body = {
      legalName: v.legalName,
      types: v.types,
      unregistered: v.unregistered,
      gstin: v.unregistered ? null : v.gstin,
      stateCode: v.unregistered ? v.stateCode : null,
      pan: v.unregistered ? v.pan || null : null,
      creditDays: v.creditDays || 0,
      msmeUdyam: v.msmeUdyam || null,
      msmeSize: v.msmeSize || null,
      msmeActivity: v.msmeActivity || null,
      msmeAgreedDays: v.msmeAgreedDays || null,
      insuranceValidTo: isTransporter ? v.insuranceValidTo || null : null,
      permitValidTo: isTransporter ? v.permitValidTo || null : null,
      address: isNew ? v.address : null,
      contact: isNew ? v.contact : null,
      tallyLedger: v.tallyLedger || null,
    };
    try {
      if (isNew) {
        const r = await api<{ id: number }>('POST', '/vendors', body);
        navigate(`${home}/${r.id}`);
      } else {
        await api('PUT', `/vendors/${id}`, body);
        navigate(`${home}/${id}`);
      }
    } catch (err) {
      if (err instanceof ApiError) f.setServerErrors(err.fields);
      setProblem(message(err));
    }
  }

  if (!isNew && !loaded) return <Problem message={problem ?? 'Loading…'} />;

  return (
    <form
      className="card card-wide master-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Section title={isNew ? 'Vendor' : `Edit ${loaded!.code}`} aside={isNew ? undefined : 'The GSTIN stays fixed. A typing mistake is corrected with “Correct GSTIN” before first use; a new GSTIN is a new vendor, and this one is marked “Replaced by”. Addresses, contacts, bank accounts and holds are changed on the vendor’s page.'}>
        <TextIn f={f} path="legalName" label="Vendor name (as on the GST certificate)" required wide />
        {similar.length ? (
          <p className="warn-line small" role="status">
            Similar name already in the ERP: {similar.map((s) => `${s.legalName} (${s.code})`).join(', ')}. Check it is not the same vendor.
          </p>
        ) : null}
        <FormField label="Types" required error={f.error('types')} hint="A vendor may have more than one type (V05).">
          <span className="checks">
            {TYPES.map((t) => (
              <label key={t}>
                <input type="checkbox" checked={v.types.includes(t)} onChange={(e) => (f.set('types', e.target.checked ? [...v.types, t] : v.types.filter((x) => x !== t)), f.touch('types'))} /> {TYPE_LABELS[t]}
              </label>
            ))}
          </span>
        </FormField>
        {isNew ? (
          <>
            <CheckIn f={f} path="unregistered" label="Unregistered (no GSTIN)" />
            {v.unregistered ? (
              <Fields>
                <SelectIn f={f} path="stateCode" label="State" required options={[{ value: '', label: 'Choose…' }, ...states.map((s) => ({ value: s.code, label: s.name }))]} />
                <TextIn f={f} path="pan" label="PAN (optional)" upper width={160} />
              </Fields>
            ) : (
              <GstinBlock f={f} info={info} kind="vendor" />
            )}
          </>
        ) : (
          <p className="filled small">
            {loaded!.gstin ? (
              <>
                GSTIN <code>{loaded!.gstin}</code> · {loaded!.stateName} · PAN {loaded!.pan}
              </>
            ) : (
              <>Unregistered · {loaded!.stateName}</>
            )}
          </p>
        )}
        <TextIn f={f} path="creditDays" label="Credit days" inputMode="numeric" width={110} hint="From the vendor’s invoice date to payment (V07). Vendors have no credit limit (V10)." />
      </Section>
      <Section title="MSME (Udyam)" aside="Fill all three, or leave all three empty (V11).">
        <Fields>
          <TextIn f={f} path="msmeUdyam" label="Udyam number" upper placeholder="UDYAM-MH-26-0000001" width={230} />
          <SelectIn f={f} path="msmeSize" label="Size" options={[{ value: '', label: '—' }, { value: 'micro', label: 'Micro' }, { value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }]} />
          <SelectIn f={f} path="msmeActivity" label="Activity" options={[{ value: '', label: '—' }, { value: 'manufacturing', label: 'Manufacturing' }, { value: 'services', label: 'Services' }, { value: 'trading', label: 'Trading' }]} />
          <TextIn f={f} path="msmeAgreedDays" label="Days agreed in writing (max 45)" inputMode="numeric" width={110} />
        </Fields>
        {msmeRule ? <p className="small"><Badge kind="info">MSME 15/45 days</Badge> Pay within 15 days of accepting the goods, or within the days agreed in writing (at most 45). The alert comes in Phase 4.</p> : null}
      </Section>
      {isTransporter ? (
        <Section title="Transporter papers" aside="A gentle warning when they expire; never a block (T03).">
          <Fields>
            <FormField label="Insurance valid to" error={f.error('insuranceValidTo')}>
              <input type="date" name="insuranceValidTo" value={v.insuranceValidTo} onChange={(e) => f.set('insuranceValidTo', e.target.value)} />
            </FormField>
            <FormField label="Permit valid to" error={f.error('permitValidTo')}>
              <input type="date" name="permitValidTo" value={v.permitValidTo} onChange={(e) => f.set('permitValidTo', e.target.value)} />
            </FormField>
          </Fields>
        </Section>
      ) : null}
      {isNew ? (
        <Section title="Address and contact (optional)">
          <AddressFields f={f} at="address" states={states} />
          <ContactFields f={f} at="contact" />
        </Section>
      ) : null}
      <Section title="Tally">
        {loaded?.tallyLedger ? (
          <FormField label="Tally ledger" hint="Linked once (C14).">
            <input type="text" value={loaded.tallyLedger} disabled />
          </FormField>
        ) : (
          <TextIn f={f} path="tallyLedger" label="Tally ledger name" hint="Exactly as in Tally. Optional." />
        )}
      </Section>
      <Problem message={problem} />
      <div className="form-actions">
        <button className="primary" type="submit" disabled={!valid}>
          {isNew ? 'Save vendor' : 'Save'}
        </button>
        <button className="secondary" type="button" onClick={() => navigate(isNew ? home : `${home}/${id}`)}>
          Cancel
        </button>
        {!valid ? <span className="small muted">{blocked ? 'This GSTIN already belongs to a vendor.' : 'Fill the fields marked * to save.'}</span> : null}
      </div>
    </form>
  );
}

// ---------- view ----------

interface Can {
  edit: boolean;
  approveBank: boolean;
  approve: boolean;
  correctGstin: boolean;
  replace: boolean;
  history: boolean;
  finalize: boolean;
  reactivateDirectly: boolean;
}

export function VendorViewScreen({ id, home = '/vendors' }: { id: number; home?: string }) {
  const [data, setData] = useState<{ vendor: VendorFull; may: Can; me: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api('GET', `/vendors/${id}`));
      setProblem(null);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const { vendor: v, may, me } = data;
  const base = `/vendors/${v.id}`;
  const act = async (path: string, body: unknown, done: string) => {
    const r = await api<{ applied?: boolean }>('POST', path, body);
    setNotice(r.applied === false ? 'Sent for approval by an Owner or the Accounts head.' : done);
    await reload();
  };
  const isTransporter = v.types.includes('transporter');
  const pendingReactivation = v.requests.some((r) => r.status === 'pending' && r.kind === 'reactivate');
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href={home} onClick={(e) => (e.preventDefault(), navigate(home))}>
              {home === '/transporters' ? 'Transporters' : 'Vendors'}
            </a>{' '}
            / <code>{v.code}</code>
          </div>
          <h2>{v.legalName}</h2>
          <div>
            <StatusBadge status={v.status} reason={v.statusReason} />
            {v.statusReason ? <span className="small muted status-reason">{v.statusReason}</span> : null}
            {v.purchaseHold ? <Badge kind="warn">Purchase hold: {v.purchaseHoldReason}</Badge> : null}
            {v.paymentHold ? <Badge kind="warn">Payment hold: {v.paymentHoldReason}</Badge> : null}
            <MsmeBadge r={v} />
            {v.paperWarnings.map((w) => (
              <Badge key={w} kind="warn">
                {w}
              </Badge>
            ))}
          </div>
          <ReplaceLinks kind="vendor" replacedBy={v.replacedBy} replaces={v.replaces} />
        </div>
        {may.edit ? (
          <div className="view-actions">
            <button type="button" className="secondary" onClick={() => navigate(`${home}/${v.id}/edit`)}>
              Edit
            </button>
            {v.status === 'active' ? (
              <>
                <ReasonAction label="Block" kind="danger" placeholder="Why?" onConfirm={(reason) => act(`${base}/status`, { status: 'blocked', reason }, 'Blocked. Nobody can use this vendor on a new document.')} />
                <ReasonAction label="Make inactive" placeholder="Why?" onConfirm={(reason) => act(`${base}/status`, { status: 'inactive', reason }, 'Made inactive.')} />
              </>
            ) : pendingReactivation || v.replacedBy ? null : (
              <ReasonAction
                label={may.reactivateDirectly ? 'Make active again' : 'Ask to make active again'}
                kind="primary"
                placeholder="Why?"
                onConfirm={(reason) => act(`${base}/status`, { status: 'active', reason }, 'Active again.')}
              />
            )}
            {v.purchaseHold ? (
              <ReasonAction label="Release purchase hold" placeholder="Why?" onConfirm={(reason) => act(`${base}/hold`, { hold: 'purchase', on: false, reason }, 'Purchase hold released.')} />
            ) : (
              <ReasonAction label="Purchase hold" placeholder="Why? (stops new POs)" onConfirm={(reason) => act(`${base}/hold`, { hold: 'purchase', on: true, reason }, 'On purchase hold: no new POs.')} />
            )}
            {v.paymentHold ? (
              <ReasonAction label="Release payment hold" placeholder="Why?" onConfirm={(reason) => act(`${base}/hold`, { hold: 'payment', on: false, reason }, 'Payment hold released.')} />
            ) : (
              <ReasonAction label="Payment hold" placeholder="Why? (stops payments)" onConfirm={(reason) => act(`${base}/hold`, { hold: 'payment', on: true, reason }, 'On payment hold: no payments.')} />
            )}
          </div>
        ) : null}
      </div>
      {((may.edit || may.replace) && !v.replacedBy) || (may.correctGstin && v.gstin && !v.inUse && !v.replacedBy) ? (
        <div className="row card card-wide party-changes">
          {(may.edit || may.replace) && !v.replacedBy ? (
            <ReplaceAction
              allowed={may.replace}
              kind="vendor"
              self={v}
              type={isTransporter ? 'transporter' : undefined}
              onDone={async (n) => {
                setNotice(`${v.code} is now inactive and replaced by ${n.code} ${n.legalName}. Old documents keep working; new ones use ${n.code}.`);
                await reload();
              }}
            />
          ) : null}
          {may.correctGstin && v.gstin && !v.inUse && !v.replacedBy ? (
            <CorrectGstin
              kind="vendor"
              id={v.id}
              current={v.gstin}
              onDone={async () => {
                setNotice('GSTIN corrected. The change and its reason are in the History tab.');
                await reload();
              }}
            />
          ) : null}
        </div>
      ) : null}
      {notice ? <Notice>{notice}</Notice> : null}
      <Problem message={problem} />
      <div className="card card-wide">
        <Tabs
          tabs={[
            { key: 'details', label: 'Details', content: <VendorDetails v={v} may={may} me={me} onChanged={reload} /> },
            { key: 'bank', label: `Bank accounts (${v.bankAccounts.filter((b) => b.status === 'approved' || b.status === 'pending').length})`, content: <BankAccounts v={v} may={may} me={me} onChanged={reload} setNotice={setNotice} /> },
            ...(isTransporter ? [{ key: 'freight', label: `Freight contracts (${v.freightContracts.length})`, content: <FreightContracts v={v} may={may} onChanged={reload} setNotice={setNotice} /> }] : []),
            ...(may.history ? [{ key: 'history', label: 'History', content: <History endpoint={`${base}/history`} /> }] : []),
          ]}
        />
      </div>
    </div>
  );
}

function VendorDetails({ v, may, me, onChanged }: { v: VendorFull; may: Can; me: number; onChanged: () => Promise<void> }) {
  const [addingAddress, setAddingAddress] = useState(false);
  const [addingContact, setAddingContact] = useState(false);
  const base = `/vendors/${v.id}`;
  return (
    <div className="details">
      <dl className="facts">
        <dt>Code</dt>
        <dd>
          <code>{v.code}</code>
        </dd>
        <dt>Types</dt>
        <dd>{v.types.map((t) => TYPE_LABELS[t] ?? t).join(', ')}</dd>
        <dt>GSTIN</dt>
        <dd>{v.gstin ? <code>{v.gstin}</code> : <Badge>Unregistered</Badge>}</dd>
        <dt>PAN</dt>
        <dd>{v.pan ?? '—'}</dd>
        <dt>State</dt>
        <dd>{v.stateName}</dd>
        <dt>Credit days</dt>
        <dd>{v.creditDays}</dd>
        <dt>MSME</dt>
        <dd>{v.msmeUdyam ? `${v.msmeUdyam} · ${v.msmeSize} · ${v.msmeActivity}${v.msmeAgreedDays ? ` · ${v.msmeAgreedDays} days agreed in writing` : ''}` : '—'}</dd>
        {v.types.includes('transporter') ? (
          <>
            <dt>Insurance / permit</dt>
            <dd>
              {v.insuranceValidTo ?? '—'} / {v.permitValidTo ?? '—'}
            </dd>
          </>
        ) : null}
        <dt>Tally ledger</dt>
        <dd>{v.tallyLedger ?? '—'}</dd>
        <dt>Added</dt>
        <dd>
          {when(v.createdAt)}
          {v.createdBy ? ` by ${v.createdBy}` : ''}
          {v.importBatchId ? ` · from import #${v.importBatchId}` : ''}
        </dd>
      </dl>
      {v.requests.length ? (
        <>
          <h3>Requests</h3>
          <RequestList requests={v.requests} may={may} me={me} onChanged={onChanged} describe={() => 'Make the vendor active again'} path="/vendor-requests" />
        </>
      ) : null}
      <h3>Same PAN, other GSTIN (linked)</h3>
      {v.linked.length ? (
        <ul className="plain">
          {v.linked.map((l) => (
            <li key={l.id}>
              <a href={`/vendors/${l.id}`} onClick={(e) => (e.preventDefault(), navigate(`/vendors/${l.id}`))}>
                {l.legalName}
              </a>{' '}
              — {l.stateName} {l.gstin ? <code>{l.gstin}</code> : null} ({l.code})
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">None.</p>
      )}
      <h3>Addresses</h3>
      <ul className="plain">
        {v.addresses.map((a) => (
          <li key={a.id} className={a.isActive ? '' : 'greyed'}>
            {a.isDefault ? <Badge kind="ok">Default</Badge> : null}
            {a.isActive ? null : <Badge kind="off">Inactive</Badge>} {addressText(a)}
            {may.edit && a.isActive ? (
              <span className="inline-actions">
                <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `${base}/addresses/${a.id}/deactivate`, { reason }).then(onChanged)} />
              </span>
            ) : null}
          </li>
        ))}
        {v.addresses.length === 0 ? <li className="muted small">No address yet.</li> : null}
      </ul>
      {may.edit ? addingAddress ? <AddAddress vendor base={`${base}/addresses`} onDone={async () => (setAddingAddress(false), await onChanged())} onCancel={() => setAddingAddress(false)} /> : (
        <button type="button" className="secondary" onClick={() => setAddingAddress(true)}>
          Add an address
        </button>
      ) : null}
      <h3>Contacts</h3>
      <ul className="plain">
        {v.contacts.map((ct) => (
          <li key={ct.id} className={ct.isActive ? '' : 'greyed'}>
            {ct.name}
            {ct.isPrimary ? <Badge kind="ok">Main</Badge> : null}
            {ct.isActive ? null : <Badge kind="off">Inactive</Badge>}
            <span className="small muted"> {[ct.mobile, ct.email].filter(Boolean).join(' · ')}</span>
            {may.edit && ct.isActive ? (
              <span className="inline-actions">
                <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `${base}/contacts/${ct.id}/deactivate`, { reason }).then(onChanged)} />
              </span>
            ) : null}
          </li>
        ))}
        {v.contacts.length === 0 ? <li className="muted small">No contact yet.</li> : null}
      </ul>
      {may.edit ? addingContact ? <AddContact path={`${base}/contacts`} onDone={async () => (setAddingContact(false), await onChanged())} onCancel={() => setAddingContact(false)} /> : (
        <button type="button" className="secondary" onClick={() => setAddingContact(true)}>
          Add a contact
        </button>
      ) : null}
    </div>
  );
}

const BANK_STATUS: Record<string, { label: string; kind: 'warn' | 'ok' | 'off' | 'plain' }> = {
  pending: { label: 'Pending approval', kind: 'warn' },
  approved: { label: 'Approved', kind: 'ok' },
  rejected: { label: 'Rejected', kind: 'off' },
  retired: { label: 'Retired', kind: 'plain' },
};

function BankAccounts({ v, may, me, onChanged, setNotice }: { v: VendorFull; may: Can; me: number; onChanged: () => Promise<void>; setNotice: (s: string) => void }) {
  const [adding, setAdding] = useState(false);
  const f = useForm({ accountName: '', accountNumber: '', ifsc: '' }, (b) => {
    const e: Record<string, string> = {};
    if (!b.accountName.trim()) e.accountName = 'Enter the name on the account, as on the cancelled cheque.';
    if (!/^[0-9]{9,18}$/.test(b.accountNumber.replace(/\s/g, ''))) e.accountNumber = 'An account number has 9 to 18 digits.';
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(b.ifsc.trim().toUpperCase())) e.ifsc = 'An IFSC has 11 characters: 4 letters, a zero, then 6 letters or digits.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div>
      <p className="small muted">A new or changed account stays pending until someone other than the person who entered it approves it. No payment can go to an account that is not approved (V08).</p>
      <table>
        <thead>
          <tr>
            <th>Name on account</th>
            <th>Account</th>
            <th>IFSC</th>
            <th>Status</th>
            <th>Entered by</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {v.bankAccounts.map((b) => (
            <tr key={b.id} className={b.status === 'retired' || b.status === 'rejected' ? 'greyed' : ''}>
              <td>{b.accountName}</td>
              <td>
                <code>{b.accountNumber}</code>
              </td>
              <td>
                <code>{b.ifsc}</code>
              </td>
              <td>
                <Badge kind={BANK_STATUS[b.status]?.kind}>{BANK_STATUS[b.status]?.label ?? b.status}</Badge>
                {b.decidedBy ? (
                  <div className="small muted">
                    {b.decidedBy}
                    {b.decisionNote ? `: ${b.decisionNote}` : ''}
                  </div>
                ) : null}
                {b.retiredBy ? <div className="small muted">Retired by {b.retiredBy}: {b.retireReason}</div> : null}
              </td>
              <td className="small">
                {b.requestedBy}
                <br />
                {when(b.requestedAt)}
              </td>
              <td>
                {b.status === 'pending' && may.approveBank && b.requestedById !== me ? (
                  <span className="row">
                    <ActButton label="Approve" kind="primary" run={() => api('POST', `/bank-accounts/${b.id}/approve`, {}).then(() => (setNotice('Bank account approved.'), onChanged()))} />
                    <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `/bank-accounts/${b.id}/reject`, { note }).then(onChanged)} />
                  </span>
                ) : b.status === 'pending' && b.requestedById === me ? (
                  <span className="small muted">Another Owner approves it (V08).</span>
                ) : b.status === 'approved' && may.edit ? (
                  <ReasonAction label="Retire" placeholder="Why? e.g. account closed" onConfirm={(reason) => api('POST', `/bank-accounts/${b.id}/retire`, { reason }).then(onChanged)} />
                ) : null}
              </td>
            </tr>
          ))}
          {v.bankAccounts.length === 0 ? (
            <tr>
              <td colSpan={6} className="muted">
                No bank account yet.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {may.edit ? adding ? (
        <div className="add-box">
          <Fields>
            <TextIn f={f} path="accountName" label="Name on the account" required />
            <TextIn f={f} path="accountNumber" label="Account number" required inputMode="numeric" />
            <TextIn f={f} path="ifsc" label="IFSC" required upper width={160} />
          </Fields>
          <Problem message={problem} />
          <div className="form-actions">
            <button
              type="button"
              className="primary"
              disabled={Object.keys(f.clientErrors).length > 0}
              onClick={async () => {
                try {
                  await api('POST', `/vendors/${v.id}/bank-accounts`, f.value);
                  setAdding(false);
                  f.replace({ accountName: '', accountNumber: '', ifsc: '' });
                  setNotice('Bank account saved. It waits for approval by an Owner (another Owner if you are one).');
                  await onChanged();
                } catch (err) {
                  if (err instanceof ApiError) f.setServerErrors(err.fields);
                  setProblem(message(err));
                }
              }}
            >
              Save account
            </button>
            <button type="button" className="secondary" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="secondary" onClick={() => setAdding(true)}>
          Add a bank account
        </button>
      ) : null}
    </div>
  );
}

type Contract = VendorFull['freightContracts'][number];

function FreightContracts({ v, may, onChanged, setNotice }: { v: VendorFull; may: Can; onChanged: () => Promise<void>; setNotice: (s: string) => void }) {
  const [editing, setEditing] = useState<Contract | 'new' | null>(null);
  return (
    <div>
      <p className="small muted">Rates for reference: freight is estimated from the contract and the transporter’s invoice decides the amount (T05). Dates of one route never overlap. Only an Owner finalizes a contract, and a finalized one changes only after an Owner reopens it (T06).</p>
      <table>
        <thead>
          <tr>
            <th>Route</th>
            <th>Vehicle</th>
            <th>Rate</th>
            <th>Minimum</th>
            <th>From – to</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {v.freightContracts.map((c) => (
            <tr key={c.id}>
              <td>
                {c.fromCity} → {c.toCity}
              </td>
              <td>{c.vehicleType}</td>
              <td>
                {rupees(c.rate)} {BASIS[c.rateBasis]}
              </td>
              <td>{c.minimumCharge ? rupees(c.minimumCharge) : '—'}</td>
              <td className="small">
                {c.effectiveFrom} – {c.effectiveTo ?? 'until changed'}
              </td>
              <td>
                {c.status === 'finalized' ? <Badge kind="ok">Finalized</Badge> : <Badge>Draft</Badge>}
                {c.finalizedBy ? <div className="small muted">{c.finalizedBy}</div> : null}
              </td>
              <td>
                <span className="row">
                  {c.status === 'draft' && may.edit ? (
                    <button type="button" className="secondary" onClick={() => setEditing(c)}>
                      Change
                    </button>
                  ) : null}
                  {c.status === 'draft' && may.finalize ? <ActButton label="Finalize" kind="primary" run={() => api('POST', `/freight-contracts/${c.id}/finalize`, {}).then(() => (setNotice('Contract finalized.'), onChanged()))} /> : null}
                  {c.status === 'finalized' && may.finalize ? <ReasonAction label="Reopen" placeholder="Why?" onConfirm={(reason) => api('POST', `/freight-contracts/${c.id}/reopen`, { reason }).then(onChanged)} /> : null}
                </span>
              </td>
            </tr>
          ))}
          {v.freightContracts.length === 0 ? (
            <tr>
              <td colSpan={7} className="muted">
                No contract yet.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {editing ? (
        <ContractForm
          key={editing === 'new' ? 'new' : editing.id}
          vendorId={v.id}
          contract={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            setNotice('Contract saved as a draft.');
            await onChanged();
          }}
        />
      ) : may.edit ? (
        <button type="button" className="secondary" onClick={() => setEditing('new')}>
          Add a freight contract
        </button>
      ) : null}
    </div>
  );
}

function ContractForm({ vendorId, contract, onDone, onCancel }: { vendorId: number; contract: Contract | null; onDone: () => Promise<void>; onCancel: () => void }) {
  const f = useForm(
    {
      fromCity: contract?.fromCity ?? '',
      toCity: contract?.toCity ?? '',
      vehicleType: contract?.vehicleType ?? 'any',
      rateBasis: contract?.rateBasis ?? 'per_kg',
      rate: contract ? String(contract.rate) : '',
      minimumCharge: contract?.minimumCharge ? String(contract.minimumCharge) : '',
      effectiveFrom: contract?.effectiveFrom ?? '',
      effectiveTo: contract?.effectiveTo ?? '',
    },
    (c) => {
      const e: Record<string, string> = {};
      if (!c.fromCity.trim()) e.fromCity = 'Enter where the route starts.';
      if (!c.toCity.trim()) e.toCity = 'Enter where the route ends.';
      const rate = decimalText(c.rate, RUPEE_PLACES);
      if (rate === null || rate === 'bad' || !isPositive(rate)) e.rate = 'Enter the rate in rupees, above 0, with at most 2 decimals.';
      if (decimalText(c.minimumCharge, RUPEE_PLACES) === 'bad') e.minimumCharge = 'The minimum charge is an amount in rupees with at most 2 decimals, or empty.';
      if (!c.effectiveFrom) e.effectiveFrom = 'Enter the date the rate starts.';
      if (c.effectiveTo && c.effectiveFrom && c.effectiveTo < c.effectiveFrom) e.effectiveTo = 'The last date cannot be before the start date.';
      return e;
    },
  );
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="add-box">
      <h3>{contract ? 'Change contract' : 'New freight contract'}</h3>
      <Fields>
        <TextIn f={f} path="fromCity" label="From" required />
        <TextIn f={f} path="toCity" label="To" required />
        <TextIn f={f} path="vehicleType" label="Vehicle" />
      </Fields>
      <Fields>
        <SelectIn f={f} path="rateBasis" label="Rate basis" required options={Object.entries(BASIS).map(([value, label]) => ({ value, label }))} />
        <TextIn f={f} path="rate" label="Rate (₹)" required inputMode="numeric" width={120} />
        <TextIn f={f} path="minimumCharge" label="Minimum charge (₹)" inputMode="numeric" width={140} />
      </Fields>
      <Fields>
        <FormField label="Effective from" required error={f.error('effectiveFrom')}>
          <input type="date" name="effectiveFrom" value={f.value.effectiveFrom} onChange={(e) => f.set('effectiveFrom', e.target.value)} onBlur={() => f.touch('effectiveFrom')} />
        </FormField>
        <FormField label="Effective to" error={f.error('effectiveTo')} hint="Empty: until changed.">
          <input type="date" name="effectiveTo" value={f.value.effectiveTo} onChange={(e) => f.set('effectiveTo', e.target.value)} />
        </FormField>
      </Fields>
      <Problem message={problem} />
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={Object.keys(f.clientErrors).length > 0}
          onClick={async () => {
            try {
              const body = { ...f.value, minimumCharge: f.value.minimumCharge || null, effectiveTo: f.value.effectiveTo || null };
              if (contract) await api('PUT', `/freight-contracts/${contract.id}`, body);
              else await api('POST', `/vendors/${vendorId}/freight-contracts`, body);
              await onDone();
            } catch (err) {
              if (err instanceof ApiError) f.setServerErrors(err.fields);
              setProblem(message(err));
            }
          }}
        >
          Save contract
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
