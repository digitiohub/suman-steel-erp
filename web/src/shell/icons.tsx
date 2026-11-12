// Small line icons for the menu, page headings, tabs and cards (Step 2d). Drawn here, in the ERP's own simple
// style; each takes its colour from the text around it (currentColor) and is hidden from screen readers, so a
// button's name stays its words alone ("Customers", not "icon Customers").

import type { ReactNode } from 'react';

const PATHS: Record<string, ReactNode> = {
  dashboard: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </>
  ),
  requisition: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4V3h6v1M8.5 10h7M8.5 14h7M8.5 18h4" />
    </>
  ),
  order: (
    <>
      <path d="M3 4h2.5l2.2 10.5h10.6L20.5 7H7" />
      <circle cx="9.5" cy="19" r="1.6" />
      <circle cx="17" cy="19" r="1.6" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
    </>
  ),
  truck: (
    <>
      <path d="M2.5 6h11v10h-11zM13.5 9.5h4l3 3.2V16h-7" />
      <circle cx="6.5" cy="17.5" r="1.8" />
      <circle cx="17" cy="17.5" r="1.8" />
    </>
  ),
  product: (
    <>
      <path d="M12 2.8 20.5 7.3v9.4L12 21.2l-8.5-4.5V7.3z" />
      <path d="M3.5 7.3 12 11.8l8.5-4.5M12 11.8v9.4" />
    </>
  ),
  customers: (
    <>
      <circle cx="9" cy="8" r="3.3" />
      <path d="M2.8 20c.6-3.6 3.1-5.6 6.2-5.6s5.6 2 6.2 5.6" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M16 14.6c2.6.1 4.5 1.9 5 4.9" />
    </>
  ),
  vendors: (
    <>
      <path d="M3 20.5V10l5 3V10l5 3V10l5 3V4.5h3v16z" />
      <path d="M7 17h2M12 17h2M17 17h2" />
    </>
  ),
  grade: (
    <>
      <path d="m12 3 9 4.5-9 4.5-9-4.5z" />
      <path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5" />
    </>
  ),
  shapes: (
    <>
      <circle cx="7.5" cy="7.5" r="4" />
      <rect x="13" y="3.5" width="7.5" height="7.5" rx="1" />
      <path d="M12 13.5 17 21H7z" />
    </>
  ),
  approvals: (
    <>
      <path d="M12 2.8 19.5 5.6v5.6c0 4.6-3.2 8.3-7.5 9.9-4.3-1.6-7.5-5.3-7.5-9.9V5.6z" />
      <path d="m8.5 12 2.4 2.4 4.6-4.8" />
    </>
  ),
  import: (
    <>
      <path d="M12 3v12M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4 15.5V20h16v-4.5" />
    </>
  ),
  alerts: (
    <>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2H4.4z" />
      <path d="M10 21h4" />
    </>
  ),
  activity: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5.3l3.4 2" />
    </>
  ),
  tax: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="m9 14.5 6-6" />
      <circle cx="9.5" cy="9" r="1" />
      <circle cx="14.5" cy="14" r="1" />
    </>
  ),
  rupee: (
    <>
      <path d="M6.5 4h11M6.5 8.5h11M9 4c5.5 0 5.5 9-1.5 9H6.5L15 21" />
    </>
  ),
  ledger: (
    <>
      <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" />
      <path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19M9 7.5h6" />
    </>
  ),
  receive: (
    <>
      <path d="M3.5 9.5 12 5l8.5 4.5v9L12 23l-8.5-4.5z" />
      <path d="M12 9v8M8.8 13.8 12 17l3.2-3.2" />
    </>
  ),
  rack: (
    <>
      <path d="M4 3v18M20 3v18M4 7.5h16M4 13.5h16M4 19.5h16" />
      <rect x="7" y="9" width="4" height="4.5" rx="0.5" />
      <rect x="13" y="15" width="5" height="4.5" rx="0.5" />
    </>
  ),
  boxes: (
    <>
      <rect x="3" y="12" width="8" height="8" rx="1" />
      <rect x="13" y="12" width="8" height="8" rx="1" />
      <rect x="8" y="3.5" width="8" height="8" rx="1" />
    </>
  ),
  company: (
    <>
      <path d="M4 21V5.5L13 3v18M13 9h7v12M2.5 21h19" />
      <path d="M7.5 8h2M7.5 12h2M7.5 16h2M16 13h1.5M16 17h1.5" />
    </>
  ),
  users: (
    <>
      <circle cx="12" cy="8" r="3.8" />
      <path d="M4.5 21c.7-4.2 3.6-6.5 7.5-6.5s6.8 2.3 7.5 6.5" />
    </>
  ),
  roles: (
    <>
      <rect x="4" y="10.5" width="16" height="10.5" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v3" />
    </>
  ),
  list: (
    <>
      <path d="M9 6h11.5M9 12h11.5M9 18h11.5" />
      <circle cx="4.5" cy="6" r="1.2" />
      <circle cx="4.5" cy="12" r="1.2" />
      <circle cx="4.5" cy="18" r="1.2" />
    </>
  ),
  numbering: <path d="M9.5 3.5 7.5 20.5M16.5 3.5l-2 17M4 8.5h16.5M3.5 15.5H20" />,
  session: (
    <>
      <path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4.5" />
      <path d="m11.3 11.8 8.7-8.7M16.5 6.5l2.5 2.5M14 9l2 2" />
    </>
  ),
  logout: (
    <>
      <path d="M14 4.5H5.5v15H14" />
      <path d="M10.5 12H21M17.5 8.5 21 12l-3.5 3.5" />
    </>
  ),
  menu: <path d="M3.5 6.5h17M3.5 12h17M3.5 17.5h17" />,
  close: <path d="M5.5 5.5l13 13M18.5 5.5l-13 13" />,
  plus: <path d="M12 5v14M5 12h14" />,
  view: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5.3l3.4 2" />
    </>
  ),
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: string; className?: string }) {
  return (
    <svg className={className ? `icon ${className}` : 'icon'} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {PATHS[name] ?? PATHS.list}
    </svg>
  );
}
