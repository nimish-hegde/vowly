---
name: vowly-ui-design
description: >-
  Guides UI styling, layout hierarchy, and theme token usage in Vowly's React frontend.
  Use when designing or modifying frontend views, modals, drawers, or visual components
  to preserve Vowly's dark-first pastel aesthetic, uncluttered navigation, and semantic CSS tokens.
---

# Vowly UI & Visual Design System

Follow these design principles whenever building or updating Vowly's frontend (`frontend/src/`).

## 1. Visual Direction & References

Vowly blends three reference aesthetics while staying calm and trustworthy for couples:
- **Aura / Calm Bento Dashboards (Dribbble `#27922871`):** Deep obsidian/slate elevated cards, soft ambient pastel glow highlights, centered pill navigation, and breathing room around key metrics.
- **Revolut:** Confident oversized tabular numerals, crisp pill badges, and streamlined action hierarchy with minimal chrome.
- **Lattice & Copilot Money:** Approachable, muted pastel category/event color-coding (`sage`, `lavender`, `blush`, `peach`, `blue`) paired with clear ink contrast and zero spreadsheet fatigue.

## 2. Semantic Token Rules

Never hardcode light-mode hex values (`#FAF8F4`, `#FFFFFF`, `#22201D`) inside TSX components. Use semantic CSS variables defined in `frontend/src/index.css` and tone tokens in `frontend/src/utils/pastelStyles.ts`:

- **Canvas & Surfaces:** `--bg-canvas` (deep slate-obsidian), `--bg-surface` (primary card), `--bg-elevated` (nested panels, popovers, drawers), `--bg-interactive` (inputs, segmented controls).
- **Borders:** `--border-subtle` (`1px` translucent hairline), `--border-strong` (hover/focus rings).
- **Typography:** `--text-primary` (off-white), `--text-secondary` (muted cool slate), `--text-muted`. Use `.font-num` (`IBM Plex Mono` + `tabular-nums`) for all financial totals, deltas, and dates.
- **Pastels (`PASTEL_TONES`):** Low-opacity pastel surface washes (`10–16%` tint) + soft borders (`25–35%`) + luminous pastel ink (`#B8E6C8`, `#D4C6F7`, `#F3C4D3`, `#F6CEB4`, `#B9DBF5`) for readable dark-mode contrast.

## 3. Layout & Anti-Clutter Checklist

1. **Single focal anchor per view:** Lead with one primary KPI/summary band and one obvious primary action; avoid stacking multiple alert banners or multi-border boxes.
2. **Progressive disclosure:** Collapse raw quote excerpts, inclusion lists, revision histories, and secondary filters behind clean drawers or disclosure toggles.
3. **Unified pill & button language:** Use rounded pill/capsule controls for navigation and status badges, reserving solid primary fills for the single highest-priority action in a view.
4. **Preserve financial safety visibility:** Blockers (`unresolved_fee`, `unknown_currency`, `unspecified` tax, pending drafts) must remain unmistakable with warning icon + explicit label + high-contrast amber/rose tint.

## 4. Verification Before Finishing UI Changes

- Check desktop (`1440px`) and mobile (`360px`) in a real browser (`browser` subagent) for contrast, clipping, mobile nav clearance, and focus visibility.
- Run `cd frontend && npm test && npm run lint && npm run build`.
