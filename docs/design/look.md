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
