# The look of the ERP (Step 2d)

This is the **basic look** of every screen, matching the old prototype (v4_460): honey-gold side menu with a
honeycomb, red company name, navy text, cream page, white rounded cards. Only the look was copied, by looking at
the prototype's screens. No prototype code was copied or adapted.

Detailed screen-by-screen changes come later, in their own steps.

## Where it lives

| What | File |
|---|---|
| **Every colour and size** (the theme) | `web/src/theme/tokens.css` |
| The font files (Nunito, SIL Open Font License) | `web/src/theme/fonts/` |
| The honeycomb (our own drawing) | `web/src/theme/honeycomb.svg` |
| The official logo (one file for screens and PDF) | `web/public/brand/logo.png`; favicons `favicon-32.png`, `apple-touch-icon.png` |
| Shared styles of all screens | `web/src/styles.css` (uses only the theme's names) |
| Shared components | `web/src/ui.tsx`, `web/src/masters/kit.tsx`, `web/src/shell/` |
| Menu groups, icons, one-line descriptions, module tabs | `web/src/shell/menu.ts`, `web/src/shell/icons.tsx` |
| The check that screens use only the theme | `web/test/theme.test.ts` |

`web/test/theme.test.ts` fails if any screen or stylesheet writes its own colour (`#hex`, `rgb()`, `hsl()`), puts
a `style={…}` on an element, uses a font size or corner rounding that is not a theme size, or names a theme value
that does not exist.

## The logo

The company's **official logo** (red square frame, red "SS" cube, yellow crown), sent by the owner on 14 Nov 2026
as a 1000 × 1000 px JPG. It is stored as `web/public/brand/logo.png`: the same pixels, only saved as PNG (checked
pixel for pixel). Nothing was redrawn, recoloured or trimmed; its own white background is kept.

| Where | Size shown | Sharp? |
|---|---|---|
| Side menu | 72 px (144 px on a sharp phone or laptop screen) | Yes: the file is 1000 px |
| Header | 44 px | Yes |
| Login page | 72 px | Yes |
| Watermark | up to 420 px, 5% strength | Yes |
| Purchase order PDF (draft and confirmed) | 56 pt ≈ 2 cm, top left | Yes: about 1,280 dots per inch |
| Browser tab icon | 32 px (`favicon-32.png`), phone home screen 180 px (`apple-touch-icon.png`), scaled down from the logo | Yes |

The file is large enough for every use. The screens take it from one line (`--brand-logo` in
`web/src/theme/tokens.css`); the PDF reads the same file (`server/src/purchase/pdf.ts`), so a new logo is one
file to replace.

## The honeycomb

The two hexagon pictures the owner sent are stock images (one carries "alamy" marks, one is a "PSD file"
template), so they are not used and not in the repository. The honeycomb is our own drawing
(`web/src/theme/honeycomb.svg`, made from simple hexagon shapes): gold cells with soft light from above on darker
honey walls, one small tile that the browser repeats. A cream veil over it (`--veil-menu`) keeps the menu text
easy to read and fades the bottom of the menu towards cream.

## Colours

| Name | Code | Used for |
|---|---|---|
| `--brand-red` | `#D3171E` | Company name, user's initials circle |
| `--red` | `#C4161C` | Page titles, section headings, table headings, active menu item; errors |
| `--navy` | `#123C8C` | Body text, menu items, labels, values |
| `--navy-deep` | `#0B1F3A` | Main buttons, summary banner, notifications, section numbers |
| `--gold` | `#C8991A` | Line under the header, active tab underline, menu edge, secondary button |
| `--gold-soft` | `#F3D27A` | Border of summary (status) panels |
| `--gold-pale` | `#FFF4D6` | Active menu item "pill", hover |
| `--honey` | `#E8B94A` | Behind the honeycomb; yellow status dot |
| `--cream` | `#FBF6EA` | Page background (with a soft gradient to `#FBEFCF`) |
| `--paper` / `--paper-warm` | `#FFFFFF` / `#FFFDF7` | Cards, inputs / header, table heads, inner boxes |
| `--line` | `#E6DCC3` | Card and input borders |
| `--grey` | `#5A6782` | Notes, hints, descriptions, labels on view pages |
| `--ok` / `--ok-bg` | `#15803D` / `#EFFAF2` | Saved, Active |
| `--warn` / `--warn-bg` | `#92400E` / `#FFF7E0` | Warnings |
| `--danger` / `--danger-bg` | `#B91C1C` / `#FDEEEE` | Errors, Blocked, alert panels (pale pink, red border) |
| `--demo` | `#C2410C` | The DEMO banner: deeper orange (owner, 14 Nov 2026; was `#E8590C`) |
| Numbers on the navy banner | white `#FFFFFF`, green `#4ADE80`, lavender `#B4B8FF`, red `#FF7A7A`, orange `#FFB347` | Counts |
| Menu icons | red, navy, green `#15803D`, gold `#B07D0A`, violet `#6B21A8`, teal `#0E7490`, orange `#C2410C` | One colour per item |

Red is used **only** for the brand, titles and headings, and for errors, Blocked and warnings. Saved values stay
navy (step 2r1): a red value would be read as a problem.

## Text

- **Font:** Nunito (bold, rounded, like the prototype), kept inside the repository; no outside font service.
- **Sizes:** base 15 px. Inputs and saved values are the same size (step 2r1). Small capitals for labels 11 px
  (0.75 rem); notes 12.75 px; card headings 15 px capitals; page titles 21 px; KPI numbers 28.5 px.
- **Weights:** normal text 600, headings and labels 800, brand and numbers 900.

## Readability changes from the prototype

| Prototype | Here | Why |
|---|---|---|
| Body text 12 px | 15 px | 12 px is hard to read for a whole working day; inputs and values were already 15 px (step 2r1) |
| Grey notes `#7C8BA8` (contrast 3.2 on cream) | `#5A6782` (5.3) | The prototype's grey is below the usual minimum of 4.5 for small text |
| Red headings `#ED1C24` (4.1 on cream) | `#C4161C` (5.6) | Same red family, darker so small red text stays readable; the logo and company name keep the brighter brand red |
| Table headings 11 px red | 11 px red capitals, extra-bold, on a warm band | Kept the look; extra weight for contrast |
| Grey on the navy banner | `#C9D3E6` (11.0) | Labels stay easy to read on navy |

The DEMO banner is now the deeper orange `#C2410C` (owner, 14 Nov 2026): white extra-bold text on it has contrast
5.2, where the earlier `#E8590C` had 3.6.

## Spacing and shape

Corners: 6 px (small), 10 px (inputs, buttons, tiles), 14 px (cards), round (badges). Spacing steps of 4, 8, 12,
16, 24 and 32 px. Side menu 250 px wide; header at least 64 px high.

## Components

| Component | Look | Where |
|---|---|---|
| **Side menu** | Honeycomb gold, gold right edge. Top: logo, "SUMAN STEELS INDIA LLP" red bold capitals, "ERP" in small navy spaced capitals. User card: red circle with initials, name navy bold, role grey. Group headings in small spaced capitals. Items: small coloured icon + navy bold text. Active: pale cream pill, red text, red bar on the left | `shell/Layout.tsx` |
| **Menu groups** | The prototype's order; only groups with a built module: Purchase, Logistics, Masters, Control centre, Accounts / Tax & compliance, Administration. No "NEW" badges | `shell/menu.ts` |
| **Top header** | Warm white, gold line under it. Left: page title red bold, today's date small grey. Centre: logo, company name, "TOOL · ALLOY · DIE STEEL \| MUMBAI". Right: Log out (white, navy border). No search box (no global search exists yet) | `shell/Layout.tsx` |
| **Page area** | Cream with a soft gradient, the logo as a very faint watermark in the centre | `.main`, `.watermark` |
| **Page heading** | Icon + red bold title + one grey line describing the module | `shell/Layout.tsx`, `shell/menu.ts` |
| **Module tabs** | Under the heading: the module's own pages (list, new, import from Excel, and the open record). Icons, navy text, the current tab bold with a gold underline. Names never repeat a menu name ("Customer list") | `shell/menu.ts` `moduleTabs` |
| **Record tabs** (Details, Plants, History …) | Same look as the module tabs | `masters/kit.tsx` `Tabs` |
| **Summary banner** | Dark navy rounded panel, small white capital labels, large coloured numbers | `ui.tsx` `SummaryBanner` |
| **Card** | White, rounded, light border; heading navy bold capitals with a small gold icon | `ui.tsx` `Card` |
| **KPI tile** | White, coloured left border by meaning (red: needs action, navy: count, green: good, gold: draft), small capital label, large navy number, small grey note. On the Dashboard each tile opens its list already filtered exactly as counted ("Clear filters" shows every row) | `ui.tsx` `KpiTile`, `screens/Dashboard.tsx` |
| **Alert panel** | Pale pink, red border, red bold heading | `ui.tsx` `AlertPanel` |
| **Status panel** | Gold border, red title, lines with red / green / yellow dots | `ui.tsx` `StatusPanel` |
| **Form section** | Each section its own card: small navy numbered square, red bold heading. The number sits on the box, not in the heading, so screen readers still read the plain heading | `masters/kit.tsx` `Section` + `fieldset.section` |
| **Label / input** | Labels navy extra-bold small capitals, required marked with a red `*`; inputs white, rounded, light border, value navy bold | `FormField`, `Field` |
| **Choice ticks** | Bordered tiles in a grid; a ticked tile turns pale blue with a navy border | `.checks` |
| **Buttons** | Main action navy; check/verify and Block red outline; secondary warm white with border; gold for a second highlighted action; outline navy for Log out | `button.primary/.danger/.secondary/.gold/.outline` |
| **Badges** | Rounded: green Active, red Blocked/Inactive, amber warnings, red-amber "Credit limit missing" | `.tag` |
| **Table** | Red capital headings on a warm band; navy bold values; a row lights up cream on hover; inactive rows greyed | `table`, `.list` |
| **Notification** | Dark navy rounded box at the bottom right. Ready, not used yet: today every screen shows its result next to the button that caused it (and the tests read it there) | `ui.tsx` `Notification` |
| **DEMO banner** | Full-width orange bar, always on top, cannot be closed; the header and menu stay below it | `DemoBanner.tsx` |

## Home and the app icons (Step 2h)

**Home** (`web/src/screens/Home.tsx`) opens after login and from the header logo, which is the Home button. It also
opens for any page the person may not open. It shows:

- a greeting by India time ("Good morning" before 12:00, "Good afternoon" before 17:00, then "Good evening"), the
  first name, today's date and the **How to** button (guide: `docs/sop/home.md`);
- **chips** for what is waiting, each opening its list with the same filter it counted: approvals waiting, orders
  waiting for the Owner, draft purchase orders, GRNs waiting for approval, GRN reversals to decide, bars waiting for
  QC, bars on QC hold, rejected bars to return, stock with rate pending, MTC pending, proposed requisitions,
  requisitions to order. Only chips whose list the person may read; the 3b2 chips follow the "waiting for you" rule
  (`waitsFor` in `web/src/shell/counts.ts`): QC waiting for Stores and Owners, held bars for those who release,
  rejected bars for Stores and Purchase, proposals for Stores and Purchase, reversals for the Owners. The counts come from one place,
  `web/src/shell/counts.ts`, which the Dashboard uses too;
- **app tiles** in groups, in this order: Overview (the Dashboard; Reports joins it later), Sales, Purchase,
  Stock & Operations, Masters, Control & Accounts. A tile is
  an 84 px white rounded square with a thin gold edge and a soft shadow, the icon inside and the name under it. A red
  badge shows where something waits; the tile lifts on hover. Only modules that exist and that the role may open; a
  group with no tile is hidden (Sales today). The side menu is unchanged; the tiles are a quicker way in.

On a phone the tiles sit in 4 columns (3 on a phone narrower than 380 px), the chips slide sideways, and the
header keeps the logo (the Home button) while the company name leaves the header.

**The red badge** counts what waits for **this person** to act on (owner, 16 Nov 2026; `badgeFor` in
`web/src/shell/counts.ts`). Someone with nothing to act on sees no badge.

| Tile | Group | Opens | Red badge: who sees what |
|---|---|---|---|
| Dashboard | Overview | `/dashboard` | — |
| Requisitions | Purchase | `/requisitions` | may order (Purchase, Owners): requisitions still to order; else may raise them (Stores, Accounts head): draft requisitions to submit |
| Purchase orders | Purchase | `/purchase-orders` | may approve (Owners): orders waiting for the Owner's approval; else may make orders (Purchase): draft orders |
| GRN | Purchase | `/grns` | may review weight differences (Owners): GRNs waiting for approval; else may receive (Stores, Purchase, Accounts head): draft GRNs to submit |
| Stock | Stock & Operations | `/stock` | — (rate pending and MTC pending are chips) |
| Quality check | Stock & Operations | `/qc` (with Return challans and MTC in its menu) | may mark QC (Stores, Owners): bars waiting for QC; else may release: bars on QC hold (3b2) |
| Racks | Stock & Operations | `/racks` | — |
| Opening stock | Stock & Operations | `/opening-stock` | — |
| Customers | Masters | `/customers` | — |
| Vendors | Masters | `/vendors` | — |
| Products & grades | Masters | `/products` | — |
| Transporters | Masters | `/transporters` | — |
| Tax & HSN | Control & Accounts | `/hsn-codes` | — |
| Import from Excel | Control & Accounts | `/import` (the import pages the role may open) | — |
| Approvals | Control & Accounts | `/approvals` | what this person may decide, never their own requests |
| Alerts | Control & Accounts | `/alerts` | alerts not yet seen |
| Activity log | Control & Accounts | `/activity-log` | — |
| Users & roles | Control & Accounts | `/users` | — |
| Settings | Control & Accounts | `/company` | — |

### The app icons

The icons are the owner's approved set, `docs/design/suman-steel-icons.html` (original drawings, 64 × 64; no Odoo,
Microsoft, WhatsApp or other brand logos). `npm run icons` (`tools/icons/build.ts`, `tools/icons/sheet.ts`) turns
each drawing into one file in **one folder, `web/src/icons/app/`**:

- the same shapes and coordinates;
- each colour becomes its theme name `--art-…` in `web/src/theme/tokens.css`. A colour that already is a theme
  colour points to it (`--art-red-2` is `--red`, `--art-glow` is `--num-orange`, `--art-white` is `--paper`);
- the shared gradients (steel, steel side, bar end, gold, red, navy, hot steel, glow) are defined once
  (`gradients.tsx`), drawn once on every page.

`web/test/appIcons.test.ts` checks that every file is exactly what the sheet gives: nobody draws over them.

**Slightly bolder for small sizes** (the shapes stay; only line widths and one text size grow):

| Icon | Change |
|---|---|
| GRN (crane) | jib lattice 1.2 → 2, hoist cable 1.5 → 2.5, hook 2 → 2.8, lifting slings 1.2 → 2 |
| Cutting (bandsaw) | the cut line 2 → 3 wide, same centre |
| Quotations (price tag) | a 1.5 gold-brown edge on the tag; the ₹ sign 11 → 13 |

**Added:** `icon-opening-stock` (16 Nov 2026), drawn in the set's own style from its parts (bar ends, the navy
clipboard with the gold clip, the green tick, the red strap, the gold base), added to the sheet with a note, for the
owner to approve.

**Not converted:** "WhatsApp (v2)", a chat bubble on the sheet. It is not a planned module and is named after a brand.

**The full planned list** (one icon file each, already in `web/src/icons/app/`; a module gets its tile when it is built):

| Icon file | Module | Group | Built? |
|---|---|---|---|
| `dashboard` | Dashboard | Overview | yes |
| `quotation` | Quotations | Sales | later |
| `so` | Sales orders | Sales | later |
| `challan` | Delivery challan | Sales | later |
| `invoice` | Sales invoice | Sales | later |
| `receivables` | Receivables | Sales | later |
| `requisition` | Requisitions | Purchase | yes |
| `po` | Purchase orders | Purchase | yes |
| `grn` | GRN | Purchase | yes |
| `payments` | Vendor payments | Purchase | later |
| `qc` | Quality check | Stock & Operations | yes (3b2) |
| `complaints` | Complaints | Stock & Operations | later |
| `stock` | Stock | Stock & Operations | yes |
| `opening-stock` | Opening stock (added in Step 2h in the set's style, for the owner to approve) | Stock & Operations | yes |
| `racks` | Racks | Stock & Operations | yes |
| `cutting` | Cutting | Stock & Operations | later |
| `nesting` | Plate nesting | Stock & Operations | later |
| `jobwork` | Job work | Stock & Operations | later |
| `transfer` | Branch transfer | Stock & Operations | later |
| `customers` | Customers | Masters | yes |
| `vendors` | Vendors | Masters | yes |
| `products` | Products & grades | Masters | yes |
| `transport` | Transporters | Masters | yes |
| `tax` | Tax & HSN | Control & Accounts | yes |
| `imports` | Import from Excel | Control & Accounts | yes |
| `tally` | Tally link | Control & Accounts | later |
| `reports` | Reports | Overview | later |
| `approvals` | Approvals | Control & Accounts | yes |
| `alerts` | Alerts | Control & Accounts | yes |
| `activity` | Activity log | Control & Accounts | yes |
| `users` | Users & roles | Control & Accounts | yes |
| `settings` | Settings | Control & Accounts | yes |

The side menu keeps its own small line icons (`web/src/shell/icons.tsx`); the app icons are for the Home tiles.

## Laptop and phone

- **Laptop (1440 px):** menu on the left, header with the brand in the centre.
- **Narrower than 1100 px:** the brand leaves the header centre (it stays in the menu).
- **Phone (under 860 px):** the menu folds behind the ☰ button at the top left. It opens over the page with a dark
  veil, and closes when a page is chosen or the veil is tapped. View pages show label above value; wide tables
  scroll sideways inside their card.

## What was not copied, and why

| Prototype | Why not |
|---|---|
| Tally Sync, AI Capture, + New SO, Reload / Clear Demo, Test Checklist, Dark, ERP Test Center buttons | Those features are not built: no dead buttons |
| Global search box | No search across the ERP exists yet |
| Menu groups Sales, Inventory, Processing, Quality, Reports, Documents, Sales tools, Developer mode | No module in them is built yet; each group appears when its first module is built |
| "NEW" and "Live" badges in the menu | Asked not to |
| Module dashboards (Customer Master → Dashboard tab with counts by city, recently added …) | New screens: later steps, screen by screen |
| The prototype's logo drawing and challan letterhead image | The prototype's logo is a hand-drawn copy; the company's official logo file is used instead |
| 12 px text, light grey notes | Readability (table above) |

## Phones and tablets (Phase 3c)

Same colours and look; only the layout adapts. The rules live at the end of `web/src/styles.css`:

- **Up to 860 px (tablet, large phone):** the side menu is a drawer behind the ☰ button; tables scroll inside their own box and never widen the page; buttons and fields are at least `--touch` (2.75 rem) tall; forms stack; module tabs scroll sideways; the buttons of a record wrap.
- **Up to 640 px (phone):** every list row becomes a card; each value shows what it is (`data-label`, set once in `ListPage`).
- **The check:** `tools/e2e/responsive.spec.ts` opens 22 screens at 390 px and 768 px and fails if a page scrolls sideways or a phone control is under 40 px tall. `npm run e2e:record` also writes a picture of each to `docs/screens/responsive/`.

## The refined look (Apple pass, 26 Nov 2026)

The owner found the first look "ancient and cheap". Same colours; the way they are used changed (Apple's *Designing Fluid Interfaces* and typography talks, translated for the web):

- **Type:** the system font (San Francisco on Apple devices) instead of Nunito, at weights 400 / 500 / 650 instead of 600 / 800 / 900. Page titles are navy-deep, 1.75 rem, tracking −0.03 em. Labels and table headings are sentence case and grey, no longer red capitals. Figures use tabular numbers.
- **Surfaces:** a flat warm page; the honeycomb menu is a soft panel with a white pill for the open page; the header is a frosted bar (`--glass`, blur) with a hairline instead of the gold rule; cards have a layered shadow and 20 px corners, no outline; dashboard figures lose their coloured edges.
- **Feedback:** every button answers the press at once (`scale(0.97)`, 100 ms), controls settle in 140 ms, a lifted tile on hover; focus is a soft 4 px ring.
- **Accessibility:** `prefers-reduced-motion` removes the movement, `prefers-reduced-transparency` makes the header solid, `prefers-contrast: more` adds outlines.
- **Where:** new names in `theme/tokens.css` (`--glass*`, `--hairline*`, `--focus-ring`, `--shadow-lift`, `--r-xl`); the rules are one block, "the refined look", in `styles.css`, written after the base rules so no screen was touched.
- **Not changed:** the colours, the logo, the layout of each screen, the DEMO banner.

## Components: shadcn/ui on the ERP's theme (Phase 3c)

The owner asked for modern open-source building blocks. What was added, and why it cannot change the look by surprise:

| Library | Used for | Where |
|---|---|---|
| **Radix UI** (Popover, Dialog, Tooltip, Slot) | accessible pop-ups: focus kept inside, Escape closes, screen-reader names | `web/src/components/ui/` |
| **shadcn/ui** pattern (`cva`, `clsx`, `tailwind-merge`) | the Button, Popover, Dialog, Tooltip and Toaster components | `web/src/components/ui/`, `web/src/lib/utils.ts` |
| **Tailwind CSS v4**, utilities only | the classes those components use | `web/src/theme/tailwind.css` |
| **Sonner** | toasts: "Posted as PV/…" leaves by itself | `components/ui/sonner.tsx` |
| **Motion** | a page arrives with a critically damped spring (no overshoot); none for people who asked for less motion | `shell/Layout.tsx` |
| **Lucide** | spinner and close icons inside the new components (the branded menu icons stay) | |

**Rules:** Tailwind has **no reset** (no preflight), its palette is cleared and every colour, radius and shadow name points at a name in `tokens.css`; our own stylesheet is unlayered and wins where they meet. So nothing already built changes, the theme test still guards colours and sizes, and a new component takes its colours from the theme like everything else.

**Already moved over:** the reason box of every "Cancel / Reject / Close with a reason" button is now a Radix Popover; posting a bill or a debit note asks first in a Dialog; success messages on the bill, transporter-bill and debit-note screens are toasts. More screens move to these components in later steps.

## Finance menu (Tally link)

A new **Finance** group holds the Tally screens: *Tally connection*, *Tally voucher queue*, *ERP against Tally*. Same components and colours as every other screen; see `docs/data-model/tax_tally.md` for what they do.

## The professional pass (10 Dec 2026)

Team request: tidy every module so it looks professional. Same brand; a calmer, more orderly use of it. The rules are one block of that name in `styles.css`, before the phone rules.

- **Text** is `--ink` (dark navy). Bright navy is only for what can be pressed; a "please check" panel is amber, never green.
- **Menu:** groups fold (`<details>`), the menu scrolls to the open page, the logo stays on top. The header shows *group / section*; **How to** always sits at the right of the page title (`#page-actions`).
- **Lists:** a column says how it reads with `as: 'num'` (right-aligned figures) or `as: 'line'` (one line). Export and the main button sit together on the right. A table too wide for its card scrolls inside `.list-scroll`.
- **Forms:** one grid of equal columns (260 px or more) for every section.
- **Dashboard:** each count once, in three groups; a figure is coloured only when something waits. The navy banner stays on Stock and Tally.
- **Home:** tiles for Purchase bills, Transporter bills, Debit notes and Tally link.
- **Plain words (SC04):** no rule codes or phase numbers on screen. A refusal from the server loses its code in `web/src/api.ts` (`plain`); `web/test/plainWords.test.ts` checks the screens.
- **Not changed:** the logo, the brand colours, what any button does, every permission.
