# Vowly — Stitch Agentic Design System

Visual reference screens, verbatim Stitch HTML/Tailwind prototypes, rendered PNG screenshots, and machine-readable design tokens for Vowly (28 screens across 14 Light & Dark flows, plus 4 AI assistant overlay states).

---

## How to Use This for Development (Codex & Agents)

1. **Discover screens programmatically via [`manifest.json`](./manifest.json)** — Lists every screen ID, flow group, theme (`light` / `dark`), form factor (`desktop` / `mobile`), viewport, HTML path, PNG preview path, pixel dimensions, key components, and paired Light/Dark counterpart (`pairId`).
2. **Inspect rendered visuals (`preview.png` & `ai-overlay.png`)** — View the PNGs directly to verify layout proportions, visual hierarchy, color contrast, spacing, and modal/drawer layering without needing a running browser.
3. **Read the corresponding HTML (`code.html`)** — Extract exact Tailwind utility classes, `data-design-text-token` attributes, semantic landmarks, copy, and interactive affordances (`<dialog>`, segmented toggles, steppers, drawers).
4. **Regenerate PNG previews after any screen change:**
   ```bash
   node scripts/render-stitch-screens.mjs
   ```
   Requires Node.js >= 22 (built-in `WebSocket` and `fetch`) and Google Chrome or Microsoft Edge (set `CHROME_PATH` if installed in a non-standard location).

---

## Alignment with `DESIGN.md` & `AGENTS.md`

- **Relationship to [`DESIGN.md`](../../../DESIGN.md):** The root `DESIGN.md` documents the baseline light React workspace at commit `3ae95f1`. This Stitch package refines the light palette slightly for contrast and introduces a complete paired **Dark** palette:
  - Light primary sage: `#3E5C4B` (hover `#31493B`) vs `#486755` in `DESIGN.md`
  - Light canvas / linen / border: `#F7F4EE` / `#EFEAE1` / `#E0D9CD` vs `#FAF8F4` / `#F3EFE8` / `#E5DED2` in `DESIGN.md`
  - Dark palette: `#181715` canvas, `#211F1C` surface, `#2A2723` linen, `#1D1B18` rail, `#9BC5AD` primary sage, `#F4EFE6` ink
  - Typography (`Fraunces`, `Plus Jakarta Sans`, `IBM Plex Mono` with tabular numerals), 4px spacing rhythm, `field-compact`/`control`/`panel`/`pill` radii, and 5-destination navigation order (**Overview → Events → Budget → Vendors → Payments**) remain aligned.
- **Relationship to [`AGENTS.md`](../../../AGENTS.md):** These Stitch screens are **visual and UX references only** with illustrative sample data. Any production implementation must preserve Vowly's core boundaries:
  - AI extracts facts or previews natural-language edits; **deterministic TypeScript calculates all financial totals, tax/gratuity bases, and payment schedules**.
  - Unresolved fees, unknown currencies, unconfirmed guest-tier rules, or pending quote reviews must **block approval/booking** (visible in the `Needs review` callouts across Overview, Budget, Vendors, and Compare Quotes).
  - Deposits and installments remain **unpaid by default** until explicitly confirmed by the user.

---

## Design Tokens

### Color Palette (Light & Dark)

| Token | Light | Dark | Intended Role |
| --- | --- | --- | --- |
| `primary` | `#3E5C4B` | `#9BC5AD` | Primary CTA fills, active accents |
| `primary-hover` | `#31493B` | `#87B69B` | Hover state for primary actions |
| `on-primary` | `#FFFFFF` | `#14281E` | Text/icon on primary fill |
| `canvas` | `#F7F4EE` | `#181715` | Main workspace background |
| `surface` | `#FFFFFF` | `#211F1C` | Cards, dialogs, drawers, inputs |
| `linen` | `#EFEAE1` | `#2A2723` | Neutral tracks, footers, chips, hover fills |
| `rail` | `#EFEAE1` | `#1D1B18` | Persistent 256px left rail & mobile bars |
| `border` | `#E0D9CD` | `#38342F` | Hairline borders and dividers |
| `ink` | `#1E1C19` | `#F4EFE6` | Primary text and headings |
| `muted-ink` | `#686157` | `#A8A095` | Supporting copy, metadata, inactive nav |
| `sage-soft` / `sage-border` / `sage-ink` | `#E2EFE6` / `#B8D6C2` / `#1E3A2B` | `#213128` / `#365242` / `#BFE2CE` | Positive/booked states, AI triggers, privacy callouts |
| `lavender-soft` / `lavender-border` / `lavender-ink` | `#EDE6F8` / `#CEC0EA` / `#3E2C66` | `#282334` / `#443B59` / `#D9CCF5` | Comparison callouts, selected event accents |
| `blush-soft` / `blush-border` / `blush-ink` | `#F7E5EB` / `#E5C0CE` / `#66283C` | `#332128` / `#543541` / `#F3C6D3` | Event & category accent treatments |
| `peach-soft` / `peach-border` / `peach-ink` | `#FAE8DC` / `#E8C6B0` / `#6B361C` | `#34261E` / `#573E31` / `#F5CEB8` | Review/attention badges, unresolved dates |
| `blue-soft` / `blue-border` / `blue-ink` | `#E1EEF8` / `#B8D4EC` / `#1E4363` | `#1E2B37` / `#344A5E` / `#BDD9F2` | Upcoming payment due badges and highlight cards |
| `danger-soft` / `danger-ink` | `#FCE6E6` / `#8F1D1D` | `#3B2022` / `#F7B4B4` | Error/alert surfaces and destructive states |

### Typography Scale (`Fraunces`, `Plus Jakarta Sans`, `IBM Plex Mono`)

| Token (`text-*`) | Font Family | Size / Line Height | Weight / Tracking |
| --- | --- | --- | --- |
| `display-lg` | Fraunces | `36px / 44px` | `500` (`-0.5px`) |
| `display-lg-mobile` | Fraunces | `28px / 36px` | `500` (`-0.25px`) |
| `headline-lg` | Fraunces | `30px / 38px` | `500` (`-0.25px`) |
| `headline-sm` | Fraunces | `18px / 26px` | `600` |
| `title-md` | Plus Jakarta Sans | `16px / 24px` | `600` |
| `body-md` | Plus Jakarta Sans | `14px / 22px` | `400` |
| `label-md` | Plus Jakarta Sans | `12px / 16px` | `500` |
| `label-sm` | Plus Jakarta Sans | `11px / 14px` | `500` |
| `amount-lg` | IBM Plex Mono | `30px / 36px` | `600` |
| `amount-md` | IBM Plex Mono | `18px / 24px` | `600` |
| `amount-sm` | IBM Plex Mono | `14px / 20px` | `500` |

### Radii, Spacing & Motion

- **Border radii:** `field-compact` (`8px`), `control` (`12px`), `panel` (`16px`), `pill` (`9999px`)
- **Spacing scale:** `xs` (`4px`), `sm` (`8px`), `md` (`12px`), `lg` (`16px`), `xl` (`20px`), `xxl` (`24px`), `section` (`32px`)
- **Motion:** `state-change` (`150ms ease-out`), `surface-enter` (`250ms cubic-bezier(0.2, 0, 0, 1)`), `surface-exit` (`150ms cubic-bezier(0.3, 0, 1, 1)`), `amount-update` (`900ms ease-out`)
- **Icons:** Lucide (`lucide@latest`, `aria-hidden="true"` on decorative icons)

---

## Screen Catalog

### 1. Core Navigation Pages (Desktop `1440×1024`)

| Flow | Light Screen | Dark Screen | Key UI & Domain Details |
| --- | --- | --- | --- |
| **Overview** | [`vowly_overview_light`](./screens/vowly_overview_light/code.html) | [`vowly_overview_desktop`](./screens/vowly_overview_desktop/code.html) | Left rail (`Maya & Jordan`, `CAD`), inline AI prompt bar, 3-column summary (`$38,066` estimated / `$40,000` target / `$1,934` left, `1 quote missing details`), 3 event cards, St-Laurent Pavilion attention card, Oakwood next payment card (`$17,001`), plus `dialog#modal-standard` AI preview. |
| **Events** | [`vowly_events_light`](./screens/vowly_events_light/code.html) | [`vowly_events_desktop`](./screens/vowly_events_desktop/code.html) | Selectable event cards (`Garden Reception`, `Ceremony`, `Evening Reception`), selected event detail card with `−10` / `+10` guest count stepper, event total (`$19,001 CAD`), and linked vendors (`Oakwood Estate Catering`). |
| **Budget** | [`vowly_budget_light`](./screens/vowly_budget_light/code.html) | [`vowly_budget_desktop`](./screens/vowly_budget_desktop/code.html) | Summary cards (`Estimated total`, `Left in budget`, `Already paid $1,059`), event/status filters, search bar, expandable rows (`Lumina Studio`, `St-Laurent Pavilion` with `Needs review` blocker banner, `Oakwood Estate Catering`). |
| **Vendors** | [`vowly_vendors_light`](./screens/vowly_vendors_light/code.html) | [`vowly_vendors_desktop`](./screens/vowly_vendors_desktop/code.html) | Segmented `All vendors (8)` / `Compare quotes` toggle, category/status filters, single-favorite-per-category rule (`Use for budget`), revision savings badge (`Saved $9,000`), and shared multi-event photography badge. |
| **Payments** | [`vowly_payments_light`](./screens/vowly_payments_light/code.html) | [`vowly_payments_desktop`](./screens/vowly_payments_desktop/code.html) | Installment KPIs (`Next due · Thu, Jul 1, 2027`, `Paid so far`, `Still to pay $22,179`), due-date grouped sections, `Dates to be confirmed (2)` group, `Mark paid` actions with payer labels, and collapsible `Paid history (1)`. |

### 2. Responsive Mobile (`390×884` @ 2x DPR → `780×1768px`)

| Flow | Light Screen | Dark Screen | Key UI & Domain Details |
| --- | --- | --- | --- |
| **Overview Mobile** | [`vowly_overview_mobile_light`](./screens/vowly_overview_mobile_light/code.html) | [`vowly_overview_mobile`](./screens/vowly_overview_mobile/code.html) | Sticky top bar (`Vowly`, `Maya & Jordan`, `Ask` AI pill, theme toggle), compact budget progress card, stacked event & next-payment cards, fixed 5-tab bottom navigation bar, and mobile AI bottom sheet (`dialog#ai-overlay`). |

### 3. Decision & Import Flows (Desktop `1440×1024`)

| Flow | Light Screen | Dark Screen | Key UI & Domain Details |
| --- | --- | --- | --- |
| **Compare Quotes** | [`vowly_compare_quotes_light`](./screens/vowly_compare_quotes_light/code.html) | [`vowly_compare_quotes_dark`](./screens/vowly_compare_quotes_dark/code.html) | Non-destructive Event/Category/Test guest count (`150`) bar, lavender `Key difference` banner, and side-by-side table comparing `Harbourview Hall` (`$13,616.50`, unstated staffing/gratuity) vs `St-Laurent Pavilion` (`$14,827.86 known costs so far`). |
| **Import Vendor Quote** | [`vowly_import_quote_light`](./screens/vowly_import_quote_light/code.html) | [`vowly_import_quote_dark`](./screens/vowly_import_quote_dark/code.html) | Centered modal with 3-tab source switcher (`Paste message`, `Screenshot`, `PDF file`), raw message textarea, explicit private-workspace AI consent notice, `Continue manually`, and `Extract quote details`. |
| **Vendor Detail Drawer** | [`vowly_vendor_drawer_light`](./screens/vowly_vendor_drawer_light/code.html) | [`vowly_vendor_drawer_dark`](./screens/vowly_vendor_drawer_dark/code.html) | Right-aligned 672px drawer over dimmed Vendors shell for `Oakwood Estate Catering` (`$19,000.95 CAD`), `Booked / Quoted / Archived` status control, `Edit quote` / `Import revision`, line items, 3 accordions, and couple notes. |

### 4. Workspace & Creation Dialogs / Menus (Desktop `1440×1024`)

| Flow | Light Screen | Dark Screen | Key UI & Domain Details |
| --- | --- | --- | --- |
| **Quick-Add Dropdown** | [`vowly_quick_add_dropdown_light`](./screens/vowly_quick_add_dropdown_light/code.html) | [`vowly_quick_add_dropdown_dark`](./screens/vowly_quick_add_dropdown_dark/code.html) | Open `+ Add quote or expense` rail popover offering `Import vendor quote`, `Add manual expense`, `Add vendor`, and `Create event`. |
| **Workspace Switcher** | [`vowly_workspace_switcher_light`](./screens/vowly_workspace_switcher_light/code.html) | [`vowly_workspace_switcher_dark`](./screens/vowly_workspace_switcher_dark/code.html) | Open `Your workspaces` rail popover switching between `Maya & Jordan` and `Priya & Sam`, plus `Create new wedding workspace` and `Workspace settings`. |
| **Workspace Settings** | [`vowly_workspace_settings_light`](./screens/vowly_workspace_settings_light/code.html) | [`vowly_workspace_settings_dark`](./screens/vowly_workspace_settings_dark/code.html) | Centered dialog to configure Workspace name, Couple names, Location, Wedding date, Currency (`CAD`/`USD`/`EUR`), and Overall budget target. |
| **Create Event** | [`vowly_create_event_light`](./screens/vowly_create_event_light/code.html) | [`vowly_create_event_dark`](./screens/vowly_create_event_dark/code.html) | Centered dialog with Event name, Date, Time window, Planned guest count, Budget target, Location, Planning status pills, 5 pastel card color swatches, and Notes. |
| **Add Manual Expense** | [`vowly_add_expense_light`](./screens/vowly_add_expense_light/code.html) | [`vowly_add_expense_dark`](./screens/vowly_add_expense_dark/code.html) | Centered dialog with Expense name, Category chips, Price source (`User-entered allowance`, `Vendor quote`, `Confirmed booking`), optional CAD allowance, Events covered toggles, and Notes. |

---

## Visual Gallery (Light & Dark)

### Overview (Desktop)

| Light (`vowly_overview_light`) | Dark (`vowly_overview_desktop`) |
| :---: | :---: |
| ![Overview Light](./screens/vowly_overview_light/preview.png) | ![Overview Dark](./screens/vowly_overview_desktop/preview.png) |

#### Overview — AI Assistant Modal Overlay

| Light (`ai-overlay.png`) | Dark (`ai-overlay.png`) |
| :---: | :---: |
| ![Overview AI Modal Light](./screens/vowly_overview_light/ai-overlay.png) | ![Overview AI Modal Dark](./screens/vowly_overview_desktop/ai-overlay.png) |

### Overview (Mobile) & Mobile AI Bottom Sheet

| Light (`vowly_overview_mobile_light`) | Dark (`vowly_overview_mobile`) | Light AI Sheet | Dark AI Sheet |
| :---: | :---: | :---: | :---: |
| ![Overview Mobile Light](./screens/vowly_overview_mobile_light/preview.png) | ![Overview Mobile Dark](./screens/vowly_overview_mobile/preview.png) | ![Mobile AI Sheet Light](./screens/vowly_overview_mobile_light/ai-overlay.png) | ![Mobile AI Sheet Dark](./screens/vowly_overview_mobile/ai-overlay.png) |

### Events

| Light (`vowly_events_light`) | Dark (`vowly_events_desktop`) |
| :---: | :---: |
| ![Events Light](./screens/vowly_events_light/preview.png) | ![Events Dark](./screens/vowly_events_desktop/preview.png) |

### Budget

| Light (`vowly_budget_light`) | Dark (`vowly_budget_desktop`) |
| :---: | :---: |
| ![Budget Light](./screens/vowly_budget_light/preview.png) | ![Budget Dark](./screens/vowly_budget_desktop/preview.png) |

### Vendors

| Light (`vowly_vendors_light`) | Dark (`vowly_vendors_desktop`) |
| :---: | :---: |
| ![Vendors Light](./screens/vowly_vendors_light/preview.png) | ![Vendors Dark](./screens/vowly_vendors_desktop/preview.png) |

### Payments

| Light (`vowly_payments_light`) | Dark (`vowly_payments_desktop`) |
| :---: | :---: |
| ![Payments Light](./screens/vowly_payments_light/preview.png) | ![Payments Dark](./screens/vowly_payments_desktop/preview.png) |

### Compare Quotes

| Light (`vowly_compare_quotes_light`) | Dark (`vowly_compare_quotes_dark`) |
| :---: | :---: |
| ![Compare Quotes Light](./screens/vowly_compare_quotes_light/preview.png) | ![Compare Quotes Dark](./screens/vowly_compare_quotes_dark/preview.png) |

### Import Vendor Quote

| Light (`vowly_import_quote_light`) | Dark (`vowly_import_quote_dark`) |
| :---: | :---: |
| ![Import Quote Light](./screens/vowly_import_quote_light/preview.png) | ![Import Quote Dark](./screens/vowly_import_quote_dark/preview.png) |

### Vendor Detail Drawer

| Light (`vowly_vendor_drawer_light`) | Dark (`vowly_vendor_drawer_dark`) |
| :---: | :---: |
| ![Vendor Drawer Light](./screens/vowly_vendor_drawer_light/preview.png) | ![Vendor Drawer Dark](./screens/vowly_vendor_drawer_dark/preview.png) |

### Quick-Add Dropdown

| Light (`vowly_quick_add_dropdown_light`) | Dark (`vowly_quick_add_dropdown_dark`) |
| :---: | :---: |
| ![Quick-Add Dropdown Light](./screens/vowly_quick_add_dropdown_light/preview.png) | ![Quick-Add Dropdown Dark](./screens/vowly_quick_add_dropdown_dark/preview.png) |

### Workspace Switcher

| Light (`vowly_workspace_switcher_light`) | Dark (`vowly_workspace_switcher_dark`) |
| :---: | :---: |
| ![Workspace Switcher Light](./screens/vowly_workspace_switcher_light/preview.png) | ![Workspace Switcher Dark](./screens/vowly_workspace_switcher_dark/preview.png) |

### Workspace Settings

| Light (`vowly_workspace_settings_light`) | Dark (`vowly_workspace_settings_dark`) |
| :---: | :---: |
| ![Workspace Settings Light](./screens/vowly_workspace_settings_light/preview.png) | ![Workspace Settings Dark](./screens/vowly_workspace_settings_dark/preview.png) |

### Create Event

| Light (`vowly_create_event_light`) | Dark (`vowly_create_event_dark`) |
| :---: | :---: |
| ![Create Event Light](./screens/vowly_create_event_light/preview.png) | ![Create Event Dark](./screens/vowly_create_event_dark/preview.png) |

### Add Manual Expense

| Light (`vowly_add_expense_light`) | Dark (`vowly_add_expense_dark`) |
| :---: | :---: |
| ![Add Expense Light](./screens/vowly_add_expense_light/preview.png) | ![Add Expense Dark](./screens/vowly_add_expense_dark/preview.png) |
