// Customers (C01–C17): list, new customer with its plants, view with tabs, edit.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { useForm } from '../masters/form';
import { AddressFields, addressBody, addressErrors, AddressRows, addressText, CheckIn, contactBody, ContactFields, contactErrors, contactLine, ContactRows, contactState, emptyAddress, emptyContact, extraAddressBody, extraAddressErrors, SelectIn, TextIn, type AddressState, type ContactState, type ExtraAddressState, type Purposes } from '../masters/inputs';
import { purposeWarnings } from '../masters/purposes';
import { choices, idOrNull, useCountries, useLists, useSalesPeople, type Country, type ListsReply } from '../masters/lists';
import { ActButton, Badge, Fields, FormField, gstinLooksRight, History, ListPage, ReasonAction, rupees, Section, StatusBadge, Tabs, useStates, when, type State , Fact, Facts } from '../masters/kit';
import { SellingTerms } from './Sales';
import { CorrectGstin, PartyPicker, ReplaceAction, ReplaceLinks, SimilarNames, useSimilarCustomers, type PartyRef } from '../masters/party';
import { decimalText, isPositive, RUPEE_PLACES } from '../masters/decimal';
import { navigate } from '../router';
import { HowToButton } from '../howto/HowTo';
import { Notice, Problem } from '../ui';

// ---------- list ----------

interface CustomerRow {
  id: number;
  code: string;
  legalName: string;
  gstin: string | null;
  stateName: string;
  status: string;
  statusReason: string | null;
  creditHold: boolean;
  plants: number;
  city: string | null;
  phone: string | null;
  credit: string | null;
  limitNeeded: boolean;
  noLimit: boolean;
  linkedByPan: number;
  replacedBy: PartyRef | null;
  overseas: boolean;
  countryCode: string | null;
  countryName: string | null;
  categoryId: number | null;
  categoryName: string | null;
  salesPersonId: number | null;
  salesPersonName: string | null;
  consigneeInIndia: boolean;
}

export function CustomersScreen({ canCreate }: { canCreate: boolean }) {
  const { data: lists } = useLists();
  return (
    <ListPage<CustomerRow>
      endpoint="/customers"
      dataKey="customers"
      noun={['customer', 'customers']}
      searchHint="Search name, code, GSTIN, city or phone"
      greyed={(r) => r.status !== 'active'}
      open={(r) => `/customers/${r.id}`}
      actions={
        <>
          <HowToButton slug="customers" />
          {canCreate ? (
            <button className="primary" type="button" onClick={() => navigate('/customers/new')}>
              Add a customer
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
            { value: 'hold', label: 'On credit hold' },
          ],
        },
        {
          key: 'type',
          label: 'Type',
          options: [
            { value: '', label: 'All' },
            { value: 'registered', label: 'GST registered' },
            { value: 'unregistered', label: 'Unregistered' },
            { value: 'overseas', label: 'Overseas (export)' },
          ],
        },
        {
          key: 'category',
          label: 'Category',
          options: [{ value: '', label: 'All' }, ...choices(lists, 'customer_category').map((c) => ({ value: String(c.id), label: c.name }))],
        },
      ]}
      columns={[
        { key: 'code', label: 'Code', sort: 'code', render: (r) => <code>{r.code}</code>, narrow: true },
        {
          key: 'name',
          label: 'Customer',
          sort: 'name',
          render: (r) => (
            <>
              <strong>{r.legalName}</strong>
              <div className="small muted">
                {r.plants} {r.plants === 1 ? 'plant' : 'plants'}
                {r.categoryName ? ` · ${r.categoryName}` : ''}
                {r.linkedByPan ? ` · linked by PAN to ${r.linkedByPan} more` : ''}
                {r.replacedBy ? ` · replaced by ${r.replacedBy.code} ${r.replacedBy.legalName}` : ''}
              </div>
            </>
          ),
        },
        { key: 'gstin', label: 'GSTIN', render: (r) => <Registration r={r} /> },
        { key: 'state', label: 'State', sort: 'state', render: (r) => (r.overseas ? r.countryName : r.stateName) },
        { key: 'city', label: 'City', render: (r) => r.city ?? '' },
        { key: 'phone', label: 'Phone', render: (r) => r.phone ?? '' },
        { key: 'credit', label: 'Credit', render: (r) => (r.credit === 'Advance' ? <Badge kind="info">Advance</Badge> : (r.credit ?? '')) },
        {
          key: 'status',
          label: 'Status',
          render: (r) => (
            <>
              <StatusBadge status={r.status} reason={r.statusReason} />
              {r.creditHold ? <Badge kind="warn">Credit hold</Badge> : null}
              {r.limitNeeded && !r.replacedBy ? (
                <Badge kind="missing" title="A credit limit is needed before the first order">
                  Credit limit missing
                </Badge>
              ) : null}
              {r.noLimit ? (
                <Badge kind="info" title="An Owner set “No limit” for a plant">
                  No limit
                </Badge>
              ) : null}
            </>
          ),
        },
      ]}
    />
  );
}

// ---------- the form ----------

interface PlantState {
  plantName: string;
  creditBasis: '' | 'credit' | 'advance';
  creditDays: string;
  creditLimit: string;
  noLimit: boolean;
  billing: AddressState;
  deliverySame: boolean;
  delivery: AddressState;
  /** "+ Add contact" (step 2r1): the first is the plant's main contact. */
  contacts: ContactState[];
  /** "+ Add address": more billing or delivery addresses besides the default ones. */
  addresses: ExtraAddressState[];
  tallyLedger: string;
}

type RegistrationKind = 'registered' | 'unregistered' | 'overseas';

interface CustomerState {
  legalName: string;
  registration: RegistrationKind;
  gstin: string;
  stateCode: string;
  countryCode: string;
  categoryId: string;
  salesPersonId: string;
  tallyLedger: string;
  plants: PlantState[];
}

/** Registered (GSTIN), Unregistered (in India) or Overseas — customers (export) and vendors (import) alike. */
export function RegistrationChoice({ f, overseasLabel }: { f: ReturnType<typeof useForm<any>>; overseasLabel: string }) {  // eslint-disable-line @typescript-eslint/no-explicit-any
  return (
    <FormField label="Registration" required error={f.error('registration')}>
      <span className="checks" role="radiogroup" aria-label="Registration">
        {(
          [
            ['registered', 'Registered (GSTIN)'],
            ['unregistered', 'Unregistered (in India)'],
            ['overseas', overseasLabel],
          ] as const
        ).map(([value, label]) => (
          <label key={value}>
            <input type="radio" name="registration" value={value} checked={f.value.registration === value} onChange={() => f.set('registration', value)} /> {label}
          </label>
        ))}
      </span>
    </FormField>
  );
}

/** GSTIN, "Unregistered" or "Overseas · country", for lists and the view. */
export function Registration({ r }: { r: { gstin: string | null; overseas?: boolean; countryName?: string | null } }) {
  if (r.gstin) return <code>{r.gstin}</code>;
  if (r.overseas) return <Badge kind="info">Overseas · {r.countryName}</Badge>;
  return <Badge>Unregistered</Badge>;
}

const emptyPlant = (name = ''): PlantState => ({
  plantName: name,
  creditBasis: '',
  creditDays: '',
  creditLimit: '',
  noLimit: false,
  billing: emptyAddress(),
  deliverySame: true,
  delivery: emptyAddress(),
  contacts: [emptyContact()],
  addresses: [],
  tallyLedger: '',
});

function creditErrors(p: { creditBasis: string; creditDays: string; creditLimit: string; noLimit: boolean }, at: string, e: Record<string, string>): void {
  if (!p.creditBasis) e[`${at}.creditBasis`] = 'Choose Credit or Advance.';
  if (p.creditBasis === 'credit') {
    const d = Number(p.creditDays);
    if (!p.creditDays.trim()) e[`${at}.creditDays`] = 'Enter the credit days.';
    else if (!Number.isInteger(d) || d < 1 || d > 365) e[`${at}.creditDays`] = 'Credit days must be a whole number from 1 to 365.';
  }
  const lim = decimalText(p.creditLimit, RUPEE_PLACES);
  if (lim === 'bad' || (lim !== null && !isPositive(lim))) e[`${at}.creditLimit`] = 'The credit limit is an amount in rupees above 0, with at most 2 decimals, for example 300000 or 300000.50.';
  if (lim && p.noLimit) e[`${at}.creditLimit`] = 'Choose either a credit limit or “No limit”, not both.';
}

function plantErrors(p: PlantState, at: string, e: Record<string, string>, abroad: boolean): void {
  if (!p.plantName.trim()) e[`${at}.plantName`] = 'Enter the plant’s name heading, for example “Pune Precision Dies — Bhosari Plant”.';
  creditErrors(p, at, e);
  addressErrors(p.billing, `${at}.billing`, e, true, abroad);
  if (!p.deliverySame) addressErrors(p.delivery, `${at}.delivery`, e, true, abroad);
  p.contacts.forEach((c, j) => contactErrors(c, `${at}.contacts.${j}`, e, abroad));
  extraAddressErrors(p.addresses, `${at}.addresses`, e, abroad);
}

function customerErrors(c: CustomerState): Record<string, string> {
  const e: Record<string, string> = {};
  if (!c.legalName.trim()) e.legalName = 'Enter the customer’s name.';
  if (c.registration === 'overseas') {
    if (!c.countryCode) e.countryCode = 'Choose the customer’s country (not India).';
  } else if (c.registration === 'unregistered') {
    if (!c.stateCode) e.stateCode = 'Choose the state.';
  } else if (!c.gstin.trim()) e.gstin = 'Enter the GSTIN, or tick Unregistered.';
  else if (c.gstin.trim().length !== 15) e.gstin = `A GSTIN has 15 characters; this one has ${c.gstin.trim().length}.`;
  else if (!gstinLooksRight(c.gstin.trim())) e.gstin = 'GSTIN check digit wrong — please look for a typing mistake.';
  const names = new Map<string, number>();
  c.plants.forEach((p, i) => {
    plantErrors(p, `plants.${i}`, e, c.registration === 'overseas');
    const k = p.plantName.trim().toLowerCase();
    if (k && names.has(k)) e[`plants.${i}.plantName`] = `Two plants have the same name (plant ${names.get(k)! + 1} and plant ${i + 1}).`;
    names.set(k, i);
  });
  return e;
}

function plantBody(p: PlantState, abroad: boolean) {
  return {
    plantName: p.plantName,
    creditBasis: p.creditBasis || null,
    creditDays: p.creditBasis === 'credit' ? p.creditDays : null,
    creditLimit: (decimalText(p.creditLimit, RUPEE_PLACES) as string | null) ?? null,
    noLimit: p.noLimit,
    billing: addressBody(p.billing, abroad),
    deliverySameAsBilling: p.deliverySame,
    delivery: p.deliverySame ? null : addressBody(p.delivery, abroad),
    contacts: p.contacts.map(contactBody),
    addresses: extraAddressBody(p.addresses, abroad),
    tallyLedger: p.tallyLedger || null,
  };
}

interface GstinInfo {
  problem: string | null;
  stateName?: string;
  pan?: string;
  existing?: { id: number; code: string; legalName: string; message: string } | null;
  samePan?: { id: number; code: string; legalName: string; stateName: string; gstin: string }[];
}

function useGstinInfo(gstin: string, endpoint: string): GstinInfo | null {
  const [info, setInfo] = useState<GstinInfo | null>(null);
  useEffect(() => {
    const g = gstin.trim().toUpperCase();
    setInfo(null);
    if (g.length !== 15 || !gstinLooksRight(g)) return;
    let live = true;
    api<GstinInfo>('GET', `${endpoint}?gstin=${encodeURIComponent(g)}`)
      .then((r) => live && setInfo(r))
      .catch(() => live && setInfo(null));
    return () => {
      live = false;
    };
  }, [gstin, endpoint]);
  return info;
}

export function GstinBlock({ f, info, kind }: { f: ReturnType<typeof useForm<any>>; info: GstinInfo | null; kind: 'customer' | 'vendor' }) {  // eslint-disable-line @typescript-eslint/no-explicit-any
  const clash = info?.existing?.message;
  return (
    <>
      <TextIn f={f} path="gstin" label="GSTIN" required upper placeholder="15 characters" size="md" hint="State and PAN are filled in from it." />
      {clash ? (
        <p className="field-error" role="alert">
          {clash}{' '}
          <a href={`/${kind}s/${info!.existing!.id}`} onClick={(e) => (e.preventDefault(), navigate(`/${kind}s/${info!.existing!.id}`))}>
            Open it
          </a>
        </p>
      ) : null}
      {info && !info.problem ? (
        <p className="filled small">
          State: <strong>{info.stateName}</strong> · PAN: <strong>{info.pan}</strong>
          {info.samePan?.length ? (
            <span className="linked">
              {' '}
              · Same PAN, linked: {info.samePan.map((s) => `${s.legalName} (${s.stateName}, ${s.code})`).join(', ')}
            </span>
          ) : null}
        </p>
      ) : null}
    </>
  );
}

/** A plant on the customer's edit form (step 2r1): saved (id) — its contacts and new addresses — or new (id null). */
type EditPlant = PlantState & { id: number | null; siteNo: number };

interface Abroad {
  /** The overseas customer's country, or null for a customer in India. */
  country: string | null;
  countries: Country[];
}

function PlantFields({ f, at, states, isOwner, onRemove, index, abroad, lists }: { f: ReturnType<typeof useForm<any>>; at: string; states: State[]; isOwner: boolean; onRemove?: () => void; index: number; abroad: Abroad; lists: ListsReply | null }) {  // eslint-disable-line @typescript-eslint/no-explicit-any
  const p = at.split('.').reduce((o: any, k) => o?.[k], f.value) as PlantState;  // eslint-disable-line @typescript-eslint/no-explicit-any
  return (
    <div className="plant-box">
      <div className="plant-head">
        <strong>Plant {index + 1}</strong>
        {onRemove ? (
          <button type="button" className="link-button" onClick={onRemove}>
            Remove this plant
          </button>
        ) : null}
      </div>
      <TextIn f={f} path={`${at}.plantName`} label="Plant name heading" required wide placeholder="e.g. Pune Precision Dies — Bhosari Plant" />
      <h4>Credit terms</h4>
      <Fields>
        <SelectIn f={f} path={`${at}.creditBasis`} label="Payment" required options={[{ value: '', label: 'Choose…' }, { value: 'credit', label: 'Credit' }, { value: 'advance', label: 'Advance (pays before delivery)' }]} />
        {p.creditBasis === 'credit' ? <TextIn f={f} path={`${at}.creditDays`} label="Credit days" required inputMode="numeric" size="xs" /> : null}
        <TextIn f={f} path={`${at}.creditLimit`} label="Credit limit (₹)" inputMode="numeric" size="sm" hint={p.noLimit ? undefined : 'Needed before the first order.'} />
        {isOwner ? <CheckIn f={f} path={`${at}.noLimit`} label="No limit (Owner only)" /> : null}
      </Fields>
      <h4>Billing address</h4>
      <AddressFields f={f} at={`${at}.billing`} states={states} required abroad={abroad.country !== null} countries={abroad.countries} ownCountry={abroad.country ?? undefined} />
      <CheckIn f={f} path={`${at}.deliverySame`} label="Deliver to the billing address" />
      {!p.deliverySame ? (
        <>
          <h4>Delivery address</h4>
          <AddressFields f={f} at={`${at}.delivery`} states={states} required showState abroad={abroad.country !== null} countries={abroad.countries} ownCountry={abroad.country ?? undefined} consignee />
        </>
      ) : null}
      <h4>Other addresses</h4>
      <AddressRows f={f} at={`${at}.addresses`} states={states} abroad={abroad.country !== null} countries={abroad.countries} ownCountry={abroad.country ?? undefined} />
      <h4>Contacts</h4>
      <ContactRows f={f} at={`${at}.contacts`} lists={lists} international={abroad.country !== null} purposes />
      <TextIn f={f} path={`${at}.tallyLedger`} label="Tally ledger for this plant (only if you keep plant-wise ledgers)" />
    </div>
  );
}

export function CustomerNewScreen({ isOwner }: { isOwner: boolean }) {
  const states = useStates();
  const countries = useCountries();
  const people = useSalesPeople();
  const { data: lists } = useLists();
  const [transporter, setTransporter] = useState<PartyRef | null>(null);
  const f = useForm<CustomerState>(
    { legalName: '', registration: 'registered', gstin: '', stateCode: '', countryCode: '', categoryId: '', salesPersonId: '', tallyLedger: '', plants: [emptyPlant()] },
    customerErrors,
  );
  const overseas = f.value.registration === 'overseas';
  const abroad: Abroad = { country: overseas ? f.value.countryCode : null, countries };
  const info = useGstinInfo(f.value.registration === 'registered' ? f.value.gstin : '', '/customers/gstin-check');
  const similar = useSimilarCustomers(f.value.legalName);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const blocked = Boolean(info?.existing);
  const valid = Object.keys(f.clientErrors).length === 0 && !blocked;

  // The first plant's name heading starts as the customer's name.
  const first = f.value.plants[0]!;
  function setName(v: string) {
    if (first.plantName === '' || first.plantName === f.value.legalName) f.set('plants.0.plantName', v);
    f.set('legalName', v);
  }

  async function save() {
    f.setSubmitted(true);
    if (!valid) return;
    setBusy(true);
    setProblem(null);
    try {
      const c = f.value;
      const r = await api<{ id: number }>('POST', '/customers', {
        legalName: c.legalName,
        unregistered: c.registration === 'unregistered',
        overseas: c.registration === 'overseas',
        gstin: c.registration === 'registered' ? c.gstin : null,
        stateCode: c.registration === 'unregistered' ? c.stateCode : null,
        countryCode: c.registration === 'overseas' ? c.countryCode : null,
        categoryId: idOrNull(c.categoryId),
        salesPersonId: idOrNull(c.salesPersonId),
        preferredTransporterId: transporter?.id ?? null,
        tallyLedger: c.tallyLedger || null,
        plants: c.plants.map((p) => plantBody(p, c.registration === 'overseas')),
      });
      navigate(`/customers/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) f.setServerErrors(err.fields);
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="card card-wide master-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Section title="Customer">
        <FormField label="Customer name (as on the GST certificate)" required error={f.error('legalName')} wide>
          <input type="text" name="legalName" value={f.value.legalName} onChange={(e) => setName(e.target.value)} onBlur={() => f.touch('legalName')} />
        </FormField>
        <SimilarNames kind="customer" similar={similar} />
        <RegistrationChoice f={f} overseasLabel="Overseas (export)" />
        {f.value.registration === 'unregistered' ? (
          <SelectIn f={f} path="stateCode" label="State" required options={[{ value: '', label: 'Choose…' }, ...states.filter((s) => s.code !== '96').map((s) => ({ value: s.code, label: s.name }))]} />
        ) : overseas ? (
          <>
            <SelectIn f={f} path="countryCode" label="Country" required options={[{ value: '', label: 'Choose…' }, ...countries.filter((c) => c.code !== 'IN').map((c) => ({ value: c.code, label: c.name }))]} />
            <p className="small muted">No GSTIN and no PAN. GST state code 96 (foreign country). How exports are taxed and invoiced (LUT, IGST, currency) is still to be decided with the CA.</p>
          </>
        ) : (
          <GstinBlock f={f} info={info} kind="customer" />
        )}
        <Fields>
          <SelectIn f={f} path="categoryId" label="Customer category" options={[{ value: '', label: '—' }, ...choices(lists, 'customer_category').map((c) => ({ value: String(c.id), label: c.name }))]} />
          <SelectIn f={f} path="salesPersonId" label="Sales person" options={[{ value: '', label: '—' }, ...people.map((p) => ({ value: String(p.id), label: p.name }))]} />
        </Fields>
      </Section>
      <Section title={f.value.plants.length === 1 ? 'Plant' : `Plants (${f.value.plants.length})`} aside="Each plant has its own addresses, contact and credit terms.">
        {f.value.plants.map((_, i) => (
          <PlantFields
            key={i}
            f={f}
            at={`plants.${i}`}
            index={i}
            states={states}
            isOwner={isOwner}
            abroad={abroad}
            lists={lists}
            onRemove={i > 0 ? () => f.set('plants', f.value.plants.filter((__, j) => j !== i)) : undefined}
          />
        ))}
        <button type="button" className="secondary" onClick={() => f.set('plants', [...f.value.plants, emptyPlant()])}>
          + Add plant
        </button>
        <PurposeWarnings warnings={purposeWarnings(f.value.plants.map((p, i) => ({ plantName: p.plantName || `Plant ${i + 1}`, contacts: p.contacts })))} />
      </Section>
      <Section title="Other">
        <Fields>
          <PartyPicker kind="vendor" type="transporter" label="Preferred transporter (fills the sales order)" value={transporter} onChange={setTransporter} />
          <TextIn f={f} path="tallyLedger" label="Tally ledger name" hint="Exactly as in Tally. Optional." />
        </Fields>
      </Section>
      <Problem message={problem} />
      <div className="form-actions">
        <button className="primary" type="submit" disabled={!valid || busy}>
          Save customer
        </button>
        <button className="secondary" type="button" onClick={() => navigate('/customers')}>
          Cancel
        </button>
        {!valid ? <span className="small muted">{blocked ? 'This GSTIN already belongs to a customer.' : 'Fill the fields marked * to save.'}</span> : null}
      </div>
    </form>
  );
}

/** Step 2r1: a soft warning about contact purposes — never stops a save. */
export function PurposeWarnings({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <div className="notice notice-warn" role="status" aria-label="Contact purposes">
      <strong>Please check (you can still save):</strong>
      <ul>
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </div>
  );
}

/** "Invoice & DC" and "Outstanding & Ledger" badges of a customer's contact (step 2r1). */
export function PurposeBadges({ c }: { c: { forInvoice?: boolean; forOutstanding?: boolean } }) {
  return (
    <>
      {c.forInvoice ? <Badge kind="info">Invoice & DC</Badge> : null} {c.forOutstanding ? <Badge kind="info">Outstanding & Ledger</Badge> : null}
    </>
  );
}

// ---------- view ----------

interface Address {
  id: number;
  kind: 'billing' | 'delivery';
  isDefault: boolean;
  line1: string;
  line2: string | null;
  city: string;
  pincode: string | null;
  postalCode: string | null;
  stateName: string | null;
  countryName: string | null;
  isActive: boolean;
  consigneeInIndia: boolean;
}
interface Contact {
  id: number;
  name: string;
  designationId: number | null;
  forInvoice: boolean;
  forOutstanding: boolean;
  designation: string | null;
  mobile: string | null;
  whatsapp: string | null;
  email: string | null;
  isPrimary: boolean;
  isActive: boolean;
}
interface Plant {
  id: number;
  siteNo: number;
  plantName: string;
  isActive: boolean;
  creditBasis: 'credit' | 'advance';
  creditDays: number | null;
  creditLimit: string | null;
  noLimit: boolean;
  noLimitApprovedBy: string | null;
  tallyLedger: string | null;
  addresses: Address[];
  contacts: Contact[];
}
interface ChangeRequest {
  id: number;
  /** The version on screen, sent back with the decision: a record changed since is refused (013). */
  version: string;
  entity: string;
  entityId: number;
  kind: string;
  proposed: Record<string, unknown>;
  reason: string;
  status: string;
  requestedAt: string;
  requestedBy: string;
  requestedById: number;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}
interface CustomerFull extends Omit<CustomerRow, 'plants'> {
  pan: string | null;
  unregistered: boolean;
  creditHoldReason: string | null;
  creditHoldBy: string | null;
  creditHoldAt: string | null;
  createdAt: string;
  createdBy: string | null;
  importBatchId: number | null;
  preferredTransporterId: number | null;
  preferredTransporterName: string | null;
  preferredTransporterCode: string | null;
  tallyLedger: string | null;
  plants: Plant[];
  requests: ChangeRequest[];
  linked: { id: number; code: string; legalName: string; gstin: string; stateName: string; status: string }[];
  replaces: PartyRef[];
  inUse: string | null;
  /** Step 2r1: soft warnings about contact purposes. */
  purposeWarnings?: string[];
}
interface Can {
  edit: boolean;
  approve: boolean;
  releaseHold: boolean;
  history: boolean;
  noLimit: boolean;
  correctGstin: boolean;
  replace: boolean;
}

export function creditText(p: { creditBasis: string; creditDays: number | null; creditLimit: string | number | null; noLimit: boolean }): string {
  if (p.creditBasis === 'advance') return 'Advance';
  return `${p.creditDays} days · ${p.noLimit ? 'No limit' : p.creditLimit ? `limit ${rupees(p.creditLimit)}` : 'credit limit missing'}`;
}

function describeRequest(r: ChangeRequest): string {
  if (r.kind === 'reactivate') return 'Make the customer active again';
  const p = r.proposed as { creditBasis: string; creditDays: number | null; creditLimit: string | number | null; noLimit: boolean };
  return `Credit terms → ${creditText(p)}`;
}

export function CustomerViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{ customer: CustomerFull; may: Can; me: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await api('GET', `/customers/${id}`));
      setProblem(null);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function act(path: string, body: unknown, done: string) {
    const r = await api<{ applied?: boolean }>('POST', path, body);
    setNotice(r.applied === false ? 'Sent for approval by an Owner or the Accounts head.' : done);
    await reload();
  }

  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const { customer: c, may, me } = data;
  const pending = c.requests.filter((r) => r.status === 'pending');

  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/customers" onClick={(e) => (e.preventDefault(), navigate('/customers'))}>
              Customers
            </a>{' '}
            / <code>{c.code}</code>
          </div>
          <h2>{c.legalName}</h2>
          <div>
            <StatusBadge status={c.status} reason={c.statusReason} />
            {c.statusReason ? <span className="small muted status-reason">{c.statusReason}</span> : null}
            {c.creditHold ? (
              <Badge kind="warn" title={c.creditHoldReason ?? undefined}>
                Credit hold: {c.creditHoldReason}
              </Badge>
            ) : null}
            {c.limitNeeded && !c.replacedBy ? <Badge kind="missing">Credit limit missing — needed before the first order</Badge> : null}
            {c.overseas ? <Badge kind="info">Overseas (export) · {c.countryName}</Badge> : null}
            {c.consigneeInIndia ? <Badge kind="info" title="A delivery address of this overseas customer is in India">Consignee in India</Badge> : null}
          </div>
          <ReplaceLinks kind="customer" replacedBy={c.replacedBy} replaces={c.replaces} />
        </div>
        <div className="view-actions">
          <button type="button" className="secondary" onClick={() => navigate(`/customers/${c.id}/360`)}>Customer 360</button>
        </div>
        {may.edit ? (
          <div className="view-actions">
            <button type="button" className="secondary" onClick={() => navigate(`/customers/${c.id}/edit`)}>
              Edit
            </button>
            {c.status === 'active' ? (
              <>
                <ReasonAction label="Block" kind="danger" placeholder="Why? e.g. cheque bounced 12 Oct" onConfirm={(reason) => act(`/customers/${c.id}/status`, { status: 'blocked', reason }, 'Blocked. Nobody can choose this customer on a new document.')} />
                <ReasonAction label="Make inactive" placeholder="Why?" onConfirm={(reason) => act(`/customers/${c.id}/status`, { status: 'inactive', reason }, 'Made inactive.')} />
              </>
            ) : pending.some((r) => r.kind === 'reactivate') || c.replacedBy ? null : (
              <ReasonAction
                label={may.noLimit ? 'Make active again' : 'Ask to make active again'}
                kind="primary"
                placeholder="Why? e.g. payment received"
                onConfirm={(reason) => act(`/customers/${c.id}/reactivate`, { reason }, 'Active again.')}
              />
            )}
            {c.creditHold ? (
              may.releaseHold ? <ReasonAction label="Release credit hold" placeholder="Why?" onConfirm={(reason) => act(`/customers/${c.id}/release-hold`, { reason }, 'Credit hold released.')} /> : null
            ) : (
              <ReasonAction label="Put on credit hold" placeholder="Why?" onConfirm={(reason) => act(`/customers/${c.id}/hold`, { reason }, 'On credit hold: new orders, challans and invoices are stopped.')} />
            )}
          </div>
        ) : null}
      </div>
      {((may.edit || may.replace) && !c.replacedBy) || (may.correctGstin && c.gstin && !c.inUse && !c.replacedBy) ? (
        <div className="row card card-wide party-changes">
          {(may.edit || may.replace) && !c.replacedBy ? (
            <ReplaceAction
              allowed={may.replace}
              kind="customer"
              self={c}
              onDone={async (n) => {
                setNotice(`${c.code} is now inactive and replaced by ${n.code} ${n.legalName}. Old documents keep working; new ones use ${n.code}.`);
                await reload();
              }}
            />
          ) : null}
          {may.correctGstin && c.gstin && !c.inUse && !c.replacedBy ? (
            <CorrectGstin
              kind="customer"
              id={c.id}
              current={c.gstin}
              onDone={async () => {
                setNotice('GSTIN corrected. The change and its reason are in the History tab.');
                await reload();
              }}
            />
          ) : null}
        </div>
      ) : null}
      {notice ? <Notice>{notice}</Notice> : null}
      <PurposeWarnings warnings={c.purposeWarnings ?? []} />
      <Problem message={problem} />
      <div className="card card-wide">
        <Tabs
          tabs={[
            { key: 'details', label: 'Details', content: <CustomerDetails c={c} may={may} me={me} onChanged={reload} setNotice={setNotice} /> },
            { key: 'plants', label: `Plants (${c.plants.length})`, content: <CustomerPlants c={c} may={may} onChanged={reload} setNotice={setNotice} /> },
            { key: 'selling', label: 'Selling terms', content: <SellingTerms customerId={c.id} /> },
            ...(may.history ? [{ key: 'history', label: 'History', content: <History endpoint={`/customers/${c.id}/history`} /> }] : []),
          ]}
        />
      </div>
    </div>
  );
}

export function RequestList({
  requests,
  may,
  me,
  onChanged,
  describe,
  path = '/change-requests',
}: {
  requests: ChangeRequest[];
  may: { approve: boolean };
  me: number;
  onChanged: () => Promise<void>;
  describe: (r: ChangeRequest) => string;
  path?: string;
}) {
  if (requests.length === 0) return <p className="muted small">No requests.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Request</th>
          <th>Asked by</th>
          <th>Reason</th>
          <th>Status</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {requests.map((r) => (
          <tr key={r.id}>
            <td>{describe(r)}</td>
            <td className="small">
              {r.requestedBy}
              <br />
              {when(r.requestedAt)}
            </td>
            <td className="small">{r.reason}</td>
            <td>
              {r.status === 'pending' ? <Badge kind="warn">Waiting for approval</Badge> : <Badge kind={r.status === 'approved' ? 'ok' : 'off'}>{r.status === 'approved' ? 'Approved' : 'Rejected'}</Badge>}
              {r.decidedBy ? (
                <div className="small muted">
                  {r.decidedBy}
                  {r.decisionNote ? `: ${r.decisionNote}` : ''}
                </div>
              ) : null}
            </td>
            <td>
              {r.status === 'pending' && may.approve && r.requestedById !== me ? (
                <span className="row">
                  <ActButton label="Approve" kind="primary" run={() => api('POST', `${path}/${r.id}/approve`, { version: r.version }).then(onChanged)} />
                  <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `${path}/${r.id}/reject`, { note, version: r.version }).then(onChanged)} />
                </span>
              ) : r.status === 'pending' && r.requestedById === me ? (
                <span className="small muted">Someone else approves it.</span>
              ) : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CustomerDetails({ c, may, me, onChanged }: { c: CustomerFull; may: Can; me: number; onChanged: () => Promise<void>; setNotice: (s: string) => void }) {
  return (
    <div className="details">
      <Facts>
        <Fact label={"Code"}>
          <code>{c.code}</code>
        </Fact>
        <Fact label={"GSTIN"}>
          <Registration r={c} />
        </Fact>
        <Fact label={"PAN"}>{c.pan ?? '—'}</Fact>
        <Fact label={c.overseas ? 'Country' : 'State'}>{c.overseas ? `${c.countryName} (GST state code 96, foreign country)` : c.stateName}</Fact>
        <Fact label={"Category"}>{c.categoryName ?? '—'}</Fact>
        <Fact label={"Sales person"}>{c.salesPersonName ?? '—'}</Fact>
        <Fact label={"Preferred transporter"}>{c.preferredTransporterName ? `${c.preferredTransporterName} (${c.preferredTransporterCode})` : '—'}</Fact>
        <Fact label={"Tally ledger"}>{c.tallyLedger ?? '—'}</Fact>
        <Fact label={"Added"}>
          {when(c.createdAt)}
          {c.createdBy ? ` by ${c.createdBy}` : ''}
          {c.importBatchId ? ` · from import #${c.importBatchId}` : ''}
        </Fact>
      </Facts>
      <h3>Same PAN in other states (linked)</h3>
      {c.linked.length === 0 ? (
        <p className="muted small">None.</p>
      ) : (
        <ul className="plain">
          {c.linked.map((l) => (
            <li key={l.id}>
              <a href={`/customers/${l.id}`} onClick={(e) => (e.preventDefault(), navigate(`/customers/${l.id}`))}>
                {l.legalName}
              </a>{' '}
              — {l.stateName}, <code>{l.gstin}</code> ({l.code}) <StatusBadge status={l.status} />
            </li>
          ))}
        </ul>
      )}
      <h3>Requests</h3>
      <RequestList requests={c.requests} may={may} me={me} onChanged={onChanged} describe={describeRequest} />
    </div>
  );
}

function CustomerPlants({ c, may, onChanged, setNotice }: { c: CustomerFull; may: Can; onChanged: () => Promise<void>; setNotice: (s: string) => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <div>
      {c.plants.map((p) => (
        <PlantCard key={p.id} c={c} p={p} may={may} onChanged={onChanged} setNotice={setNotice} />
      ))}
      {may.edit ? adding ? <AddPlant c={c} isOwner={may.noLimit} onDone={async () => (setAdding(false), setNotice('Plant added.'), await onChanged())} onCancel={() => setAdding(false)} /> : (
        <button type="button" className="secondary" onClick={() => setAdding(true)}>
          Add a plant
        </button>
      ) : null}
    </div>
  );
}

function AddPlant({ c, isOwner, onDone, onCancel }: { c: CustomerFull; isOwner: boolean; onDone: () => Promise<void>; onCancel: () => void }) {
  const states = useStates();
  const countries = useCountries();
  const { data: lists } = useLists();
  const f = useForm<{ plant: PlantState }>({ plant: emptyPlant() }, (v) => {
    const e: Record<string, string> = {};
    plantErrors(v.plant, 'plant', e, c.overseas);
    const taken = c.plants.find((p) => p.plantName.trim().toLowerCase() === v.plant.plantName.trim().toLowerCase());
    if (taken) e['plant.plantName'] = `This customer already has a plant called “${taken.plantName}”. Give the new plant its own name.`;
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  const valid = Object.keys(f.clientErrors).length === 0;
  return (
    <form
      className="add-box"
      onSubmit={async (e) => {
        e.preventDefault();
        f.setSubmitted(true);
        if (!valid) return;
        try {
          await api('POST', `/customers/${c.id}/plants`, plantBody(f.value.plant, c.overseas));
          await onDone();
        } catch (err) {
          if (err instanceof ApiError) f.setServerErrors(err.fields);
          setProblem(message(err));
        }
      }}
    >
      <h3>New plant</h3>
      <PlantFields f={f} at="plant" index={c.plants.length} states={states} isOwner={isOwner} abroad={{ country: c.overseas ? c.countryCode : null, countries }} lists={lists} />
      <Problem message={problem} />
      <div className="form-actions">
        <button className="primary" type="submit" disabled={!valid}>
          Save plant
        </button>
        <button className="secondary" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PlantCard({ c, p, may, onChanged, setNotice }: { c: CustomerFull; p: Plant; may: Can; onChanged: () => Promise<void>; setNotice: (s: string) => void }) {
  const [editingTerms, setEditingTerms] = useState(false);
  const [addingAddress, setAddingAddress] = useState(false);
  const [addingContact, setAddingContact] = useState(false);
  const pending = c.requests.find((r) => r.status === 'pending' && r.entity === 'customer_site' && r.entityId === p.id);
  const base = `/customers/${c.id}`;
  return (
    <section className={`plant-card${p.isActive ? '' : ' greyed'}`}>
      <header className="plant-head">
        <div>
          <h3>{p.plantName}</h3>
          <span className="value-sub">
            {c.code}/{String(p.siteNo).padStart(2, '0')}
          </span>{' '}
          {p.isActive ? null : <Badge kind="off">Inactive</Badge>}
          {p.tallyLedger ? <Badge>Tally: {p.tallyLedger}</Badge> : null}
        </div>
        {may.edit ? (
          <div className="row">
            <ReasonAction label="Rename" confirmLabel="Save name" placeholder="New plant name" onConfirm={(name) => api('PUT', `${base}/plants/${p.id}`, { plantName: name, isActive: p.isActive }).then(onChanged)} />
            {p.isActive ? (
              <ReasonAction label="Deactivate plant" placeholder="Why?" onConfirm={(reason) => api('PUT', `${base}/plants/${p.id}`, { plantName: p.plantName, isActive: false, reason }).then(onChanged)} />
            ) : (
              <ActButton label="Make plant active" run={() => api('PUT', `${base}/plants/${p.id}`, { plantName: p.plantName, isActive: true }).then(onChanged)} />
            )}
          </div>
        ) : null}
      </header>
      <div className="plant-grid">
        <div>
          <h4>Credit terms</h4>
          <p>
            {creditText(p)}
            {p.noLimit && p.noLimitApprovedBy ? <span className="value-sub"> (approved by {p.noLimitApprovedBy})</span> : null}
          </p>
          {pending ? (
            <p className="small">
              <Badge kind="warn">Waiting for approval</Badge> {describeRequest(pending)} — asked by {pending.requestedBy}
            </p>
          ) : may.edit && !editingTerms ? (
            <button type="button" className="secondary" onClick={() => setEditingTerms(true)}>
              Change credit terms
            </button>
          ) : null}
          {editingTerms ? (
            <CreditTermsForm
              p={p}
              isOwner={may.noLimit}
              onCancel={() => setEditingTerms(false)}
              onSave={async (body) => {
                const r = await api<{ applied: boolean }>('POST', `${base}/plants/${p.id}/credit-terms`, body);
                setEditingTerms(false);
                setNotice(r.applied ? 'Credit terms changed.' : 'Sent for approval by an Owner or the Accounts head.');
                await onChanged();
              }}
            />
          ) : null}
        </div>
        <div>
          <h4>Addresses</h4>
          <ul className="plain">
            {p.addresses.map((a) => (
              <li key={a.id} className={a.isActive ? '' : 'greyed'}>
                <Badge>{a.kind === 'billing' ? 'Billing' : 'Delivery'}</Badge>
                {a.isDefault ? <Badge kind="ok">Default</Badge> : null}
                {a.consigneeInIndia ? <Badge kind="info" title="The bill goes abroad; the goods go to this address in India. GST treatment: still to be decided with the CA.">Consignee in India</Badge> : null}
                {a.isActive ? null : <Badge kind="off">Inactive</Badge>} {addressText(a)}
                {may.edit && a.isActive && !a.isDefault ? (
                  <span className="row inline-actions">
                    <ActButton label="Make default" kind="link-button" run={() => api('POST', `${base}/addresses/${a.id}/default`, {}).then(onChanged)} />
                    <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `${base}/addresses/${a.id}/deactivate`, { reason }).then(onChanged)} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {may.edit ? addingAddress ? <AddAddress base={`${base}/plants/${p.id}/addresses`} abroad={c.overseas ? c.countryCode : null} consignee onDone={async () => (setAddingAddress(false), await onChanged())} onCancel={() => setAddingAddress(false)} /> : (
            <button type="button" className="secondary" onClick={() => setAddingAddress(true)}>
              Add an address
            </button>
          ) : null}
        </div>
        <div>
          <h4>Contacts</h4>
          <ul className="plain">
            {p.contacts.map((ct) => (
              <li key={ct.id} className={ct.isActive ? '' : 'greyed'}>
                {ct.name}
                {ct.isPrimary ? <Badge kind="ok">Main</Badge> : null}
                <PurposeBadges c={ct} />
                {ct.isActive ? null : <Badge kind="off">Inactive</Badge>}
                <span className="value-sub"> {contactLine(ct)}</span>
                {may.edit && ct.isActive ? (
                  <span className="inline-actions">
                    <ReasonAction label="Deactivate" placeholder="Why? e.g. left the company" onConfirm={(reason) => api('POST', `${base}/contacts/${ct.id}/deactivate`, { reason }).then(onChanged)} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {may.edit ? addingContact ? <AddContact path={`${base}/plants/${p.id}/contacts`} international={c.overseas} purposes onDone={async () => (setAddingContact(false), await onChanged())} onCancel={() => setAddingContact(false)} /> : (
            <button type="button" className="secondary" onClick={() => setAddingContact(true)}>
              Add a contact
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function CreditTermsForm({ p, isOwner, onSave, onCancel }: { p: Plant; isOwner: boolean; onSave: (body: unknown) => Promise<void>; onCancel: () => void }) {
  const f = useForm(
    { terms: { creditBasis: p.creditBasis as string, creditDays: p.creditDays ? String(p.creditDays) : '', creditLimit: p.creditLimit ? String(p.creditLimit) : '', noLimit: p.noLimit, reason: '' } },
    (v) => {
      const e: Record<string, string> = {};
      creditErrors(v.terms, 'terms', e);
      if (!v.terms.reason.trim()) e['terms.reason'] = 'Give a reason for the change.';
      return e;
    },
  );
  const [problem, setProblem] = useState<string | null>(null);
  const t = f.value.terms;
  return (
    <div className="add-box">
      <Fields>
        <SelectIn f={f} path="terms.creditBasis" label="Payment" required options={[{ value: 'credit', label: 'Credit' }, { value: 'advance', label: 'Advance' }]} />
        {t.creditBasis === 'credit' ? <TextIn f={f} path="terms.creditDays" label="Credit days" required inputMode="numeric" size="xs" /> : null}
        <TextIn f={f} path="terms.creditLimit" label="Credit limit (₹)" inputMode="numeric" size="sm" />
        {isOwner ? <CheckIn f={f} path="terms.noLimit" label="No limit (Owner only)" /> : null}
      </Fields>
      <TextIn f={f} path="terms.reason" label="Reason" required wide />
      <p className="small muted">{isOwner ? 'As an Owner, your change applies at once.' : 'An Owner or the Accounts head approves it before it applies.'}</p>
      <Problem message={problem} />
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={Object.keys(f.clientErrors).length > 0}
          onClick={async () => {
            try {
              await onSave({ creditBasis: t.creditBasis, creditDays: t.creditBasis === 'credit' ? t.creditDays : null, creditLimit: (decimalText(t.creditLimit, RUPEE_PLACES) as string | null) ?? null, noLimit: t.noLimit, reason: t.reason });
            } catch (err) {
              if (err instanceof ApiError) f.setServerErrors(err.fields);
              setProblem(message(err));
            }
          }}
        >
          {isOwner ? 'Change terms' : 'Ask for approval'}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** `abroad`: the overseas customer's country — its addresses are abroad; null in India. */
/** `consignee`: an overseas customer's delivery address may be in India (not a billing one). */
export function AddAddress({ base, onDone, onCancel, vendor, abroad = null, consignee = false }: { base: string; onDone: () => Promise<void>; onCancel: () => void; vendor?: boolean; abroad?: string | null; consignee?: boolean }) {
  const states = useStates();
  const countries = useCountries();
  const f = useForm({ kind: 'billing', isDefault: false, address: emptyAddress() }, (v) => {
    const e: Record<string, string> = {};
    addressErrors(v.address, 'address', e, true, abroad !== null);
    if (abroad !== null && v.address.countryCode === 'IN' && v.kind !== 'delivery') e['address.countryCode'] = 'Only a delivery address of an overseas customer may be in India.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="add-box">
      <Fields>
        {vendor ? null : <SelectIn f={f} path="kind" label="Kind" options={[{ value: 'billing', label: 'Billing' }, { value: 'delivery', label: 'Delivery' }]} />}
        <CheckIn f={f} path="isDefault" label="Make it the default" />
      </Fields>
      <AddressFields f={f} at="address" states={states} required showState abroad={abroad !== null} countries={countries} ownCountry={abroad ?? undefined} consignee={consignee && f.value.kind === 'delivery'} party={vendor ? 'vendor' : 'customer'} />
      <Problem message={problem} />
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={Object.keys(f.clientErrors).length > 0}
          onClick={async () => {
            try {
              const address = addressBody(f.value.address, abroad !== null);
              await api('POST', base, vendor ? { address, isDefault: f.value.isDefault } : { ...f.value, address });
              await onDone();
            } catch (err) {
              if (err instanceof ApiError) f.setServerErrors(err.fields);
              setProblem(message(err));
            }
          }}
        >
          Save address
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** `international`: the contact of an overseas customer or vendor (numbers with a country code allowed). */
export function AddContact({ path, onDone, onCancel, international = false, purposes = false }: { path: string; onDone: () => Promise<void>; onCancel: () => void; international?: boolean; purposes?: Purposes }) {
  const { data: lists } = useLists();
  const f = useForm({ contact: emptyContact(), isPrimary: false }, (v) => {
    const e: Record<string, string> = {};
    contactErrors(v.contact, 'contact', e, international);
    if (!v.contact.name.trim()) e['contact.name'] = 'Enter the contact person’s name.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="add-box">
      <ContactFields f={f} at="contact" lists={lists} international={international} purposes={purposes} />
      <CheckIn f={f} path="isPrimary" label="Main contact" />
      <Problem message={problem} />
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={Object.keys(f.clientErrors).length > 0}
          onClick={async () => {
            try {
              await api('POST', path, { contact: contactBody(f.value.contact), isPrimary: f.value.isPrimary });
              await onDone();
            } catch (err) {
              if (err instanceof ApiError) f.setServerErrors(err.fields);
              setProblem(message(err));
            }
          }}
        >
          Save contact
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---------- edit ----------

export function CustomerEditScreen({ id }: { id: number }) {
  const [c, setC] = useState<CustomerFull | null>(null);
  const [transporter, setTransporter] = useState<PartyRef | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { data: lists } = useLists();
  const people = useSalesPeople();
  const states = useStates();
  const countries = useCountries();
  // Step 2r1: the plants on the edit form — a saved plant (id) with its contacts and new addresses, or a new plant.
  const f = useForm<{ legalName: string; tallyLedger: string; categoryId: string; salesPersonId: string; plants: EditPlant[] }>(
    { legalName: '', tallyLedger: '', categoryId: '', salesPersonId: '', plants: [] },
    (v): Record<string, string> => {
      const e: Record<string, string> = v.legalName.trim() ? {} : { legalName: 'Enter the customer’s name.' };
      const abroad = Boolean(c?.overseas);
      v.plants.forEach((p, i) => {
        if (p.id === null) plantErrors(p, `plants.${i}`, e, abroad);
        else {
          p.contacts.forEach((k, j) => contactErrors(k, `plants.${i}.contacts.${j}`, e, abroad));
          extraAddressErrors(p.addresses, `plants.${i}.addresses`, e, abroad);
        }
      });
      return e;
    },
  );
  const similar = useSimilarCustomers(c && f.value.legalName !== c.legalName ? f.value.legalName : '', id);
  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    api<{ customer: CustomerFull }>('GET', `/customers/${id}`)
      .then((r) => {
        if (!live) return;
        setC(r.customer);
        const t = r.customer;
        setTransporter(t.preferredTransporterId ? { id: t.preferredTransporterId, code: t.preferredTransporterCode ?? '', legalName: t.preferredTransporterName ?? '' } : null);
        f.replace({
          legalName: t.legalName,
          tallyLedger: t.tallyLedger ?? '',
          categoryId: t.categoryId ? String(t.categoryId) : '',
          salesPersonId: t.salesPersonId ? String(t.salesPersonId) : '',
          plants: t.plants
            .filter((p) => p.isActive)
            .map((p) => ({ ...emptyPlant(p.plantName), id: p.id, siteNo: p.siteNo, contacts: p.contacts.filter((k) => k.isActive).map(contactState), addresses: [] })),
        });
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);
  if (!c) return <Problem message={problem ?? 'Loading…'} />;
  const valid = Object.keys(f.clientErrors).length === 0;
  return (
    <form
      className="card card-wide master-form"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const abroad = c.overseas;
          await api('PUT', `/customers/${id}`, {
            legalName: f.value.legalName,
            categoryId: idOrNull(f.value.categoryId),
            salesPersonId: idOrNull(f.value.salesPersonId),
            preferredTransporterId: transporter?.id ?? null,
            tallyLedger: f.value.tallyLedger || null,
            plants: f.value.plants.map((p) =>
              p.id === null ? plantBody(p, abroad) : { id: p.id, contacts: p.contacts.map(contactBody), addresses: extraAddressBody(p.addresses, abroad) },
            ),
          });
          navigate(`/customers/${id}`);
        } catch (err) {
          if (err instanceof ApiError) f.setServerErrors(err.fields);
          setProblem(message(err));
        }
      }}
    >
      <Section title={`Edit ${c.code}`} aside="The GSTIN stays fixed (for an overseas customer, its country): one customer is one GSTIN. A typing mistake is corrected with “Correct GSTIN” before first use; a new GSTIN is a new customer, and this one is marked “Replaced by”. Plants, addresses, contacts and credit terms are changed on the Plants tab.">
        <TextIn f={f} path="legalName" label="Customer name" required wide />
        <SimilarNames kind="customer" similar={similar} />
        <Fields>
          <SelectIn f={f} path="categoryId" label="Customer category" options={[{ value: '', label: '—' }, ...choices(lists, 'customer_category', [c.categoryId]).map((x) => ({ value: String(x.id), label: x.isActive ? x.name : `${x.name} (no longer in use)` }))]} />
          <SelectIn
            f={f}
            path="salesPersonId"
            label="Sales person"
            options={[
              { value: '', label: '—' },
              ...(c.salesPersonId && !people.some((p) => p.id === c.salesPersonId) ? [{ value: String(c.salesPersonId), label: `${c.salesPersonName} (no longer active)` }] : []),
              ...people.map((p) => ({ value: String(p.id), label: p.name })),
            ]}
          />
        </Fields>
        <Fields>
          <PartyPicker kind="vendor" type="transporter" label="Preferred transporter" value={transporter} onChange={setTransporter} />
          {c.tallyLedger ? (
            <FormField label="Tally ledger" hint="Linked once.">
              <input type="text" value={c.tallyLedger} disabled />
            </FormField>
          ) : (
            <TextIn f={f} path="tallyLedger" label="Tally ledger name" hint="Exactly as in Tally. Linked once." />
          )}
        </Fields>
      </Section>
      <Section title={`Plants (${f.value.plants.length})`} aside="Add contacts and addresses to a plant, or add a new plant — all saved together. Credit terms, renaming and deactivating stay on the Plants tab.">
        {f.value.plants.map((p, i) =>
          p.id === null ? (
            <PlantFields
              key={`new${i}`}
              f={f}
              at={`plants.${i}`}
              index={i}
              states={states}
              isOwner={false}
              abroad={{ country: c.overseas ? c.countryCode : null, countries }}
              lists={lists}
              onRemove={() => f.set('plants', f.value.plants.filter((__, j) => j !== i))}
            />
          ) : (
            <div key={p.id} className="plant-box">
              <div className="plant-head">
                <strong>
                  Plant {String(p.siteNo).padStart(2, '0')} — {p.plantName}
                </strong>
              </div>
              <h4>Contacts</h4>
              <ContactRows f={f} at={`plants.${i}.contacts`} lists={lists} international={c.overseas} purposes />
              <h4>New addresses</h4>
              <AddressRows f={f} at={`plants.${i}.addresses`} states={states} abroad={c.overseas} countries={countries} ownCountry={c.countryCode ?? undefined} />
            </div>
          ),
        )}
        <button type="button" className="secondary" onClick={() => f.set('plants', [...f.value.plants, { ...emptyPlant(), id: null, siteNo: 0 }])}>
          + Add plant
        </button>
        <PurposeWarnings warnings={purposeWarnings(f.value.plants.map((p, i) => ({ plantName: p.plantName || `New plant ${i + 1}`, contacts: p.contacts })))} />
      </Section>
      <Problem message={problem} />
      <div className="form-actions">
        <button className="primary" type="submit" disabled={!valid}>
          Save
        </button>
        <button className="secondary" type="button" onClick={() => navigate(`/customers/${id}`)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export type { ChangeRequest };
