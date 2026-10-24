// Inputs bound to a form by path, and the address and contact blocks shared
// by customers and vendors.

import type { FormApi } from './form';
import { getAt } from './form';
import { EMAIL, FormField, Fields, MOBILE, PIN, type State } from './kit';
import { choices, idOrNull, type Country, type ListsReply } from './lists';

type Any = FormApi<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function TextIn({ f, path, label, required, hint, placeholder, width, upper, inputMode, wide }: { f: Any; path: string; label: string; required?: boolean; hint?: string; placeholder?: string; width?: number; upper?: boolean; inputMode?: 'numeric' | 'tel' | 'email' | 'text'; wide?: boolean }) {
  return (
    <FormField label={label} required={required} error={f.error(path)} hint={hint} wide={wide}>
      <input
        type="text"
        name={path}
        inputMode={inputMode}
        placeholder={placeholder}
        value={String(getAt(f.value, path) ?? '')}
        style={width ? { width } : undefined}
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

/** `abroad`: the address of an overseas customer — a country and a free postal code instead of the state and PIN. */
export function addressErrors(a: AddressState, at: string, e: Record<string, string>, required: boolean, abroad = false): void {
  const blank = !a.line1.trim() && !a.city.trim() && !a.pincode.trim() && !a.line2.trim() && !a.postalCode.trim();
  if (!required && blank) return;
  if (!a.line1.trim()) e[`${at}.line1`] = 'Enter the address (building, street or plot).';
  if (!a.city.trim()) e[`${at}.city`] = 'Enter the city.';
  if (abroad) {
    if (a.postalCode.trim().length > 20) e[`${at}.postalCode`] = 'The postal code is too long (20 characters at most).';
    return;
  }
  if (!a.pincode.trim()) e[`${at}.pincode`] = 'Enter the PIN code.';
  else if (!PIN.test(a.pincode.replace(/\s/g, ''))) e[`${at}.pincode`] = 'A PIN code has 6 digits and does not start with 0.';
}

/** What the server is sent: an address in India, or abroad (country and postal code). */
export function addressBody(a: AddressState, abroad: boolean) {
  return abroad
    ? { line1: a.line1, line2: a.line2, city: a.city, countryCode: a.countryCode || null, postalCode: a.postalCode }
    : { line1: a.line1, line2: a.line2, city: a.city, pincode: a.pincode, stateCode: a.stateCode };
}

export function AddressFields({ f, at, states, required, showState, abroad, countries, ownCountry }: { f: Any; at: string; states: State[]; required?: boolean; showState?: boolean; abroad?: boolean; countries?: Country[]; ownCountry?: string }) {
  const own = countries?.find((c) => c.code === ownCountry)?.name;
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
            <TextIn f={f} path={`${at}.postalCode`} label="Postal code (if any)" width={150} />
            <SelectIn
              f={f}
              path={`${at}.countryCode`}
              label="Country"
              options={[{ value: '', label: own ? `Same as the customer (${own})` : 'Same as the customer' }, ...(countries ?? []).filter((c) => c.code !== 'IN').map((c) => ({ value: c.code, label: c.name }))]}
            />
          </>
        ) : (
          <>
            <TextIn f={f} path={`${at}.pincode`} label="PIN code" required={required} inputMode="numeric" width={110} />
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
}
export const emptyContact = (): ContactState => ({ name: '', designationId: '', mobile: '', whatsappSame: true, whatsapp: '', email: '' });

export function contactErrors(c: ContactState, at: string, e: Record<string, string>): void {
  const blank = !c.name.trim() && !c.mobile.trim() && !c.email.trim() && !c.designationId && (c.whatsappSame || !c.whatsapp.trim());
  if (blank) return;
  if (!c.name.trim()) e[`${at}.name`] = 'Enter the contact person’s name.';
  if (c.mobile.trim() && !MOBILE.test(c.mobile.trim())) e[`${at}.mobile`] = 'A mobile number has 10 digits and starts with 6, 7, 8 or 9.';
  if (!c.whatsappSame && c.whatsapp.trim() && !MOBILE.test(c.whatsapp.trim())) e[`${at}.whatsapp`] = 'A WhatsApp number has 10 digits and starts with 6, 7, 8 or 9.';
  if (c.email.trim() && !EMAIL.test(c.email.trim())) e[`${at}.email`] = 'This email address is not complete (it needs a name, @ and a domain).';
  if (!c.mobile.trim() && !c.email.trim() && (c.whatsappSame || !c.whatsapp.trim())) e[`${at}.mobile`] = 'Give a mobile number or an email for the contact.';
}

/** What the server is sent for a contact. */
export function contactBody(c: ContactState) {
  return { name: c.name, designationId: idOrNull(c.designationId), mobile: c.mobile, whatsappSameAsMobile: c.whatsappSame, whatsapp: c.whatsappSame ? null : c.whatsapp, email: c.email };
}

export function ContactFields({ f, at, lists }: { f: Any; at: string; lists: ListsReply | null }) {
  const c = getAt(f.value, at) as ContactState;
  return (
    <>
      <Fields>
        <TextIn f={f} path={`${at}.name`} label="Contact person" />
        <SelectIn f={f} path={`${at}.designationId`} label="Designation" options={[{ value: '', label: '—' }, ...choices(lists, 'contact_designation').map((d) => ({ value: String(d.id), label: d.name }))]} />
        <TextIn f={f} path={`${at}.mobile`} label="Mobile" inputMode="tel" placeholder="10 digits" width={150} />
        <TextIn f={f} path={`${at}.email`} label="Email" inputMode="email" />
      </Fields>
      <Fields>
        <CheckIn f={f} path={`${at}.whatsappSame`} label="WhatsApp: same as mobile" />
        {c.whatsappSame ? null : <TextIn f={f} path={`${at}.whatsapp`} label="WhatsApp number" inputMode="tel" placeholder="10 digits" width={150} />}
      </Fields>
    </>
  );
}

/** "Purchase · 90000 00001 · WhatsApp 90000 00003 · a@b.c" for the contact lists. */
export function contactLine(c: { designation?: string | null; mobile: string | null; whatsapp?: string | null; email: string | null }): string {
  return [c.designation, c.mobile, c.whatsapp && c.whatsapp !== c.mobile ? `WhatsApp ${c.whatsapp}` : null, c.email].filter(Boolean).join(' · ');
}

export function addressText(a: { line1: string; line2: string | null; city: string; pincode: string | null; postalCode?: string | null; stateName?: string | null; countryName?: string | null }): string {
  return [a.line1, a.line2, a.city, a.pincode ?? a.postalCode, a.stateName, a.countryName].filter(Boolean).join(', ');
}
