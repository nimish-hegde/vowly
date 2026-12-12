# Vowly changelog

## Unreleased

- **Next planned slice (`v0.6`):** Returning to an unresolved draft from Overview, plus live Gemini extraction quality and hosted save/reload/resume verification for Ask Vowly ([PR #64](https://github.com/nimish-hegde/vowly/pull/64)).
- Follow the [pilot backlog](https://github.com/nimish-hegde/vowly/issues) for remaining `v0.6` pilot gates (real-document processing, file recovery, retention/deletion, partner invitations, and helper delegation `#4`, `#5`, `#18`–`#20`).

## December 1–12, 2026 — Pilot hardening, manual bartender review & Ask Vowly quote import (`#33`–`#64`)

- **Guide vendor quote import & review with Ask Vowly ([PR #64](https://github.com/nimish-hegde/vowly/pull/64), `0e10210`):** Added an optional Ask Vowly dialog in quote import (`QuoteAssistant.tsx`, `quoteRequest.ts`) that uses natural-language event instructions locally (zero extra model calls, separate from vendor evidence) to preselect a uniquely matched event and hands off to editable Quote Review with fee guidance and a correction shortcut. Fixed event-ambiguity preselection at `0da0bcc` (passed Codex re-review with zero findings; earlier head `1be21f5` ran `214` frontend tests, `34` parity cases, `134` passed / `1` skipped backend tests, `70/70` mock evals, and desktop/mobile synthetic Chrome fixtures; live Gemini & hosted save/reload/resume remain pending).
- **Onboarding, approval clarity & sidebar sign-out visibility ([PR #62](https://github.com/nimish-hegde/vowly/pull/62), `62d7554`):** Kept **Account -> Sign out** reachable inside the viewport and clarified workspace creation and quote approval requirements.
- **Manual bartender fee confirmation in Quote Review ([PR #54](https://github.com/nimish-hegde/vowly/pull/54), `c70995e`):** Moved bartender pricing from guest-count extrapolation to explicit manual confirmation or Included / Waived resolution in Quote Review, keeping fee editors accessible after confirmation.
- **Financial, booking, recovery & currency safeguards (`#36`, `#37`, `#40`, `#42`–`#52`):** Preserved multi-milestone payment schedules and milestone date normalization (`#50`, `#51`), local-date overdue classification (`#48`), actual workspace/quote currency labels and foreign-currency isolation (`#44`, `#49`), estimate completeness rollups and competing-quote guards (`#37`, `#45`), tiered per-person caps (`#36`), missing per-guest booking blocks (`#43`), package-only quote approvals (`#47`), note-conflict recovery (`#46`), and failed extraction retry recovery (`#52`).
- **Private attachments, ClamAV sidecar & Vertex multi-region (`#33`, `#34`, `#35`, `#38`, `#39`):** Shipped workspace-scoped private attachment storage/validation/deletion behind fail-closed defaults (`#33`), loopback ClamAV scanning (`#38`, `#39`), authenticated multimodal quote extraction (`#34`), and Vertex AI `us`/`eu` multi-region support (`#35`) alongside Stitch design-system documentation (`#41`). Real-document processing, file recovery, and retention/deletion checks remain gated per [PRIVATE_PILOT_SECURITY.md](docs/PRIVATE_PILOT_SECURITY.md).

## November 27–30, 2026 — Pilot readiness foundations (`v0.6` milestones `#15`, `#16`, `#21`, `#17`, `#1`, `#7`, `#18`, `#20`)

- **Authenticated text quote extraction with durable spending limits (`#31` / `#20`):** Added consent-gated pasted-text extraction for approved workspace members backed by serialized Postgres reservations against a US$5 monthly gross cap and pilot attempt limits; live inference seeds disabled pending PM activation gate.
- **Invite-only owner workspace persistence (`#30` / `#20`):** Added Supabase-backed workspace persistence with row-level security, concurrency conflict detection, and idempotent write retries for approved testers.
- **Restricted pilot sign-in & private staging (`#29` / `#20`):** Added Supabase Google OAuth with server-checked tester allowlist and private Montréal Cloud Run staging.
- **Reversible vendor archiving (`#28` / `#18`):** Added vendor archive/restore and archived filter while blocking archival of vendors with bookings, contracts, or payments.
- **Onboarding currency & failed-import recovery (`#27` / `#7`):** Added CAD/USD scratch onboarding selector and manual incomplete-quote recovery preserving the original source after extraction failure.
- **Pre-approval quote revision review (`#26` / `#1`):** Added side-by-side previous vs. proposed revision comparison with source evidence, pre-tax/all-in/projected budget impact preview, omitted-charge and sibling-tier preservation, duplicate/replay and stale-draft protection, immutable booked contracts and paid payments, and scoped confirmation gates for coupled financial amendments (`156` frontend tests passing).
- **Category-aware vendor & package comparison (`#25` / `#17`):** Extended `VendorComparisonView` across categories (venue, catering, photography, DJ, decor) using structured inclusions, delivery terms, itemized extras, and side-by-side package tiers without mutating saved workspace state.
- **Extraction accuracy improvements (`#24` / `#21`):** Improved `gemini-3.5-flash-lite` strict all-in accuracy on the frozen 30-case multimodal holdout from `22/30` (`7` critical financial errors) to **`29/30 (96.7%)`** with **`0` critical financial errors** and **`0` currency guesses** (`67/70` across the 70-case legacy + dev suite, `0` critical errors).
- **Shared deterministic financial engine (`#23` / `#16`):** Consolidated quote arithmetic into `shared/finance/calculator.ts` with **`30/30` frozen multimodal calculation parity** (`33/33` parity tests passing).
- **30-case multimodal holdout & Gemini model benchmark (`#22` / `#15`):** Shipped frozen synthetic multimodal benchmark (`eval-data/held-out-v3-multimodal/`) and retained `gemini-3.5-flash-lite` (`gemini-flash-lite-latest`) as the default extraction model.

## November 26, 2026 — Real multimodal AI quote import & progressive-disclosure review (`v0.5`, `#13`)

- Connected the React workspace to server-side Gemini multimodal quote extraction (text, images, and PDFs) via `/api/extract`, preserving explicit offline demo presets without silent mock fallbacks.
- Added mutually exclusive package tiers (`packages[]`, `selectedPackageId`) with package-scoped terms/tax/gratuity, conditional overtime & extra-guest thresholds, explicit `'unspecified'` tax handling, legacy quote re-review gates, and manual editing with dated revision history (`66/66` live Gemini cases, `0` critical financial errors; `3/3` live multimodal checks).

## November 24, 2026 — Interactive React frontend prototype (`v0.4`, mock mode)

- Imported the revised React + TypeScript + Vite + Tailwind CSS v4 frontend prototype into [`frontend/`](frontend/README.md) while preserving the existing `v0.3` backend extraction pipeline (`src/`), 60-case eval datasets (`eval-data/`), and local Quote Review UI (`ui/`).
- Kept the frontend strictly in offline mock mode via `SimulatedQuoteExtractor` (`frontend/src/services/quoteExtractor.ts`) with synthetic demo data (`Meera & Kabir — GTA 2027`), requiring no API keys or live backend calls.
- Included interactive flows for onboarding, multi-event overview, event & guest-count planning, budget tracking, vendor directory & side-by-side venue comparison, quote import/review with source citations, price-conflict and unconfirmed-fee safeguards, booking confirmation, and payment milestones.
- Trimmed unused AI Studio export artifacts (`.aistudio/`, `public/assets/aistudio/`, `metadata.json`, `.env.example`) and unused server/SDK template dependencies from `frontend/package.json`.
- Documented frontend architecture, local setup, current mock-mode limitations, and planned `v0.5` backend integration in [README.md](README.md) and [frontend/README.md](frontend/README.md).
- Verification: `frontend` `npm run lint` (`tsc --noEmit`) and `npm run build` (`vite build`) pass; root backend offline tests (`39/39` unit tests) and offline mock evals (`60/60`) pass.

## November 23, 2026 — Regression fix, 45-case eval dataset, Quote Review UI & telemetry (`v0.3`, `#2`)

- Recorded the live Gemini Flash Lite regression rerun (**5/6 passed**, 0 critical financial errors, 0 unsupported currency guesses, 0 release blockers) in [the eval report](docs/EVAL_REPORT.md).
- Updated `src/extractor.ts` to generate actionable open questions for unspecified currency (`UNKNOWN`) and unresolved relative payment deadlines without adding noisy questions for complete quotes, and added `catering` and `entertainment` categories.
- Added live per-case progress and retry notices to `src/eval.ts`.
- Expanded the dataset with 25 new realistic cases (10 `dev`, 15 `held-out`, keeping the 6 `regression` cases untouched — 45 cases total).
- Added a local Quote Review UI (`npm run ui` via `src/server.ts`, `src/review.ts`, `ui/index.html`) so users can review line items beside source excerpts, edit values, resolve open questions, and explicitly approve quotes before updating their wedding budget.
- Added telemetry instrumentation (`src/telemetry.ts`) tracking extraction success rate, latency, tokens, estimated cost, user corrections by field, unresolved questions, and quote approval rate.
- Fixed three issues from code review of the review UI:
  - The budget no longer adds different currencies together. Approved totals are kept per currency (for example `CAD 8,000 + USD 1,000`), and a quote marked `UNKNOWN` currency can't be approved until the couple sets the currency.
  - If an extracted excerpt can't be found in the original message, the review screen now shows that excerpt in red and blocks approval until the couple confirms they checked it.
  - Failed extraction requests (API errors, bad JSON) now count in the UI's success rate, latency and retry numbers. Before, only successful calls were counted, so the success rate looked better than it was.
  - Quotes with unresolved mandatory TBD costs can no longer be approved into the committed budget until each TBD item is priced, marked included, or marked as an optional add-on.
- Recorded the first 45-case live baseline on `gemini-3.5-flash-lite` (`36/45` end-to-end, `44/45` API availability, `44/44` schema validity, `1` critical financial error, `0` currency guesses, `14` retries) in [the eval report](docs/EVAL_REPORT.md) and addressed all four failure patterns:
  - **P0 conflicting prices:** added `conflictingOptions` on `LineItem`, discrepancy calculation in `src/calculator.ts`, prompt/schema rules preventing double-counting, and conflict resolution in `src/review.ts`, `src/server.ts`, and `ui/index.html` (blocking budget approval until the couple picks which price applies).
  - **P1 venue vs. catering:** defined `venue` (provides the event space, even with bundled food) vs. `catering` (independent food service, even at a venue) and added `unknown` category with paired dev examples.
  - **P1 unpriced mandatory/conditional charges:** added `chargeType` (`mandatory` | `conditional` | `optional`) and general cross-category rules so unpriced mandatory and conditional charges stay non-optional, raise `missing_price` questions, and block approval.
  - **P2 provider reliability metrics:** separated API availability, schema validity, extraction accuracy (completed), end-to-end success, latency including retries, and latency excluding retries in `src/eval.ts`, and added `--show-raw`.
- Preserved the 6-case `regression` and 25-case `held-out` baselines untouched, expanded `dev` to 17 cases, and added a fresh 12-case `held-out-v2` split (`60` mock cases total).
- Recorded live verification of commit `65f1392` on `gemini-3.5-flash-lite` (**55/60 (91.7%)**, **6/6** regression, **25/25** original held-out, **60/60** API availability & schema validity, **0** critical financial errors, **~1.90s** avg latency, **`$0.01683`** est. paid cost) and fixed the remaining three gaps:
  - Added deterministic conflict normalization (`normalizeConflictingOptions`) so single-alternative `conflictingOptions` + primary `amount` are detected, deduplicated, and block approval identically to full-list `conflictingOptions`; undetected price conflicts now count as release blockers.
  - Tightened `venue` vs. `unknown` classification so dinner packages, per-person pricing, setup fees, or minimum guest counts alone require explicit physical-space evidence rather than defaulting to `venue`.
  - Added strict CLI parsing (`--provider gemini|ollama|mock`) to `src/eval.ts` so unsupported flags fail loudly and explicitly requested live runs never silently fall back to `mock`.
- Recorded live verification of commit `4501ef3` (**59/60 (98.3%)**, **6/6** regression, **25/25** original held-out, **12/12** `held-out-v2`, **100%** API availability & schema validity) and fixed the single remaining failure (`photo-hourly-missing-mini`):
  - Updated `src/calculator.ts` so conditional overtime / additional-hours `per_hour` charges alongside a flat base package only bill hours exceeding the included package duration (`max(0, requestedHours - includedHours)`), across photography, DJ, venue, and entertainment quotes.
- Recorded final live verification of commit `a391f49` on `gemini-3.5-flash-lite`: **59/60 (98.3%)** overall — **6/6** regression, **17/17** dev, **25/25** original held-out, **11/12** `held-out-v2`, **100%** API availability and schema validity, **0** critical financial errors, **0** unsupported currency guesses, **0** release blockers, **2,369 ms** average latency, and **`$0.01754`** estimated paid cost (`$0` on free tier).
- Documented the single remaining miss (`heldout2-catering-unpriced-dish-surcharge`, where *"Goat biryani upgrade has an extra charge per person — rate on request"* sits on the boundary between optional upgrade and conditional surcharge) as a known limitation in [the eval report](docs/EVAL_REPORT.md) while preserving the evaluation case as-is.
- Addressed two Codex review findings on `177a038`: reserved UI session IDs synchronously before awaiting extraction (`src/server.ts`) and required explicit overtime evidence instead of bare `chargeType === 'conditional'` before subtracting package hours (`src/calculator.ts`).
- Unit tests: `40/40` passing offline. Mock evals: `60/60`. All `v0.3` release criteria met.

## November 23, 2026 — Live Gemini eval baseline and extraction reliability (`v0.3`, `#2`)

- Ran the first live quote-extraction tests on Windows using the Gemini free tier (`gemini-flash-lite-latest`): **4/4** on dev after prompt cleanup, **2/6 (33.3%)** on the original held-out split with 3 release blockers.
- Documented the real failures and fixes in [the eval report](docs/EVAL_REPORT.md): a $495 bartender ratio undercount, a guessed `CAD` currency on bare `$`, dropped `openQuestions` arrays, a misclassified negotiated quote, and HTTP 503 crashes.
- Updated `src/extractor.ts` to use Gemini's native `responseSchema`, a cleaned-up prompt, bounded retries (`429`/`502`/`503`/`504` with `Retry-After` and 30s timeout), and `modelVersion` + token tracking.
- Added runtime schema and source-passage validation (`src/validator.ts`), equivalent vendor term normalization, and unit tests covering calculator, validator, extractor, and grader edge cases (`17/17` passing).
- Moved the original 6 held-out quotes to `eval-data/regression/cases.json` and added 10 fresh untouched quotes in `eval-data/held-out/cases.json` (20 cases total, sized for the Gemini free tier). Live re-evaluation is pending before closing `#2`.

## November 23, 2026 — PRD cleanup and pilot backlog check (v0.2.1)

- Merged the two duplicate pilot evaluation sections in [the product spec](docs/PRODUCT_SPEC.md) into one section.
- Narrowed the private alpha (`v0.5`) to the venue quote loop (capture, compare, revise, assign follow-up) and pushed booking/payment tracking and photographer UI to `v0.6+` so the spec matches the backlog.
- Spelled out vendor/task statuses, what helpers can see, and keeping real couples' quotes private.
- Linked issues `#1`–`#5` and `#7` to milestones `v0.3`–`v0.6` and recorded the TypeScript + Gemini choice.

## November 21, 2026 — Vowly prototype branding

- Updated the wordmark in all three [design concepts](docs/PRODUCT_SPEC.md).

## November 21, 2026 — Product definition (PRD v0.2)

- Published the [pilot requirements](docs/PRODUCT_SPEC.md), informed by one household’s vendor research and booking experience.
- Published three static design concepts for quote review, venue comparison and task assignment.
- Defined the pilot evaluation criteria. User testing and extraction benchmarks are planned.
