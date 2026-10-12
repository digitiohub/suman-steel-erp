// Small building blocks shared by the screens.

import type { ReactNode } from 'react';

export function Card({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={wide ? 'card card-wide' : 'card'}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="field">
      <label>
        <span className="field-label">{label}</span>
        {children}
      </label>
      {hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}

export function Problem({ message }: { message: string | null }) {
  return message ? (
    <p className="problem" role="alert">
      {message}
    </p>
  ) : null;
}

export function Notice({ children }: { children: ReactNode }) {
  return <p className="notice">{children}</p>;
}

/** A centred page for the screens before login. */
export function Centred({ children }: { children: ReactNode }) {
  return (
    <div className="centred">
      <div className="brand">
        <span className="brand-mark">SS</span>
        <span>SUMAN STEELS ERP</span>
      </div>
      {children}
    </div>
  );
}
