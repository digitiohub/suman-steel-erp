// The shared building blocks of every screen (Step 2d: one look, from web/src/theme/tokens.css).
// A screen never styles itself: it uses these, and the classes in styles.css.

import type { ReactNode } from 'react';
import { Icon } from './shell/icons';

export function Card({ title, children, wide, icon }: { title: string; children: ReactNode; wide?: boolean; icon?: string }) {
  return (
    <section className={wide ? 'card card-wide' : 'card'}>
      <h2 className="card-title">
        {icon ? <Icon name={icon} /> : null}
        {title}
      </h2>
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

// ---------- brand ----------

/** The company logo. The picture is set in ONE place: --brand-logo in theme/tokens.css. */
export function Logo({ big }: { big?: boolean }) {
  return <span className={big ? 'logo logo-big' : 'logo'} role="img" aria-label="SUMAN STEELS logo" />;
}

/** Logo, company name and tagline, as in the header and on the login page. */
export function BrandBlock({ big }: { big?: boolean }) {
  return (
    <div className={big ? 'brand-block brand-block-big' : 'brand-block'}>
      <Logo big={big} />
      <span className="brand-words">
        <span className="brand-name">SUMAN STEELS INDIA LLP</span>
        <span className="brand-tagline">
          TOOL · ALLOY · DIE STEEL <span aria-hidden="true">|</span> MUMBAI
        </span>
      </span>
    </div>
  );
}

/** A centred page for the screens before login. */
export function Centred({ children }: { children: ReactNode }) {
  return (
    <div className="centred">
      <div className="watermark" aria-hidden="true" />
      <BrandBlock big />
      {children}
    </div>
  );
}

// ---------- page parts ----------

/** Dark navy panel of counts: small white capital labels, large coloured numbers. */
export type NumberTone = 'white' | 'green' | 'lavender' | 'red' | 'orange';
export function SummaryBanner({ items, note, label }: { items: { label: string; value: ReactNode; tone?: NumberTone }[]; note?: ReactNode; label: string }) {
  return (
    <section className="summary-banner" aria-label={label}>
      {items.map((i) => (
        <div key={i.label} className="summary-item">
          <span className="summary-label">{i.label}</span>
          <span className={`summary-value tone-${i.tone ?? 'white'}`}>{i.value}</span>
        </div>
      ))}
      {note ? <p className="summary-note">{note}</p> : null}
    </section>
  );
}

/** White tile with a coloured left border by meaning: red (needs action), navy (count), green (good). */
export function KpiTile({ label, value, note, tone = 'navy', onOpen }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'red' | 'navy' | 'green' | 'gold'; onOpen?: () => void }) {
  const body = (
    <>
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value}</span>
      {note ? <span className="kpi-note">{note}</span> : null}
    </>
  );
  return onOpen ? (
    <button type="button" className={`kpi kpi-${tone}`} onClick={onOpen}>
      {body}
    </button>
  ) : (
    <div className={`kpi kpi-${tone}`}>{body}</div>
  );
}

/** Pale pink panel, red border, red bold heading: something is wrong or blocked. */
export function AlertPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="alert-panel" role="alert">
      <h2 className="alert-title">{title}</h2>
      {children}
    </section>
  );
}

/** Gold-bordered panel of lines, each with a red, green or yellow dot. */
export function StatusPanel({ title, aside, rows }: { title: string; aside?: ReactNode; rows: { tone: 'red' | 'green' | 'yellow'; text: ReactNode }[] }) {
  return (
    <section className="status-panel">
      <div className="status-head">
        <h2 className="status-title">{title}</h2>
        {aside ? <span className="status-aside">{aside}</span> : null}
      </div>
      <ul className="status-rows">
        {rows.map((r, i) => (
          <li key={i}>
            <span className={`dot dot-${r.tone}`} aria-hidden="true" />
            {r.text}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A passing message: dark navy rounded box at the bottom right. */
export function Notification({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return (
    <div className="notification" role="status">
      <span>{children}</span>
      {onClose ? (
        <button type="button" className="notification-close" aria-label="Close the message" onClick={onClose}>
          <Icon name="close" />
        </button>
      ) : null}
    </div>
  );
}

// ---------- Home (Step 2h) ----------

/**
 * One module as an app tile: a white rounded square with its icon, the name under it, and a red badge when
 * something waits there. It is a link (it opens a page); its name for screen readers says what waits.
 */
export function AppTile({ name, href, icon, badge, onOpen }: { name: string; href: string; icon: ReactNode; badge?: number | null; onOpen: () => void }) {
  const waiting = typeof badge === 'number' && badge > 0;
  return (
    <a className="app-tile" href={href} aria-label={waiting ? `${name}, ${badge} waiting` : name} onClick={(e) => (e.preventDefault(), onOpen())}>
      <span className="app-tile-square">
        {icon}
        {waiting ? (
          <span className="tile-badge" data-count={badge}>
            {badge > 99 ? '99+' : badge}
          </span>
        ) : null}
      </span>
      <span className="app-tile-name">{name}</span>
    </a>
  );
}

/** "3 Orders waiting for the Owner": opens the list with the same filter. Red count above 0, green at 0. */
export function StatusChip({ label, count, href, onOpen }: { label: string; count: number | null | undefined; href: string; onOpen: () => void }) {
  const shown = count === undefined ? '…' : count === null ? '—' : String(count);
  return (
    <a className={`chip${count ? ' chip-waiting' : ''}`} href={href} data-count={count ?? ''} onClick={(e) => (e.preventDefault(), onOpen())}>
      <span className="chip-count">{shown}</span>
      {label}
    </a>
  );
}
