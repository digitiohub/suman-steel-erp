// Inputs bound to a form by path, and the address and contact blocks shared
// by customers and vendors.

import type { FormApi } from './form';
import { getAt } from './form';
import { EMAIL, FormField, Fields, MOBILE, PIN, type State } from './kit';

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
}
export const emptyAddress = (stateCode = ''): AddressState => ({ line1: '', line2: '', city: '', pincode: '', stateCode });

export function addressErrors(a: AddressState, at: string, e: Record<string, string>, required: boolean): void {
  const blank = !a.line1.trim() && !a.city.trim() && !a.pincode.trim() && !a.line2.trim();
  if (!required && blank) return;
  if (!a.line1.trim()) e[`${at}.line1`] = 'Enter the address (building, street or plot).';
  if (!a.city.trim()) e[`${at}.city`] = 'Enter the city.';
  if (!a.pincode.trim()) e[`${at}.pincode`] = 'Enter the PIN code.';
  else if (!PIN.test(a.pincode.replace(/\s/g, ''))) e[`${at}.pincode`] = 'A PIN code has 6 digits and does not start with 0.';
}

export function AddressFields({ f, at, states, required, showState }: { f: Any; at: string; states: State[]; required?: boolean; showState?: boolean }) {
  return (
    <>
      <Fields>
        <TextIn f={f} path={`${at}.line1`} label="Address line 1" required={required} wide />
        <TextIn f={f} path={`${at}.line2`} label="Address line 2" wide />
      </Fields>
      <Fields>
        <TextIn f={f} path={`${at}.city`} label="City" required={required} />
        <TextIn f={f} path={`${at}.pincode`} label="PIN code" required={required} inputMode="numeric" width={110} />
        {showState ? <SelectIn f={f} path={`${at}.stateCode`} label="State" options={[{ value: '', label: 'Same as the party' }, ...states.map((s) => ({ value: s.code, label: s.name }))]} /> : null}
      </Fields>
    </>
  );
}

export interface ContactState {
  name: string;
  mobile: string;
  email: string;
}
export const emptyContact = (): ContactState => ({ name: '', mobile: '', email: '' });

export function contactErrors(c: ContactState, at: string, e: Record<string, string>): void {
  const blank = !c.name.trim() && !c.mobile.trim() && !c.email.trim();
  if (blank) return;
  if (!c.name.trim()) e[`${at}.name`] = 'Enter the contact person’s name.';
  if (c.mobile.trim() && !MOBILE.test(c.mobile.trim())) e[`${at}.mobile`] = 'A mobile number has 10 digits and starts with 6, 7, 8 or 9.';
  if (c.email.trim() && !EMAIL.test(c.email.trim())) e[`${at}.email`] = 'This email address is not complete (it needs a name, @ and a domain).';
  if (!c.mobile.trim() && !c.email.trim()) e[`${at}.mobile`] = 'Give a mobile number or an email for the contact.';
}

export function ContactFields({ f, at }: { f: Any; at: string }) {
  return (
    <Fields>
      <TextIn f={f} path={`${at}.name`} label="Contact person" />
      <TextIn f={f} path={`${at}.mobile`} label="Mobile" inputMode="tel" placeholder="10 digits" width={150} />
      <TextIn f={f} path={`${at}.email`} label="Email" inputMode="email" />
    </Fields>
  );
}

export function addressText(a: { line1: string; line2: string | null; city: string; pincode: string; stateName?: string }): string {
  return [a.line1, a.line2, a.city, a.pincode, a.stateName].filter(Boolean).join(', ');
}
