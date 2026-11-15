// Vendors and transporters (V01–V12, T01–T06): lists, form, view with tabs
// (details, bank accounts, freight contracts for transporters, history).

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { useForm } from '../masters/form';
import { AddressFields, addressBody, addressErrors, addressText, contactBody, contactErrors, contactLine, ContactRows, contactState, emptyAddress, emptyContact, SelectIn, TextIn, type AddressState, type ContactState } from '../masters/inputs';
import { bankFromIfsc, choices, idOrNull, useCountries, useLists } from '../masters/lists';
import { ActButton, Badge, Fields, FormField, gstinLooksRight, History, ListPage, problemText, ReasonAction, rupees, Section, StatusBadge, Tabs, useStates, when , Fact, Facts } from '../masters/kit';
import { CorrectGstin, ReplaceAction, ReplaceLinks, type PartyRef } from '../masters/party';
import { decimalText, isPositive, RUPEE_PLACES } from '../masters/decimal';
import { navigate } from '../router';
import { HowToButton } from '../howto/HowTo';
import { Notice, Problem } from '../ui';
import { AddAddress, AddContact, GstinBlock, PurposeWarnings, Registration, RegistrationChoice, RequestList, type ChangeRequest } from './Customers';
import { vendorPurposeWarnings } from '../masters/purposes';

const BASIS: Record<string, string> = { per_kg: 'per kg', per_tonne: 'per tonne', per_trip: 'per trip' };

interface VendorRow {
  id: number;
  code: string;
  legalName: string;
  overseas: boolean;
  countryCode: string | null;
  countryName: string | null;
  /** The type names, from the editable list (owner, 25 Oct 2026). */
  types: string[];
  typeIds: number[];
  isTransporter: boolean;
  gstin: string | null;
  stateName: string;
  status: string;
  statusReason: string | null;
  city: string | null;
  phone: string | null;
  purchaseHold: boolean;
  paymentHold: boolean;
  msmeUdyam: string | null;
  msmeSize: string | null;
  msmeActivity: string | null;
  bankAccount: string | null;
  bankPending: number;
  vehicles: number;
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

/** MSME is information only (owner, 25 Oct 2026): a plain badge, no payment days. */
function MsmeBadge({ r }: { r: Pick<VendorRow, 'msmeUdyam' | 'msmeSize' | 'msmeActivity'> }) {
  if (!r.msmeUdyam) return null;
  return (
    <Badge kind="info" title={`Udyam ${r.msmeUdyam} · ${r.msmeSize} · ${r.msmeActivity}`}>
      MSME
    </Badge>
  );
}

export function VendorsScreen({ canCreate, transporters }: { canCreate: boolean; transporters?: boolean }) {
  const { data: lists } = useLists();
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
        <>
          {transporters ? null : <HowToButton slug="vendors" />}
          {canCreate ? (
            <button className="primary" type="button" onClick={() => navigate(transporters ? '/transporters/new' : '/vendors/new')}>
              {transporters ? 'Add a transporter' : 'Add a vendor'}
            </button>
          ) : null}
        </>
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
        ...(transporters ? [] : [{ key: 'type', label: 'Type', options: [{ value: '', label: 'All' }, ...choices(lists, 'vendor_type').map((t) => ({ value: String(t.id), label: t.name }))] }]),
      ]}
      columns={[
        { key: 'code', label: 'Code', sort: 'code', render: (r) => <code>{r.code}</code>, narrow: true },
        {
          key: 'name',
          label: transporters ? 'Transporter' : 'Vendor',
          sort: 'name',
          render: (r) => (
            <>
              <strong>{r.legalName}</strong>
              <div className="small muted">
                {r.types.join(', ')}
                {r.linkedByPan ? ` · linked by PAN to ${r.linkedByPan} more` : ''}
                {r.replacedBy ? ` · replaced by ${r.replacedBy.code} ${r.replacedBy.legalName}` : ''}
              </div>
            </>
          ),
        },
        { key: 'gstin', label: 'GSTIN', render: (r) => <Registration r={r} /> },
        { key: 'state', label: 'State', sort: 'state', render: (r) => r.stateName },
        { key: 'city', label: 'City', render: (r) => r.city ?? '' },
        { key: 'phone', label: 'Phone', render: (r) => r.phone ?? '' },
        transporters
          ? { key: 'vehicles', label: 'Vehicles', render: (r) => (r.vehicles ? String(r.vehicles) : <span className="muted">—</span>) }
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
  typeIds: number[];
  /** Registered (GSTIN), Unregistered or Overseas (import) — owner, 25 Oct 2026. */
  registration: 'registered' | 'unregistered' | 'overseas';
  countryCode: string;
  gstin: string;
  stateCode: string;
  pan: string;
  creditDays: string;
  msmeUdyam: string;
  msmeSize: string;
  msmeActivity: string;
  address: AddressState;
  /** "+ Add contact" (step 2r1): the first is the main contact. */
  contacts: ContactState[];
  /** "Bank details" (step 2r1): each new or changed account waits for an Owner's approval (V08). */
  bankAccounts: BankRow[];
  tallyLedger: string;
}

/**
 * A bank account on the vendor form (step 2r1): a saved account (id; never edited — made the default, or replaced),
 * or a new one (no id), possibly replacing an approved account (replacesId) with a new number or IFSC.
 */
interface BankRow {
  id: number | null;
  replacesId: number | null;
  /** How a saved account (or the one being replaced) is shown. */
  shown: string;
  status: string;
  bankName: string;
  branch: string;
  accountName: string;
  accountNumber: string;
  accountNumberConfirm: string;
  ifsc: string;
  isDefault: boolean;
  file: File | null;
  /** A saved replacement waiting for approval: the last digits of the account it replaces. */
  replacesEnding?: string | null;
}
const emptyBankRow = (isDefault = false): BankRow => ({ id: null, replacesId: null, shown: '', status: '', bankName: '', branch: '', accountName: '', accountNumber: '', accountNumberConfirm: '', ifsc: '', isDefault, file: null });

function bankRowErrors(rows: BankRow[], e: Record<string, string>): void {
  rows.forEach((b, j) => {
    if (b.id !== null) return;
    const at = `bankAccounts.${j}`;
    const blank = !b.bankName.trim() && !b.branch.trim() && !b.accountName.trim() && !b.accountNumber.trim() && !b.ifsc.trim() && !b.file && b.replacesId === null;
    if (blank) return;
    if (!b.bankName.trim()) e[`${at}.bankName`] = 'Enter the bank’s name, as on the cancelled cheque.';
    if (!b.branch.trim()) e[`${at}.branch`] = 'Enter the branch, as on the cancelled cheque.';
    if (!b.accountName.trim()) e[`${at}.accountName`] = 'Enter the name on the account, as on the cancelled cheque.';
    const n = b.accountNumber.replace(/\s/g, '');
    if (!/^[0-9]{9,18}$/.test(n)) e[`${at}.accountNumber`] = 'An account number has 9 to 18 digits.';
    else if (b.accountNumberConfirm.replace(/\s/g, '') !== n) e[`${at}.accountNumberConfirm`] = 'The account number typed again does not match: type it again, carefully.';
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(b.ifsc.trim().toUpperCase())) e[`${at}.ifsc`] = 'An IFSC has 11 characters: 4 letters, a zero, then 6 letters or digits.';
    if (b.file && b.file.size > MAX_COPY_BYTES) e[`${at}.document`] = 'The copy is larger than 5 MB. Scan it again at a lower resolution.';
  });
  if (rows.filter((b) => b.isDefault).length > 1) e.bankAccounts = 'Mark only one bank account as the default.';
}

async function bankRowBody(b: BankRow) {
  if (b.id !== null) return { id: b.id, isDefault: b.isDefault };
  return {
    replacesId: b.replacesId,
    bankName: b.bankName,
    branch: b.branch,
    accountName: b.accountName,
    accountNumber: b.accountNumber,
    accountNumberConfirm: b.accountNumberConfirm,
    ifsc: b.ifsc,
    isDefault: b.isDefault,
    document: b.file ? { fileName: b.file.name, fileBase64: await readFileBase64(b.file) } : null,
  };
}

function vendorErrors(v: VendorState, isNew: boolean): Record<string, string> {
  const e: Record<string, string> = {};
  if (!v.legalName.trim()) e.legalName = 'Enter the vendor’s name.';
  if (v.typeIds.length === 0) e.types = 'Tick at least one vendor type.';
  if (isNew) {
    if (v.registration === 'overseas') {
      if (!v.countryCode) e.countryCode = 'Choose the vendor’s country (not India).';
    } else if (v.registration === 'unregistered') {
      if (!v.stateCode) e.stateCode = 'Choose the state.';
      if (v.pan.trim() && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v.pan.trim())) e.pan = 'A PAN has 10 characters: 5 letters, 4 digits, 1 letter.';
    } else if (!v.gstin.trim()) e.gstin = 'Enter the GSTIN, or tick Unregistered.';
    else if (v.gstin.trim().length !== 15) e.gstin = `A GSTIN has 15 characters; this one has ${v.gstin.trim().length}.`;
    else if (!gstinLooksRight(v.gstin.trim())) e.gstin = 'GSTIN check digit wrong — please look for a typing mistake.';
    addressErrors(v.address, 'address', e, false, v.registration === 'overseas');
  }
  v.contacts.forEach((c, j) => contactErrors(c, `contacts.${j}`, e, v.registration === 'overseas'));
  bankRowErrors(v.bankAccounts, e);
  const d = Number(v.creditDays || '0');
  if (!Number.isInteger(d) || d < 0 || d > 365) e.creditDays = 'Credit days must be a whole number from 0 to 365.';
  const any = v.msmeUdyam || v.msmeSize || v.msmeActivity;
  if (any && (!v.msmeUdyam || !v.msmeSize || !v.msmeActivity)) e.msmeUdyam = 'Udyam number, size and activity go together: fill all three, or leave all three empty.';
  if (v.msmeUdyam && !/^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/.test(v.msmeUdyam.trim())) e.msmeUdyam = 'An Udyam number looks like UDYAM-MH-26-0000001.';
  return e;
}

export interface BankDocument {
  id: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string;
  uploadedAt: string;
  canOpen: boolean;
}

interface BankAccount {
  id: number;
  /** The version on screen, sent back with the decision: a record changed since is refused (013). */
  version: string;
  bankName: string;
  branch: string;
  accountName: string;
  accountNumber: string;
  ifsc: string;
  status: string;
  requestedAt: string;
  requestedBy: string;
  requestedById: number;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  retiredBy: string | null;
  retireReason: string | null;
  documents: BankDocument[];
  /** Step 2r1: the vendor's default account for payments, and the account a new one replaces. */
  isDefault: boolean;
  replacesId: number | null;
  replacesEnding: string | null;
}

interface VendorFull extends Omit<VendorRow, 'vehicles'> {
  pan: string | null;
  unregistered: boolean;
  purchaseHoldReason: string | null;
  paymentHoldReason: string | null;
  msmeUdyam: string | null;
  tallyLedger: string | null;
  createdAt: string;
  createdBy: string | null;
  importBatchId: number | null;
  addresses: { id: number; kind: string; isDefault: boolean; line1: string; line2: string | null; city: string; pincode: string; stateName: string; isActive: boolean }[];
  contacts: { id: number; name: string; designationId: number | null; designation: string | null; mobile: string | null; whatsapp: string | null; email: string | null; isPrimary: boolean; isActive: boolean; forPurchaseOrders: boolean; forPayments: boolean }[];
  /** Owner, 13 Nov 2026: soft warnings about contact purposes. */
  purposeWarnings?: string[];
  bankAccounts: BankAccount[];
  vehicles: { id: number; vehicleNo: string; vehicleType: string; isActive: boolean; deactivatedReason: string | null; createdBy: string | null; createdAt: string }[];
  freightContracts: { id: number; fromCity: string; toCity: string; vehicleType: string; rateBasis: string; rate: string; minimumCharge: string | null; effectiveFrom: string; effectiveTo: string | null; status: string; finalizedBy: string | null; finalizedAt: string | null; version: string }[];
  linked: { id: number; code: string; legalName: string; gstin: string | null; stateName: string }[];
  replaces: PartyRef[];
  inUse: string | null;
  requests: ChangeRequest[];
}

/** `startTransporter`: a new vendor opened from Transporters starts with the Transporter type ticked. */
export function VendorFormScreen({ id, home = '/vendors', startTransporter = false }: { id?: number; home?: string; startTransporter?: boolean }) {
  const states = useStates();
  const countries = useCountries();
  const { data: lists } = useLists();
  const isNew = id === undefined;
  const f = useForm<VendorState>(
    {
      legalName: '',
      typeIds: [],
      registration: 'registered',
      countryCode: '',
      gstin: '',
      stateCode: '',
      pan: '',
      creditDays: '',
      msmeUdyam: '',
      msmeSize: '',
      msmeActivity: '',
      address: emptyAddress(),
      contacts: [emptyContact()],
      bankAccounts: [],
      tallyLedger: '',
    },
    (v) => vendorErrors(v, isNew),
  );
  const [loaded, setLoaded] = useState<VendorFull | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [similar, setSimilar] = useState<{ id: number; code: string; legalName: string }[]>([]);
  // From Transporters, the Transporter type is ticked to start with.
  const transporterType = lists?.lists.find((l) => l.key === 'vendor_type')?.entries.find((e) => e.systemKey === 'transporter');
  useEffect(() => {
    if (isNew && startTransporter && transporterType && f.value.typeIds.length === 0) f.set('typeIds', [transporterType.id]);
  }, [transporterType?.id]);
  const [info, setInfo] = useState<{ problem: string | null; stateName?: string; pan?: string; existing?: { id: number; code: string; legalName: string; message: string } | null; samePan?: { id: number; code: string; legalName: string; stateName: string; gstin: string }[] } | null>(null);

  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    if (isNew) return;
    api<{ vendor: VendorFull }>('GET', `/vendors/${id}`)
      .then(({ vendor: v }) => {
        if (!live) return;
        setLoaded(v);
        f.replace({
          ...f.value,
          legalName: v.legalName,
          typeIds: v.typeIds,
          registration: v.overseas ? 'overseas' : v.unregistered ? 'unregistered' : 'registered',
          countryCode: v.countryCode ?? '',
          gstin: v.gstin ?? '',
          stateCode: v.stateName,
          pan: v.pan ?? '',
          creditDays: String(v.creditDays),
          msmeUdyam: v.msmeUdyam ?? '',
          msmeSize: v.msmeSize ?? '',
          msmeActivity: v.msmeActivity ?? '',
          tallyLedger: v.tallyLedger ?? '',
          contacts: v.contacts.filter((c) => c.isActive).map(contactState),
          bankAccounts: v.bankAccounts
            .filter((b) => b.status === 'pending' || b.status === 'approved')
            // A saved replacement keeps its replacesId, so it is never offered as the default before approval (Codex review, V08).
            .map((b) => ({ ...emptyBankRow(b.isDefault && b.status === 'approved'), id: b.id, replacesId: b.replacesId, replacesEnding: b.replacesEnding, status: b.status, shown: `${b.bankName}, ${b.branch} · ${b.accountName} · ${b.accountNumber} · ${b.ifsc}`, bankName: b.bankName, branch: b.branch, accountName: b.accountName })),
        });
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);

  // GSTIN check and similar names (V04: a warning, never a refusal).
  useEffect(() => {
    const p = new URLSearchParams();
    const g = f.value.gstin.trim();
    if (isNew && f.value.registration === 'registered' && g.length === 15 && gstinLooksRight(g)) p.set('gstin', g);
    if (f.value.legalName.trim().length >= 3) p.set('name', f.value.legalName.trim());
    if (![...p.keys()].length) {
      setInfo(null);
      setSimilar([]);
      return;
    }
    // A late answer for what was typed before is dropped: it could name a GSTIN that is no longer in the box (step 2d).
    let current = true;
    const h = setTimeout(() => {
      api<{ similar: { id: number; code: string; legalName: string }[]; problem?: string | null; stateName?: string; pan?: string; existing?: { id: number; code: string; legalName: string; message: string } | null }>('GET', `/vendors/check?${p}`)
        .then((r) => {
          if (!current) return;
          setSimilar(r.similar.filter((s) => s.id !== id));
          setInfo(p.has('gstin') ? { problem: r.problem ?? null, stateName: r.stateName, pan: r.pan, existing: r.existing, samePan: (r as { samePan?: [] }).samePan } : null);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      current = false;
      clearTimeout(h);
    };
  }, [f.value.gstin, f.value.legalName, f.value.registration, isNew, id]);

  const v = f.value;
  const blocked = Boolean(info?.existing);
  const valid = Object.keys(f.clientErrors).length === 0 && !blocked;
  const typeChoices = choices(lists, 'vendor_type', loaded?.typeIds ?? []);

  async function save() {
    f.setSubmitted(true);
    if (!valid) return;
    setProblem(null);
    const body = {
      legalName: v.legalName,
      typeIds: v.typeIds,
      unregistered: v.registration === 'unregistered',
      overseas: v.registration === 'overseas',
      countryCode: v.registration === 'overseas' ? v.countryCode : null,
      gstin: v.registration === 'registered' ? v.gstin : null,
      stateCode: v.registration === 'unregistered' ? v.stateCode : null,
      pan: v.registration === 'unregistered' ? v.pan || null : null,
      creditDays: v.creditDays || 0,
      msmeUdyam: v.msmeUdyam || null,
      msmeSize: v.msmeSize || null,
      msmeActivity: v.msmeActivity || null,
      address: isNew ? addressBody(v.address, v.registration === 'overseas') : null,
      contacts: v.contacts.map(contactBody),
      bankAccounts: await Promise.all(v.bankAccounts.map(bankRowBody)),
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
        <FormField label="Types" required error={f.error('types')} hint="A vendor may have more than one type (V05). The list is kept on the Lists screen.">
          <span className="checks" role="group" aria-label="Types">
            {typeChoices.map((t) => (
              <label key={t.id}>
                <input type="checkbox" checked={v.typeIds.includes(t.id)} onChange={(e) => (f.set('typeIds', e.target.checked ? [...v.typeIds, t.id] : v.typeIds.filter((x) => x !== t.id)), f.touch('types'))} /> {t.name}
                {t.isActive ? null : <span className="small muted"> (no longer in use)</span>}
              </label>
            ))}
          </span>
        </FormField>
        {isNew ? (
          <>
            <RegistrationChoice f={f} overseasLabel="Overseas (import)" />
            {v.registration === 'unregistered' ? (
              <Fields>
                <SelectIn f={f} path="stateCode" label="State" required options={[{ value: '', label: 'Choose…' }, ...states.filter((s) => s.code !== '96').map((s) => ({ value: s.code, label: s.name }))]} />
                <TextIn f={f} path="pan" label="PAN (optional)" upper size="sm" />
              </Fields>
            ) : v.registration === 'overseas' ? (
              <>
                <SelectIn f={f} path="countryCode" label="Country" required options={[{ value: '', label: 'Choose…' }, ...countries.filter((c) => c.code !== 'IN').map((c) => ({ value: c.code, label: c.name }))]} />
                <p className="small muted">No GSTIN and no PAN. GST state code 96 (foreign country). Customs, Bill of Entry, IGST on import and the currency come in Phase 3.</p>
              </>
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
        <TextIn f={f} path="creditDays" label="Credit days" inputMode="numeric" size="xs" hint="From the vendor’s invoice date to payment (V07). Vendors have no credit limit (V10)." />
      </Section>
      <Section title="MSME (Udyam)" aside="Information only (owner, 25 Oct 2026). Fill all three, or leave all three empty (V11).">
        <Fields>
          <TextIn f={f} path="msmeUdyam" label="Udyam number" upper placeholder="UDYAM-MH-26-0000001" size="md" />
          <SelectIn f={f} path="msmeSize" label="Size" options={[{ value: '', label: '—' }, { value: 'micro', label: 'Micro' }, { value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }]} />
          <SelectIn f={f} path="msmeActivity" label="Activity" options={[{ value: '', label: '—' }, { value: 'manufacturing', label: 'Manufacturing' }, { value: 'services', label: 'Services' }, { value: 'trading', label: 'Trading' }]} />
        </Fields>
      </Section>
      {isNew ? (
        <Section title="Address (optional)">
          <AddressFields f={f} at="address" states={states} abroad={v.registration === 'overseas'} countries={countries} ownCountry={v.countryCode || undefined} party="vendor" />
        </Section>
      ) : null}
      <Section title="Contacts" aside={isNew ? 'Optional. Add as many as you need.' : 'Change a contact or add more; a contact is deactivated on the vendor’s page.'}>
        <ContactRows f={f} at="contacts" lists={lists} international={v.registration === 'overseas'} purposes="vendor" />
        <PurposeWarnings warnings={vendorPurposeWarnings(v.contacts)} />
      </Section>
      <BankRows f={f} />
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

/**
 * "Bank details" on the vendor form (step 2r1, V08): optional; "+ Add bank account" for more; one is the default.
 * Every new account — and a new number or IFSC for an approved one — is saved "Pending Owner approval": no payment
 * goes to it until an Owner (another Owner if you are one) approves it on Approvals. The vendor itself can be used
 * for purchases meanwhile.
 */
function BankRows({ f }: { f: ReturnType<typeof useForm<VendorState>> }) {
  const rows = f.value.bankAccounts;
  const setDefault = (j: number) => f.set('bankAccounts', rows.map((b, k) => ({ ...b, isDefault: k === j && b.id !== null && b.status === 'approved' })));
  return (
    <Section title="Bank details (optional)" aside="Each new or changed account waits for an Owner’s approval; no payment goes to it until then (V08).">
      {f.error('bankAccounts') ? <p className="field-error">{f.error('bankAccounts')}</p> : null}
      <div className="rows">
        {rows.map((b, j) => {
          const at = `bankAccounts.${j}`;
          const suggested = b.id === null ? bankFromIfsc(b.ifsc) : null;
          return (
            <div key={j} className="row-box" aria-label={`Bank account ${j + 1}`}>
              <div className="row-head">
                <strong>
                  Bank account {j + 1}
                  {b.id !== null ? <Badge kind={BANK_STATUS[b.status]?.kind}>{BANK_STATUS[b.status]?.label ?? b.status}</Badge> : <Badge kind="warn">Will wait for an Owner’s approval</Badge>}
                </strong>
                {b.id === null ? (
                  <button type="button" className="link-button" onClick={() => f.set('bankAccounts', rows.filter((_, k) => k !== j))}>
                    Remove this bank account
                  </button>
                ) : null}
              </div>
              {b.id !== null ? (
                <>
                  <p className="value-line">{b.shown}</p>
                  {b.replacesId !== null ? (
                    <p className="small">
                      Replaces the account ending {b.replacesEnding ?? '…'} once an Owner approves it; payments go to the old account until then. It becomes the default only then.
                    </p>
                  ) : null}
                  {b.status === 'approved' && !rows.some((x) => x.replacesId === b.id) ? (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => f.set('bankAccounts', [...rows, { ...emptyBankRow(), replacesId: b.id, shown: b.shown, bankName: b.bankName, branch: b.branch, accountName: b.accountName }])}
                    >
                      Change number or IFSC
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  {b.replacesId !== null ? <p className="small">Replaces {b.shown} once an Owner approves it; payments go to the old account until then.</p> : null}
                  <Fields>
                    <TextIn f={f} path={`${at}.ifsc`} label="IFSC" required upper size="sm" />
                    <TextIn f={f} path={`${at}.bankName`} label="Bank name" required />
                    <TextIn f={f} path={`${at}.branch`} label="Branch" required />
                  </Fields>
                  {suggested && suggested !== b.bankName ? (
                    <p className="small">
                      IFSC {b.ifsc.trim().toUpperCase().slice(0, 4)} is {suggested}.{' '}
                      <button type="button" className="link-button" onClick={() => f.set(`${at}.bankName`, suggested)}>
                        Use “{suggested}”
                      </button>
                    </p>
                  ) : null}
                  <Fields>
                    <TextIn f={f} path={`${at}.accountName`} label="Name on the account" required />
                    <TextIn f={f} path={`${at}.accountNumber`} label="Account number" required inputMode="numeric" />
                    <TextIn f={f} path={`${at}.accountNumberConfirm`} label="Account number again" required inputMode="numeric" hint="Typed twice, so a slip is caught." />
                  </Fields>
                  <ChooseCopy label="Copy of the cancelled cheque or bank letter (optional)" onChosen={(file) => f.set(`${at}.file`, file)} problem={f.error(`${at}.document`)} />
                </>
              )}
              {/* Owner, 13 Nov 2026 (V08): only an approved account can be the default; a pending one (new or a
                  replacement) becomes the default only through an Owner's approval. */}
              {b.id !== null && b.status === 'approved' ? (
                <label className="check">
                  <input type="radio" name="bankDefault" checked={b.isDefault} onChange={() => setDefault(j)} /> Default account for payments
                </label>
              ) : (
                <p className="small muted" role="note" aria-label="Default account">
                  Pending Owner approval — can become default after approval
                </p>
              )}
            </div>
          );
        })}
        <button type="button" className="secondary" onClick={() => f.set('bankAccounts', [...rows, emptyBankRow()])}>
          + Add bank account
        </button>
      </div>
    </Section>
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
  const isTransporter = v.isTransporter;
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
            ...(isTransporter
              ? [
                  { key: 'vehicles', label: `Vehicles (${v.vehicles.filter((x) => x.isActive).length})`, content: <Vehicles v={v} may={may} onChanged={reload} setNotice={setNotice} /> },
                  { key: 'freight', label: `Freight contracts (${v.freightContracts.length})`, content: <FreightContracts v={v} may={may} onChanged={reload} setNotice={setNotice} /> },
                ]
              : []),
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
      <Facts>
        <Fact label={"Code"}>
          <code>{v.code}</code>
        </Fact>
        <Fact label={"Types"}>{v.types.join(', ')}</Fact>
        <Fact label={"GSTIN"}>
          <Registration r={v} />
        </Fact>
        <Fact label={"PAN"}>{v.pan ?? '—'}</Fact>
        <Fact label={v.overseas ? 'Country' : 'State'}>{v.overseas ? `${v.countryName} (GST state code 96, foreign country)` : v.stateName}</Fact>
        <Fact label={"Credit days"}>{v.creditDays}</Fact>
        <Fact label={"MSME"}>{v.msmeUdyam ? `${v.msmeUdyam} · ${v.msmeSize} · ${v.msmeActivity} (information only)` : '—'}</Fact>
        <Fact label={"Tally ledger"}>{v.tallyLedger ?? '—'}</Fact>
        <Fact label={"Added"}>
          {when(v.createdAt)}
          {v.createdBy ? ` by ${v.createdBy}` : ''}
          {v.importBatchId ? ` · from import #${v.importBatchId}` : ''}
        </Fact>
      </Facts>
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
      {may.edit ? addingAddress ? <AddAddress vendor base={`${base}/addresses`} abroad={v.overseas ? v.countryCode : null} onDone={async () => (setAddingAddress(false), await onChanged())} onCancel={() => setAddingAddress(false)} /> : (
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
            {ct.isActive ? null : <Badge kind="off">Inactive</Badge>} <VendorPurposeBadges c={ct} />
            <span className="value-sub"> {contactLine(ct)}</span>
            {may.edit && ct.isActive ? (
              <span className="inline-actions">
                <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `${base}/contacts/${ct.id}/deactivate`, { reason }).then(onChanged)} />
              </span>
            ) : null}
          </li>
        ))}
        {v.contacts.length === 0 ? <li className="muted small">No contact yet.</li> : null}
      </ul>
      <PurposeWarnings warnings={v.purposeWarnings ?? []} />
      {may.edit ? addingContact ? <AddContact path={`${base}/contacts`} international={v.overseas} purposes="vendor" onDone={async () => (setAddingContact(false), await onChanged())} onCancel={() => setAddingContact(false)} /> : (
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

/** Reads a chosen file as base64 for the server (at most 5 MB; the server checks what the file really is). */
export function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('The file could not be read.'));
    r.readAsDataURL(file);
  });
}

const MAX_COPY_BYTES = 5 * 1024 * 1024;

/** The copies of the cancelled cheque or bank letter: open (approvers and the uploader only), or who attached it. */
export function CopyLinks({ documents }: { documents: BankDocument[] }) {
  if (documents.length === 0) return <span className="small muted">No cheque copy attached</span>;
  return (
    <span className="copies">
      {documents.map((d) =>
        d.canOpen ? (
          <a key={d.id} className="small" href={`/bank-documents/${d.id}/${encodeURIComponent(d.fileName)}`} target="_blank" rel="noopener noreferrer">
            Open cheque copy ({d.fileName})
          </a>
        ) : (
          <span key={d.id} className="small muted" title="Only an approver of bank accounts or the person who attached it may open it">
            Cheque copy attached by {d.uploadedBy}
          </span>
        ),
      )}
    </span>
  );
}

function ChooseCopy({ label, onChosen, problem }: { label: string; onChosen: (f: File | null) => void; problem?: string | null }) {
  return (
    <FormField label={label} error={problem} hint="Optional. PDF, JPG or PNG, at most 5 MB.">
      <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" aria-label={label} onChange={(e) => onChosen(e.target.files?.[0] ?? null)} />
    </FormField>
  );
}

function AttachCopy({ accountId, onDone }: { accountId: number; onDone: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!open)
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Attach cheque copy
      </button>
    );
  return (
    <span className="reason-box">
      <ChooseCopy label="Cheque copy file" onChosen={setFile} problem={problem} />
      <button
        type="button"
        className="primary"
        disabled={!file}
        onClick={async () => {
          setProblem(null);
          if (file && file.size > MAX_COPY_BYTES) return setProblem('The file is larger than 5 MB.');
          try {
            await api('POST', `/bank-accounts/${accountId}/documents`, { fileName: file!.name, fileBase64: await readFileBase64(file!) });
            setOpen(false);
            await onDone();
          } catch (err) {
            setProblem(problemText(err));
          }
        }}
      >
        Attach
      </button>
      <button type="button" className="link-button" onClick={() => (setOpen(false), setProblem(null))}>
        Cancel
      </button>
    </span>
  );
}

function BankAccounts({ v, may, me, onChanged, setNotice }: { v: VendorFull; may: Can; me: number; onChanged: () => Promise<void>; setNotice: (s: string) => void }) {
  const [adding, setAdding] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const empty = { bankName: '', branch: '', accountName: '', accountNumber: '', ifsc: '' };
  const f = useForm(empty, (b) => {
    const e: Record<string, string> = {};
    if (!b.bankName.trim()) e.bankName = 'Enter the bank’s name, as on the cancelled cheque.';
    if (!b.branch.trim()) e.branch = 'Enter the branch, as on the cancelled cheque.';
    if (!b.accountName.trim()) e.accountName = 'Enter the name on the account, as on the cancelled cheque.';
    if (!/^[0-9]{9,18}$/.test(b.accountNumber.replace(/\s/g, ''))) e.accountNumber = 'An account number has 9 to 18 digits.';
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(b.ifsc.trim().toUpperCase())) e.ifsc = 'An IFSC has 11 characters: 4 letters, a zero, then 6 letters or digits.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  const suggested = bankFromIfsc(f.value.ifsc);
  return (
    <div>
      <p className="small muted">A new or changed account stays pending until someone other than the person who entered it approves it. No payment can go to an account that is not approved (V08). A copy of the cancelled cheque or bank letter is optional; only an approver and the person who attached it can open it.</p>
      <table>
        <thead>
          <tr>
            <th>Bank and branch</th>
            <th>Name on account</th>
            <th>Account</th>
            <th>IFSC</th>
            <th>Cheque copy</th>
            <th>Status</th>
            <th>Entered by</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {v.bankAccounts.map((b) => (
            <tr key={b.id} className={b.status === 'retired' || b.status === 'rejected' ? 'greyed' : ''}>
              <td>
                {b.bankName}
                <div className="value-sub">{b.branch}</div>
              </td>
              <td>{b.accountName}</td>
              <td>
                <code>{b.accountNumber}</code>
              </td>
              <td>
                <code>{b.ifsc}</code>
              </td>
              <td>
                <CopyLinks documents={b.documents} />
                {may.edit && (b.status === 'pending' || b.status === 'approved') ? <AttachCopy accountId={b.id} onDone={async () => (setNotice('Cheque copy attached.'), await onChanged())} /> : null}
              </td>
              <td>
                <Badge kind={BANK_STATUS[b.status]?.kind}>{BANK_STATUS[b.status]?.label ?? b.status}</Badge>
                {b.isDefault ? <Badge kind="ok">Default</Badge> : null}
                {b.replacesEnding ? <div className="small muted">Replaces the account ending {b.replacesEnding} once approved</div> : null}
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
                    <ActButton label="Approve" kind="primary" run={() => api('POST', `/bank-accounts/${b.id}/approve`, { version: b.version }).then(() => (setNotice('Bank account approved.'), onChanged()))} />
                    <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `/bank-accounts/${b.id}/reject`, { note, version: b.version }).then(onChanged)} />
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
              <td colSpan={8} className="muted">
                No bank account yet.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {may.edit ? adding ? (
        <div className="add-box">
          <Fields>
            <TextIn f={f} path="ifsc" label="IFSC" required upper size="sm" />
            <TextIn f={f} path="bankName" label="Bank name" required hint={suggested && suggested !== f.value.bankName ? undefined : 'As on the cancelled cheque.'} />
            <TextIn f={f} path="branch" label="Branch" required />
          </Fields>
          {suggested && suggested !== f.value.bankName ? (
            <p className="small">
              IFSC {f.value.ifsc.trim().toUpperCase().slice(0, 4)} is {suggested}.{' '}
              <button type="button" className="link-button" onClick={() => f.set('bankName', suggested)}>
                Use “{suggested}”
              </button>
            </p>
          ) : null}
          <Fields>
            <TextIn f={f} path="accountName" label="Name on the account" required />
            <TextIn f={f} path="accountNumber" label="Account number" required inputMode="numeric" />
          </Fields>
          <ChooseCopy label="Copy of the cancelled cheque or bank letter" onChosen={setFile} />
          <Problem message={problem} />
          <div className="form-actions">
            <button
              type="button"
              className="primary"
              disabled={Object.keys(f.clientErrors).length > 0}
              onClick={async () => {
                setProblem(null);
                if (file && file.size > MAX_COPY_BYTES) return setProblem('The copy is larger than 5 MB. Scan it again at a lower resolution.');
                try {
                  const document = file ? { fileName: file.name, fileBase64: await readFileBase64(file) } : null;
                  await api('POST', `/vendors/${v.id}/bank-accounts`, { ...f.value, document });
                  setAdding(false);
                  setFile(null);
                  f.replace(empty);
                  setNotice('Bank account saved. It waits for approval by an Owner (another Owner if you are one).');
                  await onChanged();
                } catch (err) {
                  if (err instanceof ApiError) f.setServerErrors(err.fields);
                  // The copy has no box of its own for a message: its problem is said here.
                  setProblem(err instanceof ApiError && err.fields.document ? err.fields.document : message(err));
                }
              }}
            >
              Save account
            </button>
            <button type="button" className="secondary" onClick={() => (setAdding(false), setFile(null))}>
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

function Vehicles({ v, may, onChanged, setNotice }: { v: VendorFull; may: Can; onChanged: () => Promise<void>; setNotice: (s: string) => void }) {
  const [adding, setAdding] = useState(false);
  const { data: lists } = useLists();
  const f = useForm({ vehicleNo: '', vehicleTypeId: '' }, (x) => {
    const e: Record<string, string> = {};
    const no = x.vehicleNo.toUpperCase().replace(/[\s\-.]/g, '');
    if (!no) e.vehicleNo = 'Enter the vehicle number, for example MH04AB1234.';
    else if (!/^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$/.test(no)) e.vehicleNo = 'A vehicle number looks like MH04AB1234 (state, district, series, 4 digits) or 22BH1234AB.';
    if (!x.vehicleTypeId) e.vehicleTypeId = 'Choose the vehicle type, for example 407 tempo, truck or trailer.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div>
      <p className="small muted">The transporter’s vehicles, picked later on the GRN and the delivery challan. A vehicle sold is deactivated with a reason, never deleted.</p>
      <table>
        <thead>
          <tr>
            <th>Vehicle number</th>
            <th>Type</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {v.vehicles.map((x) => (
            <tr key={x.id} className={x.isActive ? '' : 'greyed'}>
              <td>
                <code>{x.vehicleNo}</code>
              </td>
              <td>{x.vehicleType}</td>
              <td>
                {x.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off">Inactive</Badge>}
                {x.deactivatedReason ? <div className="small muted">{x.deactivatedReason}</div> : null}
              </td>
              <td>{x.isActive && may.edit ? <ReasonAction label="Deactivate" placeholder="Why? e.g. sold" onConfirm={(reason) => api('POST', `/vehicles/${x.id}/deactivate`, { reason }).then(onChanged)} /> : null}</td>
            </tr>
          ))}
          {v.vehicles.length === 0 ? (
            <tr>
              <td colSpan={4} className="muted">
                No vehicle yet.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {may.edit ? adding ? (
        <div className="add-box">
          <Fields>
            <TextIn f={f} path="vehicleNo" label="Vehicle number" required upper placeholder="MH04AB1234" size="sm" />
            <SelectIn f={f} path="vehicleTypeId" label="Vehicle type" required hint="The list is kept on the Lists screen." options={[{ value: '', label: 'Choose…' }, ...choices(lists, 'vehicle_type').map((t) => ({ value: String(t.id), label: t.name }))]} />
          </Fields>
          <Problem message={problem} />
          <div className="form-actions">
            <button
              type="button"
              className="primary"
              disabled={Object.keys(f.clientErrors).length > 0}
              onClick={async () => {
                setProblem(null);
                try {
                  await api('POST', `/vendors/${v.id}/vehicles`, { vehicleNo: f.value.vehicleNo, vehicleTypeId: idOrNull(f.value.vehicleTypeId) });
                  setAdding(false);
                  f.replace({ vehicleNo: '', vehicleTypeId: '' });
                  setNotice('Vehicle added.');
                  await onChanged();
                } catch (err) {
                  if (err instanceof ApiError) f.setServerErrors(err.fields);
                  setProblem(message(err));
                }
              }}
            >
              Save vehicle
            </button>
            <button type="button" className="secondary" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="secondary" onClick={() => setAdding(true)}>
          Add a vehicle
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
                  {c.status === 'draft' && may.finalize ? <ActButton label="Finalize" kind="primary" run={() => api('POST', `/freight-contracts/${c.id}/finalize`, { version: c.version }).then(() => (setNotice('Contract finalized.'), onChanged()))} /> : null}
                  {c.status === 'finalized' && may.finalize ? <ReasonAction label="Reopen" placeholder="Why?" onConfirm={(reason) => api('POST', `/freight-contracts/${c.id}/reopen`, { reason, version: c.version }).then(onChanged)} /> : null}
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
        <TextIn f={f} path="rate" label="Rate (₹)" required inputMode="numeric" size="xs" />
        <TextIn f={f} path="minimumCharge" label="Minimum charge (₹)" inputMode="numeric" size="sm" />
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

/** "Purchase orders" and "Payments & ledger" badges of a vendor's contact (owner, 13 Nov 2026). */
export function VendorPurposeBadges({ c }: { c: { forPurchaseOrders?: boolean; forPayments?: boolean } }) {
  return (
    <>
      {c.forPurchaseOrders ? <Badge kind="info">Purchase orders</Badge> : null} {c.forPayments ? <Badge kind="info">Payments & ledger</Badge> : null}
    </>
  );
}
