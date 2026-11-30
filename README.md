# Vowly

An AI-powered wedding planning workspace for couples to compare vendor offers, manage budgets, make joint decisions and coordinate responsibilities.

**Current stage:** `v0.6` (private pilot readiness in progress) — `v0.5` real multimodal Gemini quote import shipped; shared deterministic financial engine, extraction accuracy follow-up, category-aware vendor/package comparison, and pre-approval quote revision review shipped to `main`.

Vowly starts with vendor decision-making. Capture a quote (text, screenshot, or PDF), compare vendors or package tiers across categories, review quote revisions against source evidence, and track commitments and follow-ups across wedding events.

## Repository layout

- `src/`, `eval-data/`, `ui/` — backend Gemini/Ollama quote extraction pipeline (`extractor.ts`), schema/evidence validator (`validator.ts`), review session safeguards (`review.ts`), telemetry (`telemetry.ts`), local HTTP server (`server.ts`), and evaluation datasets (`eval-data/`, including frozen `regression/`, `held-out/`, `held-out-v2/`, and `held-out-v3-multimodal/` splits).
- `shared/finance/` — shared deterministic financial calculation engine (`calculator.ts`) used by both Node and the React frontend (`30/30` frozen multimodal parity).
- `frontend/` — React + TypeScript + Vite + Tailwind CSS v4 planning workspace (`frontend/README.md`).
- `docs/` — Product specification, AI PM playbook, roadmap & decision log, and AI evaluation reports.

## Architecture (`v0.5` / `v0.6`)

- **Views & modals (`frontend/src/components/`)**: `AppShell`, `OverviewView`, `EventsView`, `BudgetView`, `VendorsView`, `VendorComparisonView`, `PaymentsView`, `VendorDetailDrawer`, `QuoteImportModal`, `QuoteRevisionReview`, `BookingModal`, `OnboardingFlow`, and `QuickModals`.
- **Workspace state (`frontend/src/store/`)**: Client-side React Context store (`workspaceStore.tsx`) and deterministic state transitions (`workspaceTransitions.ts`) seeded with an illustrative multi-event GTA wedding workspace (`demoWorkspace.ts`) and persisted in browser `localStorage`.
- **Financial & revision engines (`shared/finance/`, `frontend/src/engine/`)**: `shared/finance/calculator.ts` prices scoped packages, overtime, guest rules, add-ons, gratuity, and tax; `quoteRevision.ts` and `revisionPreview.ts` handle pre-approval revision comparison and replay protection; `financialCalculator.ts` enforces approval and booking gates.
- **Extraction adapter (`frontend/src/services/quoteExtractor.ts`)**: Connects `QuoteImportModal` to the server-side `/api/extract` endpoint (`BackendQuoteExtractor`) for real Gemini multimodal extraction (with explicit offline demo presets via `SimulatedQuoteExtractor`; never silently falls back to mock on live failure).

## Local setup

**Prerequisites:** Node.js `>= 22.18.0`

### Run with real server-side Gemini extraction

1. Configure `GEMINI_API_KEY` server-side (export it in your shell or place it in a gitignored `.env` file).
2. Start the backend API server (loading `.env` via Node's `--env-file=.env` flag, or using your exported shell variable) and the Vite frontend dev server:

```bash
# Terminal 1 (root): backend extraction server on http://localhost:3001
PORT=3001 EXTRACTOR_PROVIDER=gemini node --env-file=.env src/server.ts
# (Or export GEMINI_API_KEY in your shell and run: PORT=3001 EXTRACTOR_PROVIDER=gemini npm run ui)

# Terminal 2 (frontend/): React workspace on http://localhost:3000 (proxies /api to :3001)
cd frontend
npm install
npm run dev
```

For offline prototype exploration without an API key, run `cd frontend && npm run dev` and select one of the built-in offline demo presets inside `QuoteImportModal`.

To type-check and build the frontend:

```bash
cd frontend
npm run lint
npm run build
```

### Run offline tests, parity & evals

From the repository root (and `frontend/`):

```bash
npm test
npm run eval -- --provider mock
npm run test:financial-parity
cd frontend && npm test
```

## Current limitations (`v0.6` in progress)

- **Pilot access & live AI activation still gated:** Restricted Supabase Google sign-in (`#29`), invite-only owner workspace persistence (`#30`), and authenticated text extraction with durable spending limits (`#31`) are shipped on `main`, while partner invitations, private file uploads, and live pilot AI inference remain disabled pending PM activation and launch gates (`#20`, `#4`, `#5`). Local demo mode remains browser `localStorage`-only.
- **Scoped partial revision automation:** Unambiguous, uncoupled partial revisions auto-reconcile, while coupled or ambiguous financial amendments (e.g., quote-wide tax, gratuity, or deposit changes against retained package overrides or service-charge lines) require explicit reviewer confirmation (`Accept proposed value` / `Retain previous value`) before approval.
- **Pilot telemetry not yet end-to-end:** Extraction-level metrics are instrumented in `src/telemetry.ts` and `src/eval.ts`, while live pilot UX metrics (time to correct vendor decision, revision return rate, cost per accepted quote) remain proposed metrics pending live couple onboarding.
- **Synthetic demo & evaluation data:** All preloaded workspaces (`Meera & Kabir — GTA 2027`) and evaluation fixtures are synthetic examples modeled on wedding pricing patterns; no personal couple data is committed.
- **Known extraction edge case:** Unpriced conditional menu/dish surcharges (e.g., `"rate on request"`) can exhibit occasional omission on `gemini-3.5-flash-lite` and should be checked during quote review ([EVAL_REPORT.md](docs/EVAL_REPORT.md)).

## Project documentation

- [Product requirements and design concepts](docs/PRODUCT_SPEC.md)
- [AI PM playbook (MVQ tiers, risk triage & launch gates)](docs/AI_PM_PLAYBOOK.md)
- [Roadmap, acceptance criteria & decision log](docs/ROADMAP.md)
- [AI quote extraction eval report](docs/EVAL_REPORT.md)
- [Agent project instructions (`AGENTS.md`)](AGENTS.md)
- [Frontend prototype README](frontend/README.md)
- [Changelog](CHANGELOG.md) · [Pilot backlog](https://github.com/nimish-hegde/vowly/issues)

The design concepts, demo workspace, and test quotes use fake data modeled on real wedding pricing patterns. The pilot will test the vendor workflow with self-planning couples before expanding the product.
