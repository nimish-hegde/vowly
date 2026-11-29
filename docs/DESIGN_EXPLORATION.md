# Vowly UI/UX Design Exploration Log

**Branch:** `modern_vowly_redesign`  
**Related docs:** [Product Spec](PRODUCT_SPEC.md) · [Roadmap & Decision Log](ROADMAP.md) · [Agent Rules](../AGENTS.md) · [UI Design Skill](../.agents/skills/vowly-ui-design/SKILL.md)

This document tracks Vowly's visual and structural redesign explorations so every design hypothesis, user critique, and structural shift is recorded and synced with GitHub before production frontend edits.

---

## Design Goals & Reference Benchmarks

- **Core Objective:** Transform Vowly into a modern, calm, uncluttered, slightly dark-first planning & financial workspace with desaturated pastel accents—conserving 100% of existing product features, deterministic math parity, and approval/booking safeguards.
- **Primary Visual & Structural References:**
  - **Aura Wellness Dashboard (`dribbble.com/shots/27922871`):** Deep obsidian/slate bento surfaces, centered segmented pill navigation, radial/arc gauges, ambient pastel glow highlights, and calm hierarchy.
  - **Revolut:** Oversized tabular lead balances, crisp pill tags, and clean visual breathing room.
  - **Lattice:** Soft pastel color-coding (`sage`, `lavender`, `blush`, `peach`, `blue`) paired with clear ink contrast.
  - **Copilot Money, Mercury, Ramp & Linear:** Asymmetric bento grids, stacked allocation bars, work-queue stacks, frosted command popovers, and glanceable inline micro-visualizations.

---

## Iteration 1 — Dark-Pastel Token Reskin & Top Pill Navigation (Nov 28, 2026)

- **Hypothesis:** Replacing the fixed 256px warm-beige sidebar with a centered top pill navigation bar and migrating light-mode hex values (`#FAF8F4`, `#F4F0E8`, `bg-white`) to midnight-slate + luminous pastel tokens will make Vowly feel modern and calmer.
- **Artifact Explored:** 10-screen interactive HTML canvas (`vowly_redesign_mockup.html`) covering Landing, Overview, `+ Add` Menu, Import Quote, Events, Budget, Vendors (+ Compare), Payments, Partner Collab, and Settings, with a Dark/Light theme toggle.
- **What Worked:**
  - Dark-first slate canvas (`#0D1015` / `#151922`) with desaturated pastel washes (`sage`, `lavender`, `blush`, `peach`, `blue`) and `1px` translucent hairlines (`rgba(255,255,255,0.08)`).
  - Top centered segmented pill navigation freeing horizontal width for tables and comparisons.
- **User Critique & Root Cause:**
  - *Critique:* "The overall theme looks good, but it still feels copy-pasted from our original design turned into a dark theme."
  - *Root cause:* Iteration 1 only swapped color tokens and moved the sidebar to a top bar; each screen retained its legacy wireframe structure (uniform 3-column KPI card, 6 identical rectangular event boxes, flat accordion table, plain dropdowns, static split modal).
- **Decision:** **Iterate** — keep the dark-pastel aesthetic & top pill nav, and fundamentally rethink each screen's spatial architecture.

---

## Iteration 2 — True Spatial Rethink & Visual Storytelling (Nov 29, 2026)

- **Hypothesis:** Replacing legacy uniform grids and boxy tables with asymmetric bento layouts, glanceable inline data visualizations, master-detail timelines, and interactive spatial surfaces will deliver a genuinely modern product feel while preserving every existing Vowly capability.
- **Artifact Explored:** 10-screen interactive HTML canvas (`vowly_redesign_mockup_v2.html`), preserving Iteration 1 side-by-side for comparison.
- **Screen-by-Screen Structural Shifts:**
  1. **Landing (`OnboardingFlow`):** Asymmetric **Editorial Split Hero** (left: calm copy + tactile sage/lavender path tiles + quiet demo trigger; right: floating translucent preview card over an ambient pastel mesh showing Vowly's quote-to-budget clarity).
  2. **Overview:** **Asymmetric Bento Cockpit** — 8-column `Budget Runway` hero with giant tabular total + inline SVG radial arc gauge + semantic pills (`Booked`, `Quoted`, `Allowances`, `Headroom`, `2 unpriced`), paired beside a 4-column `Action Queue` stack (`Next action` + `Next payment`), above a chronological multi-event timeline strip with proportional pastel spend bars.
  3. **`+ Add` Menu:** **Floating Frosted Command Popover** featuring a prominent `Import vendor quote` hero card (`TEXT · PDF · PNG`) above a 3-up tile grid (`Manual expense`, `Add vendor`, `Create event`).
  4. **Import Quote Modal:** **Spatial Verification Studio** with a 3-step indicator (`Source → Facts → Budget Impact`), interactive click/hover-linked evidence highlighting between extracted line items and verbatim quote `<mark>` spans, deterministic totals, amber blocker callouts, and a live `Before → After` draft-isolated budget impact strip.
  5. **Events:** **Master-Detail Timeline Split** — vertical chronological event spine on the left paired with a focused detail stage featuring a live **Guest Count Slider + `-5 / +5` stepper** with real-time CAD delta badge and clean borderless vendor rows.
  6. **Budget:** **Visual Budget Explorer** — interactive stacked multi-segment allocation bar (clicking segments filters the ledger) above a borderless ledger with inline spend-vs-allowance micro-bars and expandable breakdown/add-on panels.
  7. **Vendors & Compare:** Airy editorial directory cards with subtle pastel category edge strips; `Compare` mode upgrades to **Elevated Side-by-Side Tradeoff Cards** above a **diff-highlighted decision matrix** (keeping identical rows visually quiet).
  8. **Payments:** **Cash-Flow Runway & Vertical Milestone Timeline** — `Paid vs. Remaining` visual capsule beside the `Next due` spotlight card, followed by month-grouped vertical timeline milestones (`May 2027`, `August 2027`) with unpaid-by-default `Upcoming` pills, payer selectors, and collapsible paid history.
  9. **Partner Collab:** **Spatial Frosted Sheet** with overlapping pastel avatar pair, streamlined single-row invite form, and vertical activity timeline.
  10. **Settings:** **Segmented Settings Sheet** grouping `Workspace Identity`, `Budget Target`, synced `Appearance (Dark / Light)` preview toggle, and `Demo Data Zone` (`Reset Demo Data`).
- **Status:** **Pending PM/user review** of Iteration 2 mockup & Iteration 2 `/learn` proposal before modifying `frontend/` source code.
