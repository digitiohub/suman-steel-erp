// The frame around every screen after login (Step 2d, the prototype's look):
//   side menu   — honeycomb gold, logo and company name, the user card, groups in spaced capitals, items with icons
//   top header  — page title and today's date, the brand in the centre, Log out on the right
//   page head   — icon, red title, one grey line, and the module's tabs
// On a phone the side menu folds away behind the ☰ button.

import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';
import type { Me } from '../api';
import { navigate } from '../router';
import { Toaster } from '../components/ui/sonner';
import { TooltipProvider } from '../components/ui/tooltip';
import { BrandBlock, Logo } from '../ui';
import { AppIconGradients } from '../icons/app';
import { Icon } from './icons';
import { GROUP_ORDER, moduleTabs, type MenuItem } from './menu';

const TODAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

function initials(name: string): string {
  const parts = name.replace(/^DEMO\s+/i, '').trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase() || '?';
}

const ROLE_WORDS: Record<string, string> = { owner: 'Owner' };
const roleText = (roles: string[]) => roles.map((r) => ROLE_WORDS[r] ?? r.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())).join(', ');

export function Layout({
  me,
  path,
  items,
  section,
  title,
  onLogout,
  children,
}: {
  me: Me;
  path: string;
  items: MenuItem[];
  section: MenuItem | undefined;
  title: string;
  onLogout: () => void;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const still = useReducedMotion();
  // Choosing a page on a phone closes the menu.
  useEffect(() => setMenuOpen(false), [path]);
  // The menu is longer than the screen: the open page's item is always in view, in an open group.
  useEffect(() => {
    const item = document.querySelector('nav.menu button.active');
    item?.closest('details')?.setAttribute('open', '');
    item?.scrollIntoView?.({ block: 'nearest' });
  }, [section?.path]);

  const shown = items.filter((i) => i.show);
  const groups = GROUP_ORDER.filter((g) => shown.some((i) => i.group === g));
  const go = (p: string) => navigate(p);
  const tabs = moduleTabs(me, path);
  const recordTab = tabs.length && !tabs.some((t) => t.path === path) ? title : null;

  return (
    <TooltipProvider delayDuration={300}>
    <div className={menuOpen ? 'shell menu-open' : 'shell'}>
      {/* The app icons' shared gradients (Step 2h), drawn once for every page. */}
      <AppIconGradients />
      <aside className="side" id="side-menu">
        <div className="side-brand">
          <Logo big />
          <span className="side-company">SUMAN STEELS INDIA LLP</span>
          <span className="side-version">ERP</span>
        </div>
        <div className="side-user">
          <span className="avatar" aria-hidden="true">
            {initials(me.user.fullName)}
          </span>
          <span className="side-user-words">
            <strong>{me.user.fullName}</strong>
            <span>{roleText(me.user.roles)}</span>
          </span>
        </div>
        <nav className="menu" aria-label="Main menu">
          {shown
            .filter((i) => !i.group)
            .map((i) => (
              <MenuButton key={i.path} item={i} active={i.path === section?.path} onGo={go} />
            ))}
          {groups.map((g) => (
            <details key={g} className="menu-group" open>
              <summary className="menu-heading">{g}</summary>
              {shown
                .filter((i) => i.group === g)
                .map((i) => (
                  <MenuButton key={i.path} item={i} active={i.path === section?.path} onGo={go} />
                ))}
            </details>
          ))}
        </nav>
      </aside>
      {menuOpen ? <button type="button" className="side-veil" aria-label="Close the menu" onClick={() => setMenuOpen(false)} /> : null}

      <div className="main-col">
        <header className="top">
          <div className="top-left">
            <button type="button" className="menu-toggle" aria-controls="side-menu" aria-expanded={menuOpen} aria-label={menuOpen ? 'Close the menu' : 'Open the menu'} onClick={() => setMenuOpen(!menuOpen)}>
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </button>
            <div>
              <div className="top-title">
                {section?.group ? <span className="top-group">{section.group}</span> : null}
                {section?.label ?? title}
              </div>
              <div className="top-date">{TODAY.format(new Date())}</div>
            </div>
          </div>
          {/* The header logo is the Home button (Step 2h). */}
          <a className="brand-home" href="/" aria-label="Home" onClick={(e) => (e.preventDefault(), navigate('/'))}>
            <BrandBlock />
          </a>
          <div className="top-actions">
            <button type="button" className="outline" onClick={onLogout}>
              <Icon name="logout" />
              Log out
            </button>
          </div>
        </header>

        <main className="main">
          <div className="watermark" aria-hidden="true" />
          <div className="page-head">
            <div className="page-title-row">
              <Icon name={section?.icon ?? 'dashboard'} className={`tone-${section?.tone ?? 'red'}`} />
              <h1>{title}</h1>
              <div id="page-actions" className="page-actions" />
            </div>
            {section?.path === path ? <p className="page-about">{section.about}</p> : null}
            {tabs.length ? (
              <nav className="module-tabs" aria-label={`${section?.label ?? title} pages`}>
                {tabs.map((t) => (
                  <a
                    key={t.path}
                    href={t.path}
                    className={t.path === path ? 'active' : ''}
                    aria-current={t.path === path ? 'page' : undefined}
                    onClick={(e) => (e.preventDefault(), navigate(t.path))}
                  >
                    <Icon name={t.icon} />
                    {t.label}
                  </a>
                ))}
                {recordTab ? (
                  <span className="active" aria-current="page">
                    <Icon name="view" />
                    {recordTab}
                  </span>
                ) : null}
              </nav>
            ) : null}
          </div>
          {/* A page arrives with a short critically damped spring (no overshoot), and not at all for people who asked for less motion. */}
          <motion.div key={path} initial={still ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ type: 'spring', bounce: 0, duration: 0.4 }}>
            {children}
          </motion.div>
        </main>
      </div>
    </div>
    {/* Outside the page grid: toasts float over it and take no cell of it. */}
    <Toaster />
    </TooltipProvider>
  );
}

function MenuButton({ item, active, onGo }: { item: MenuItem; active: boolean; onGo: (p: string) => void }) {
  return (
    <button type="button" className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} onClick={() => onGo(item.path)}>
      <Icon name={item.icon} className={`tone-${item.tone}`} />
      {item.label}
    </button>
  );
}
