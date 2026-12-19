// Inputs bound to a form by path, and the address and contact blocks shared
// by customers and vendors.

import type { FormApi } from './form';
import { getAt } from './form';
import { EMAIL, FormField, Fields, MOBILE, PIN, type State } from './kit';
import { choices, idOrNull, type Country, type ListsReply } from './lists';

type Any = FormApi<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function TextIn({ f, path, label, required, hint, placeholder, size, upper, inputMode, wide }: { f: Any; path: string; label: string; required?: boolean; hint?: string; placeholder?: string; size?: 'xs' | 'sm' | 'md'; upper?: boolean; inputMode?: 'numeric' | 'tel' | 'email' | 'text'; wide?: boolean }) {
  return (
    <FormField label={label} required={required} error={f.error(path)} hint={hint} wide={wide}>
      <input
        type="text"
        name={path}
        inputMode={inputMode}
        placeholder={placeholder}
        value={String(getAt(f.value, path) ?? '')}
        className={size ? `w-${size}` : undefined}
        aria-invalid={Boolean(f.error(path))}
        onChange={(e) => f.set(path, upper ? e.target.value.toUpperCase() : e.target.value)}
        onBlur={() => f.touch(path)}
      />
    </FormField>
  );
}

export function SelectIn({ f, path, label, required, options, hint }: { f: Any; path: string; label: string; required?: boolean; options: { value: string; label: string }[]; hint?: string }) {
  return (
    <FormField label={label} required={required} error={f.error(path)} hint={hint}>
      <select name={path} value={String(getAt(f.value, path) ?? '')} onChange={(e) => f.set(path, e.target.value)} onBlur={() => f.touch(path)} aria-invalid={Boolean(f.error(path))}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FormField>
  );
}

export function CheckIn({ f, path, label, hint }: { f: Any; path: string; label: string; hint?: string }) {
  return (
    <div className="field check">
      <label>
        <input type="checkbox" name={path} checked={Boolean(getAt(f.value, path))} onChange={(e) => f.set(path, e.target.checked)} /> {label}
      </label>
      {f.error(path) ? <span className="field-error">{f.error(path)}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}

export interface AddressState {
  line1: string;
  line2: string;
  city: string;
  pincode: string;
  stateCode: string;
  /** Abroad only (an overseas customer): '' = the customer's own country. */
  countryCode: string;
  postalCode: string;
}
export const emptyAddress = (stateCode = ''): AddressState => ({ line1: '', line2: '', city: '', pincode: '', stateCode, countryCode: '', postalCode: '' });

/** True when an overseas customer's delivery address is in India: "Consignee in India" (owner, 25 Oct 2026). */
export function inIndia(a: AddressState, abroad: boolean): boolean {
  return !abroad || a.countryCode === 'IN';
}

/** `abroad`: the address of an overseas party — a country and a free postal code instead of the state and PIN. */
export function addressErrors(a: AddressState, at: string, e: Record<string, string>, required: boolean, abroad = false): void {
  const blank = !a.line1.trim() && !a.city.trim() && !a.pincode.trim() && !a.line2.trim() && !a.postalCode.trim();
  if (!required && blank) return;
  if (!a.line1.trim()) e[`${at}.line1`] = 'Enter the address (building, street or plot).';
  if (!a.city.trim()) e[`${at}.city`] = 'Enter the city.';
  if (abroad && a.countryCode === 'IN' && !a.stateCode) e[`${at}.stateCode`] = 'Choose the state of this address in India.';
  if (abroad && a.countryCode !== 'IN') {
    if (a.postalCode.trim().length > 20) e[`${at}.postalCode`] = 'The postal code is too long (20 characters at most).';
    return;
  }
  if (!a.pincode.trim()) e[`${at}.pincode`] = 'Enter the PIN code.';
  else if (!PIN.test(a.pincode.replace(/\s/g, ''))) e[`${at}.pincode`] = 'A PIN code has 6 digits and does not start with 0.';
}

/** What the server is sent: an address in India, or abroad (country and postal code). */
export function addressBody(a: AddressState, abroad: boolean) {
  if (abroad && a.countryCode === 'IN') return { line1: a.line1, line2: a.line2, city: a.city, pincode: a.pincode, stateCode: a.stateCode, countryCode: 'IN' };
  return abroad
    ? { line1: a.line1, line2: a.line2, city: a.city, countryCode: a.countryCode || null, postalCode: a.postalCode }
    : { line1: a.line1, line2: a.line2, city: a.city, pincode: a.pincode, stateCode: a.stateCode };
}

/**
 * `abroad`: an overseas party's address (country and postal code). `consignee`: an overseas customer's delivery
 * address, which may also be in India — then it has an Indian state and PIN and is marked "Consignee in India".
 */
export function AddressFields({ f, at, states, required, showState, abroad, countries, ownCountry, consignee, party = 'customer' }: { f: Any; at: string; states: State[]; required?: boolean; showState?: boolean; abroad?: boolean; countries?: Country[]; ownCountry?: string; consignee?: boolean; party?: 'customer' | 'vendor' }) {
  const own = countries?.find((c) => c.code === ownCountry)?.name;
  const a = getAt(f.value, at) as AddressState;
  const india = abroad && consignee && a.countryCode === 'IN';
  const countrySelect = (
    <SelectIn
      f={f}
      path={`${at}.countryCode`}
      label="Country"
      options={[
        { value: '', label: own ? `Same as the ${party} (${own})` : `Same as the ${party}` },
        ...(consignee ? [{ value: 'IN', label: 'India — consignee in India' }] : []),
        ...(countries ?? []).filter((c) => c.code !== 'IN').map((c) => ({ value: c.code, label: c.name })),
      ]}
    />
  );
  if (india)
    return (
      <>
        <Fields>
          <TextIn f={f} path={`${at}.line1`} label="Address line 1" required={required} wide />
          <TextIn f={f} path={`${at}.line2`} label="Address line 2" wide />
        </Fields>
        <Fields>
          <TextIn f={f} path={`${at}.city`} label="City" required={required} />
          <TextIn f={f} path={`${at}.pincode`} label="PIN code" required={required} inputMode="numeric" size="xs" />
          <SelectIn f={f} path={`${at}.stateCode`} label="State" required options={[{ value: '', label: 'Choose…' }, ...states.filter((s) => s.code !== '96').map((s) => ({ value: s.code, label: s.name }))]} />
          {countrySelect}
        </Fields>
        <p className="small">
          <span className="tag info">Consignee in India</span> The bill goes abroad; the goods go to this address in India. How GST applies is still to be decided with the CA.
        </p>
      </>
    );
  return (
    <>
      <Fields>
        <TextIn f={f} path={`${at}.line1`} label="Address line 1" required={required} wide />
        <TextIn f={f} path={`${at}.line2`} label="Address line 2" wide />
      </Fields>
      <Fields>
        <TextIn f={f} path={`${at}.city`} label="City" required={required} />
        {abroad ? (
          <>
            <TextIn f={f} path={`${at}.postalCode`} label="Postal code (if any)" size="sm" />
            {countrySelect}
          </>
        ) : (
          <>
            <TextIn f={f} path={`${at}.pincode`} label="PIN code" required={required} inputMode="numeric" size="xs" />
            {showState ? <SelectIn f={f} path={`${at}.stateCode`} label="State" options={[{ value: '', label: 'Same as the party' }, ...states.filter((s) => s.code !== '96').map((s) => ({ value: s.code, label: s.name }))]} /> : null}
          </>
        )}
      </Fields>
    </>
  );
}

export interface ContactState {
  name: string;
  /** The designation's id, as the select holds it ('' = none). */
  designationId: string;
  mobile: string;
  /** "Same as mobile" — ticked by default (owner, 25 Oct 2026). */
  whatsappSame: boolean;
  whatsapp: string;
  email: string;
  /** Step 2r1, customers only: invoices and delivery challans go to this person … */
  forInvoice: boolean;
  /** … and/or the outstanding reminders and the ledger. */
  forOutstanding: boolean;
  /** Vendors only (owner, 13 Nov 2026): purchase orders go to this person … */
  forPurchaseOrders: boolean;
  /** … and/or payment advice and the ledger. */
  forPayments: boolean;
  /** A saved contact (the edit form); null for a row added now, which may still be removed. */
  id: number | null;
  /** The saved contact's designation: still offered in the picker if it was deactivated since (Codex review, 2r1). */
  keepDesignationId: number | null;
}
export const emptyContact = (): ContactState => ({ name: '', designationId: '', mobile: '', whatsappSame: true, whatsapp: '', email: '', forInvoice: false, forOutstanding: false, forPurchaseOrders: false, forPayments: false, id: null, keepDesignationId: null });

/** A saved contact as the edit form starts from it. */
export function contactState(c: { id: number; name: string; designationId: number | null; mobile: string | null; whatsapp: string | null; email: string | null; forInvoice?: boolean; forOutstanding?: boolean; forPurchaseOrders?: boolean; forPayments?: boolean }): ContactState {
  // "Same as mobile" only when the saved numbers are equal: a saved mobile with no WhatsApp number stays without
  // one after an unrelated edit (Codex review, 2r1).
  const same = (c.whatsapp ?? '') === (c.mobile ?? '');
  return {
    id: c.id,
    name: c.name,
    designationId: c.designationId ? String(c.designationId) : '',
    keepDesignationId: c.designationId,
    mobile: c.mobile ?? '',
    whatsappSame: same,
    whatsapp: same ? '' : (c.whatsapp ?? ''),
    email: c.email ?? '',
    forInvoice: Boolean(c.forInvoice),
    forOutstanding: Boolean(c.forOutstanding),
    forPurchaseOrders: Boolean(c.forPurchaseOrders),
    forPayments: Boolean(c.forPayments),
  };
}

/** + and the country code (or 00), then the number: an overseas party's contact (the server checks it exactly). */
export const INTERNATIONAL = /^(\+|00)[1-9][0-9\s()-]{6,20}$/;

/** `international`: a contact of an overseas customer or vendor, whose numbers may have a country code. */
export function contactErrors(c: ContactState, at: string, e: Record<string, string>, international = false): void {
  const phoneOk = (n: string) => MOBILE.test(n) || (international && INTERNATIONAL.test(n));
  const phoneMessage = (what: string) =>
    international ? `A ${what} number has 10 digits (India), or + and the country code, for example +971501234567.` : `A ${what} number has 10 digits and starts with 6, 7, 8 or 9.`;
  const blank = !c.name.trim() && !c.mobile.trim() && !c.email.trim() && !c.designationId && (c.whatsappSame || !c.whatsapp.trim()) && !c.forInvoice && !c.forOutstanding && !c.forPurchaseOrders && !c.forPayments && c.id === null;
  if (blank) return;
  if (!c.name.trim()) e[`${at}.name`] = 'Enter the contact person’s name.';
  if (c.mobile.trim() && !phoneOk(c.mobile.trim())) e[`${at}.mobile`] = phoneMessage('mobile');
  if (!c.whatsappSame && c.whatsapp.trim() && !phoneOk(c.whatsapp.trim())) e[`${at}.whatsapp`] = phoneMessage('WhatsApp');
  if (c.email.trim() && !EMAIL.test(c.email.trim())) e[`${at}.email`] = 'This email address is not complete (it needs a name, @ and a domain).';
  if (!c.mobile.trim() && !c.email.trim() && (c.whatsappSame || !c.whatsapp.trim())) e[`${at}.mobile`] = 'Give a mobile number or an email for the contact.';
}

/** What the server is sent for a contact. */
export function contactBody(c: ContactState) {
  return { id: c.id, name: c.name, designationId: idOrNull(c.designationId), mobile: c.mobile, whatsappSameAsMobile: c.whatsappSame, whatsapp: c.whatsappSame ? null : c.whatsapp, email: c.email, forInvoice: c.forInvoice, forOutstanding: c.forOutstanding, forPurchaseOrders: c.forPurchaseOrders, forPayments: c.forPayments };
}

/** `purposes`: true = a customer's ticks (Invoice & DC, Outstanding & Ledger); 'vendor' = a vendor's (Purchase orders, Payments & ledger). */
export type Purposes = boolean | 'vendor';

export function ContactFields({ f, at, lists, international, purposes }: { f: Any; at: string; lists: ListsReply | null; international?: boolean; purposes?: Purposes }) {
  const placeholder = international ? '+971501234567 or 10 digits' : '10 digits';
  const c = getAt(f.value, at) as ContactState;
  // "Select all" (team request, 4 Dec 2026): one tick for WhatsApp and every purpose of the contact.
  const all: (keyof ContactState)[] = purposes === 'vendor' ? ['whatsappSame', 'forPurchaseOrders', 'forPayments'] : purposes ? ['whatsappSame', 'forInvoice', 'forOutstanding'] : [];
  return (
    <>
      <Fields>
        <TextIn f={f} path={`${at}.name`} label="Contact person" />
        <SelectIn f={f} path={`${at}.designationId`} label="Designation" options={[{ value: '', label: '—' }, ...choices(lists, 'contact_designation', [c.keepDesignationId]).map((d) => ({ value: String(d.id), label: d.name }))]} />
        <TextIn f={f} path={`${at}.mobile`} label="Mobile" inputMode="tel" placeholder={placeholder} size={international ? 'md' : 'sm'} />
        <TextIn f={f} path={`${at}.email`} label="Email" inputMode="email" />
      </Fields>
      <Fields>
        {all.length ? (
          <div className="field check">
            <label>
              <input type="checkbox" name={`${at}.selectAll`} checked={all.every((k) => Boolean(c[k]))} onChange={(e) => all.forEach((k) => f.set(`${at}.${k}`, e.target.checked))} /> Select all
            </label>
          </div>
        ) : null}
        <CheckIn f={f} path={`${at}.whatsappSame`} label="WhatsApp: same as mobile" />
        {c.whatsappSame ? null : <TextIn f={f} path={`${at}.whatsapp`} label="WhatsApp number" inputMode="tel" placeholder={placeholder} size={international ? 'md' : 'sm'} />}
        {purposes === 'vendor' ? (
          <>
            <CheckIn f={f} path={`${at}.forPurchaseOrders`} label="Purchase orders" hint="Purchase orders go to this person." />
            <CheckIn f={f} path={`${at}.forPayments`} label="Payments & ledger" hint="Payment advice and the ledger go to this person." />
          </>
        ) : purposes ? (
          <>
            <CheckIn f={f} path={`${at}.forInvoice`} label="Invoice & DC" hint="Invoices and delivery challans go to this person." />
            <CheckIn f={f} path={`${at}.forOutstanding`} label="Outstanding & Ledger" hint="Outstanding reminders and the ledger go to this person." />
          </>
        ) : null}
      </Fields>
    </>
  );
}

/**
 * "+ Add contact" (step 2r1): as many contacts as needed, each a row of the same form, saved together with the record.
 * A row added now can be removed before saving; a saved contact is deactivated on the record's page instead.
 */
export function ContactRows({ f, at, lists, international, purposes, noun = 'contact' }: { f: Any; at: string; lists: ListsReply | null; international?: boolean; purposes?: Purposes; noun?: string }) {
  const rows = (getAt(f.value, at) as ContactState[] | undefined) ?? [];
  return (
    <div className="rows">
      {rows.map((c, j) => (
        <div key={j} className="row-box" aria-label={`Contact ${j + 1}`}>
          <div className="row-head">
            <strong>
              Contact {j + 1}
              {j === 0 ? ' (main)' : ''}
            </strong>
            {c.id === null ? (
              <button type="button" className="link-button" onClick={() => f.set(at, rows.filter((_, k) => k !== j))}>
                Remove this {noun}
              </button>
            ) : (
              <span className="small muted">Saved — deactivate it on the record’s page</span>
            )}
          </div>
          <ContactFields f={f} at={`${at}.${j}`} lists={lists} international={international} purposes={purposes} />
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => f.set(at, [...rows, emptyContact()])}>
        + Add contact
      </button>
    </div>
  );
}

export interface ExtraAddressState {
  kind: '' | 'billing' | 'delivery';
  address: AddressState;
}

export function extraAddressErrors(rows: ExtraAddressState[], at: string, e: Record<string, string>, abroad: boolean): void {
  rows.forEach((x, j) => {
    const blank = !x.address.line1.trim() && !x.address.city.trim() && !x.address.pincode.trim();
    if (blank && !x.kind) return;
    if (!x.kind) e[`${at}.${j}.kind`] = 'Choose whether this is a billing or a delivery address.';
    addressErrors(x.address, `${at}.${j}.address`, e, true, abroad && x.address.countryCode !== 'IN');
  });
}

export function extraAddressBody(rows: ExtraAddressState[], abroad: boolean) {
  return rows.map((x) => ({ kind: x.kind || null, address: addressBody(x.address, abroad) }));
}

/** "+ Add address" (step 2r1): more billing or delivery addresses of a plant, besides its default ones. */
export function AddressRows({ f, at, states, abroad, countries, ownCountry }: { f: Any; at: string; states: State[]; abroad?: boolean; countries?: Country[]; ownCountry?: string }) {
  const rows = (getAt(f.value, at) as ExtraAddressState[] | undefined) ?? [];
  return (
    <div className="rows">
      {rows.map((_, j) => (
        <div key={j} className="row-box" aria-label={`Address ${j + 1}`}>
          <div className="row-head">
            <strong>More address {j + 1}</strong>
            <button type="button" className="link-button" onClick={() => f.set(at, rows.filter((__, k) => k !== j))}>
              Remove this address
            </button>
          </div>
          <SelectIn f={f} path={`${at}.${j}.kind`} label="Kind" required options={[{ value: '', label: 'Choose…' }, { value: 'billing', label: 'Billing' }, { value: 'delivery', label: 'Delivery' }]} />
          <AddressFields f={f} at={`${at}.${j}.address`} states={states} required showState abroad={abroad} countries={countries} ownCountry={ownCountry} consignee />
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => f.set(at, [...rows, { kind: '', address: emptyAddress() }])}>
        + Add address
      </button>
    </div>
  );
}

/** "Purchase · 90000 00001 · WhatsApp 90000 00003 · a@b.c" for the contact lists. */
export function contactLine(c: { designation?: string | null; mobile: string | null; whatsapp?: string | null; email: string | null }): string {
  return [c.designation, c.mobile, c.whatsapp && c.whatsapp !== c.mobile ? `WhatsApp ${c.whatsapp}` : null, c.email].filter(Boolean).join(' · ');
}

export function addressText(a: { line1: string; line2: string | null; city: string; pincode: string | null; postalCode?: string | null; stateName?: string | null; countryName?: string | null }): string {
  return [a.line1, a.line2, a.city, a.pincode ?? a.postalCode, a.stateName, a.countryName].filter(Boolean).join(', ');
}
