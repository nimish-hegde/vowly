---
version: alpha
name: Vowly
description: A calm wedding planning and financial decision workspace for self-planning couples.
colors:
  primary: "#486755"
  primary-hover: "#395344"
  on-primary: "#FFFFFF"
  canvas: "#FAF8F4"
  surface: "#FFFFFF"
  linen: "#F3EFE8"
  border: "#E5DED2"
  ink: "#22201D"
  muted-ink: "#6B655C"
  sage-soft: "#DFEFE4"
  sage-border: "#B6D7C0"
  lavender-soft: "#EAE2F7"
  lavender-border: "#CBBCE8"
  lavender-ink: "#42306B"
  blush-soft: "#F8E2E8"
  blush-border: "#E9BECB"
  blush-ink: "#6F2D41"
  peach-soft: "#FCE5D7"
  peach-border: "#ECC4AC"
  peach-ink: "#733B20"
  blue-soft: "#DCEBF8"
  blue-border: "#B5D3EE"
  blue-ink: "#214869"
  danger-soft: "#FEE2E2"
  danger-ink: "#991B1B"
typography:
  page-title:
    fontFamily: Fraunces
    fontSize: 30px
    fontWeight: 500
  body:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
    fontWeight: 400
  small-label:
    fontFamily: Plus Jakarta Sans
    fontSize: 12px
    fontWeight: 500
  amount:
    fontFamily: IBM Plex Mono
    fontSize: 30px
    fontWeight: 600
    fontFeature: '"tnum"'
rounded:
  field-compact: 8px
  control: 12px
  panel: 16px
  pill: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  xxl: 24px
  section: 32px
motion:
  amount-update:
    duration: 900ms
    timingFunction: ease-out
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.control}"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
---

## Overview

Vowly helps a self-planning couple turn vendor replies into a decision they can explain to each other. Its defining loop is to capture a quote, check the evidence, compare like-for-like offers, and return when numbers or terms change. The look is warm and restrained. Ivory canvas, linen structure, white working surfaces, thin taupe borders, sage actions, editorial headings and precise figures make dense financial information approachable. Screens emphasize the workspace and source documents, with restrained line icons and minimal decoration.

This file describes the React workspace at commit `3ae95f1`. YAML colors come from the stylesheet and recurring component values. Type sizes, spacing and radii in front matter are representative component values, with responsive exceptions described below. The product specification supplies design intent. Its three static mockups are exploratory references. Hosted upload and extraction availability depends on the environment, permissions and runtime gates.

## Colors

| Role | Existing use |
| --- | --- |
| Canvas, linen and white | Ivory frames the workspace and review surfaces. Linen supports neutral tracks, chips and hover fills. White separates cards, modal headers and active work. The desktop rail uses the close linen variant `#F4F0E8`. |
| Charcoal, warm stone and taupe | Charcoal carries headings and important content. Warm stone serves supporting copy and metadata. Taupe provides hairline borders and dividers. |
| Sage | White on deep sage marks the main action. Darker sage is its hover state. Soft sage and its border indicate selection, favorable information or completion when paired with a label. |
| Lavender, blush, peach and blue | Pastel tint, border and dark ink sets distinguish event and category treatments and selected information. For example, blue ink appears on Upcoming payments and lavender appears in comparison callouts. Status meaning comes from the text, icon and context. |
| Warning and error | Review or capacity warnings can use dark amber copy. Errors such as attachment cleanup use a light red surface with dark red copy and an alert label. Shared status treatments also distinguish paid, upcoming and overdue obligations. |

The code uses both named theme colors and nearby component-specific hex values. For new Stitch screens, start with the shared palette and use a local variant only when matching the reference component.

## Typography

- **Fraunces** gives the wordmark and editorial page headings their character. The Overview title is 24px on narrow screens and 30px from `sm`, at medium weight. Introductory onboarding titles can reach 36px. Compact dialog headings often use the sans face at 16–18px.
- **Plus Jakarta Sans** is the default for navigation, paragraphs, field labels, tables, statuses and buttons. Common UI copy is 14px. Secondary labels and metadata often use 12px, with occasional 11px tags.
- **IBM Plex Mono** with tabular digits anchors large currency totals and dense numeric fields. Use it for amounts, not whole paragraphs about pricing. Keep units and currency close to the number. Separate confirmed totals from known subtotals and unresolved amounts.
- The font loader currently requests Fraunces 400/500/600, Plus Jakarta Sans 400/500/600/700 and IBM Plex Mono 400/500/600. The CSS falls back to Georgia for the serif, system sans for text, and system monospace for amounts.

## Layout

### Workspace and navigation

- The primary destinations are **Overview, Events, Budget, Vendors and Payments**, in that order. The desktop shell at `lg` uses a fixed 256px left rail. Below `lg`, a sticky top bar holds workspace and account context, and a fixed five-column bottom bar holds the same destinations. Preserve that destination order on both layouts.
- A centered content area is capped at **1220px** with 16px, 24px and 32px horizontal padding across the base, `sm` and `lg` layouts. Vertical padding starts at 24px and increases to 32px at `sm`. Mobile content has extra bottom padding so the fixed nav does not cover it.
- The default Tailwind breakpoints in use are `sm` 640px, `md` 768px, `lg` 1024px and `xl` 1280px at a 16px root size. Screens use a roughly 4px spacing rhythm, with occasional 10px and 14px utility increments. Dense controls use shorter gaps than cards and page sections.
- Overview uses three summary values in a responsive grid and event cards that grow from one to two to three columns. Mobile comparison keeps aligned criteria and two visible option columns with selectors and a swap button. Desktop uses a wider semantic table in a focusable horizontal scroll region.
- Quote review uses a wide, centered modal capped at 92vh with header, scrollable body and action footer. Vendor details use a full-height, right-aligned drawer capped at 672px that can fill narrower viewports.

## Elevation & Depth

Default panels rely on white or linen fill and a thin taupe border. Layered UI carries the stronger shadows. Quote review uses a lightly blurred dark overlay and an extra-large panel shadow. The vendor drawer uses a lighter overlay and a stronger edge shadow. Toasts sit above workspace navigation. Keep ordinary financial cards visually quiet so a modal, blocking notice or action remains recognizable.

## Shapes

Use 8px for compact controls, 12px for standard buttons and fields, and 16px for larger cards and review panels. Pills fit short tags and progress tracks. Preserve enough padding for an icon and text to read as one control. The shell uses Lucide outline icons. Use the Vowly text wordmark and existing functional iconography. Source thumbnails and document previews belong to the evidence flow. Decorative wedding imagery is outside the working UI convention.

## Motion & Micro-interaction

Existing buttons use subtle color transitions. Financial updates may briefly flash a soft green fill through `.amount-changed-flash`, a 900ms ease-out fade. Save messages and toast announcements expose feedback in text. Keep changes discoverable after the animation ends. Motion serves feedback and wayfinding.

## Voice & Content Strategy

- Use direct labels such as **Import quote**, **Continue with manual entry**, **Save as Draft**, **Approve Quote**, **Confirm Booking & Activate Schedule**, and **Mark paid**. Name the action and its consequence.
- Keep the original quote accessible alongside the proposed change. Use verbatim excerpts and page references where available. Ask a focused question when a required fact is missing. Use explicit labels such as **Not stated**, **Incomplete estimate** and **Known total so far**.
- AI suggests structured facts. The pricing engine calculates amounts. Review, approval, booking and payment recording each need a visible user action. An incomplete draft never contributes to projected spend. An approved preferred quote feeds the forecast for its scope. A booking records a commitment. Payments remain unpaid until explicitly recorded.
- Make unavailable extraction, failed upload, pending save and conflicting edits understandable. Preserve the input or offer the applicable recovery action. Use fictional vendors, events, numbers and excerpts in any Stitch work.

## Components

| Existing pattern | Purpose and behavior |
| --- | --- |
| App shell and quick add | Persistent destinations with a visible Add action, workspace settings and an account control for authenticated use. |
| Overview and event cards | Surface projected spend, budget target, remaining headroom, event context and the next task or payment. Events hold their own date and guest count, which can feed quote calculations. |
| Directory and vendor drawer | Search or filter vendors, distinguish active and archived records, and open quote history, detail and source actions. Preserve history when an item is archived. |
| Quote import and review | Choose pasted text, screenshot or PDF when enabled. Show separate consent for AI and a manual path. Review evidence, pricing lines, inclusions, terms, due dates and open questions. Provide a distinct draft action and block approval until required ambiguities are resolved. |
| Revision and attachment controls | Compare changes with the previous approved quote. Keep earlier quotes and attachment references available through authorized controls. Treat file removal as a distinct action from financial changes. |
| Vendor or package comparison | Filter by event and category. Align equivalent criteria, terms, capacity and totals, identify missing charges, and use scenario inputs without changing saved event headcount. |
| Budget, booking and payments | Use aligned figures, currency labels, and distinct estimates, known partial amounts, bookings and payments. Require separate confirmation of bookings and paid amounts. |
| Forms, statuses and recovery | Pair labeled inputs and selectors with inline explanations, disabled states and actionable error copy. Use visible status text in combination with color. Authenticated persistence surfaces saving, saved, conflict and retry states. |

### Primary user journeys

1. **Start and return.** In the hosted pilot, an approved Google account creates or reopens an owner workspace. New workspace creation asks for a name and currency, initially CAD. Events, guest counts and budget can be added in the workspace. The richer local onboarding supports demo and planning starts. Keep demo examples visibly distinguished from workspace data.
2. **Add or revise a quote.** Open Import quote or the relevant vendor history. Capture a message or supported attachment, review changes against source evidence, then save a draft or explicitly approve. If extraction is unavailable, continue manually. The app can preserve a private original where upload support is enabled.
3. **Compare and decide.** Select two competing offers under the same event and category. Compare coverage, terms and costs at the same headcount. Explore hypothetical changes without editing the event. Choose a preferred estimate explicitly and return to Budget to see its impact.
4. **Follow up and close the loop.** Use Overview, Events or the vendor record to identify the next unresolved question or obligation. Review the next vendor revision and see what changed. The PRD describes scoped helper links and broader collaboration as product direction. Hosted founder-only design should use the existing owner workspace and skip collaborator assumptions.
5. **Track commitment and cash.** When applicable, confirm a booking in its separate flow and review the schedule. Record paid amounts from Payments. Continue to label incomplete forecasts and protect booked or paid values from draft edits.

### Accessibility already present

- The base stylesheet gives buttons, links, fields and disclosure summaries a 2px sage focus outline with a 2px offset.
- The workspace uses labeled navigation, headings and semantic forms. The comparison table has scoped headers and labeled scenario controls with invalid-state attributes. Icons have a text label or are hidden from assistive technology where redundant.
- Quote review, booking and the vendor drawer have named dialog semantics. Modal close controls are labeled. The image lightbox supports Escape. Toasts and save states use live announcements or status roles where implemented.
- This is a source inventory. It does not establish site-wide conformance or verify keyboard focus trapping, restoration, contrast in every state or narrow-screen touch behavior.

## Do's and Don'ts

- Preserve the warm shell, visible manual fallback, source context, currency and explicit financial state labels. Build new screens using the existing navigation, cards, comparison rows, forms and modal patterns.
- Show uncertainty before a user can commit. Keep alternatives distinct and approval separate from booking and payment.
- Avoid generic AI chat, decorative badges, invented prices, color-only statuses, or copy that implies a draft or partial quote is a settled amount.
- When prompting Stitch, provide the destination, task, viewport and current state, such as a mobile quote review with an unresolved mandatory fee. Use the existing conventions in this file as the baseline. Request any proposal below by name if it should be explored.

### Proposed improvements for exploration

| Proposal | What to validate |
| --- | --- |
| Make import availability and manual recovery clearer | Show loading, unavailable and failed states distinctly, with a readable reason and the manual path visible. Include an original-file affordance when private storage is available. |
| Strengthen keyboard and screen reader support | Test focus entry, trapping, restoration and Escape across overlays. Verify active destination announcements, status updates and errors with a screen reader. |
| Audit contrast, touch targets and reduced motion | Check actual text and interaction pairs to WCAG 2.2 AA targets, verify mobile tap spacing, and honor reduced-motion preferences for amount feedback. These are validation targets. |
| Improve dense mobile review | Test long amounts, wrapped criteria, virtual keyboards and safe-area insets. Keep source evidence, blockers and action consequences visible while preserving aligned comparison criteria. |
| Simplify first-run wayfinding | Explore a small first-run shortcut to set event date, guest count and budget from the existing workspace. Test time to first trustworthy quote comparison before investing in a wider onboarding flow. |

### Sources

- [Theme and component tokens](frontend/src/index.css) and [font loading](frontend/index.html)
- [Workspace shell](frontend/src/components/AppShell.tsx), [Overview](frontend/src/components/OverviewView.tsx), [local onboarding](frontend/src/components/OnboardingFlow.tsx) and [hosted workspace](frontend/src/PilotWorkspace.tsx)
- [Quote review](frontend/src/components/QuoteImportModal.tsx), [revision review](frontend/src/components/QuoteRevisionReview.tsx), [comparison](frontend/src/components/VendorComparisonView.tsx), [budget](frontend/src/components/BudgetView.tsx), [booking](frontend/src/components/BookingModal.tsx) and [payments](frontend/src/components/PaymentsView.tsx)
- [Product specification and conceptual mockups](docs/PRODUCT_SPEC.md), [financial and privacy rules](AGENTS.md) and [private pilot security](docs/PRIVATE_PILOT_SECURITY.md)
- [Google Labs DESIGN.md format](https://github.com/google-labs-code/design.md)
