# Vowly

Vowly helps couples turn vendor replies into editable quote drafts, see what’s still missing, and compare costs before they book.

**Current stage:** `v0.6` (private pilot readiness in progress) — real multimodal Gemini quote extraction, the shared deterministic financial engine, private pilot workspace persistence, fail-closed attachment scanning, bartender manual confirmation ([PR #54](https://github.com/nimish-hegde/vowly/pull/54)), sign-out/approval polish ([PR #62](https://github.com/nimish-hegde/vowly/pull/62)), and the first **Ask Vowly** assistant workflow ([PR #64](https://github.com/nimish-hegde/vowly/pull/64)) are on `main` (`0e10210`). Live Gemini extraction quality and hosted save/reload/resume verification for Ask Vowly remain pending, alongside remaining pilot activation gates.

Vowly runs an assistant-first **request -> draft -> review -> decision** loop:

- **Ask Vowly overlay:** An optional dialog during quote import lets couples write plain-language event instructions to steer draft creation (for example, naming the wedding event) while keeping user instructions separate from vendor evidence. Local event matching runs without an extra model call.
- **Fact extraction + deterministic math:** Gemini extracts structured facts from pasted replies, screenshots, or PDFs; deterministic TypeScript calculates totals, fees, taxes, and payment schedules and surfaces what is still unknown.
- **Editable review & explicit decisions:** Editable Quote Review links unresolved fees to source excerpts and correction controls. Couples can edit every result manually, and quote approval, budget selection, booking, and marking payments paid remain explicit actions.

## Repository layout

- `src/`, `eval-data/`, `ui/` — backend Gemini/Ollama quote extraction pipeline (`extractor.ts`), schema/evidence validator (`validator.ts`), review session safeguards (`review.ts`), telemetry (`telemetry.ts`), local HTTP server (`server.ts`), private pilot persistence/attachment/ClamAV modules (`pilot-*.ts`), and evaluation datasets (`eval-data/`, including frozen `regression/`, `held-out/`, `held-out-v2/`, and `held-out-v3-multimodal/` splits).
- `shared/finance/` — shared deterministic financial calculation engine (`calculator.ts`) used by both Node and the React frontend (`30/30` frozen multimodal parity).
- `frontend/` — React + TypeScript + Vite + Tailwind CSS v4 planning workspace (`frontend/README.md`).
- `docs/` — Product specification, AI PM playbook, roadmap & decision log, pilot setup/security/Cloud Run runbooks, and AI evaluation reports.

## Architecture (`v0.5` / `v0.6`)

- **Views & modals (`frontend/src/components/`)**: `AppShell`, `OverviewView`, `EventsView`, `BudgetView`, `VendorsView`, `VendorComparisonView`, `PaymentsView`, `VendorDetailDrawer`, `QuoteImportModal`, `QuoteAssistant`, `QuoteRevisionReview`, `BookingModal`, `OnboardingFlow`, and `QuickModals`.
- **Workspace state (`frontend/src/store/`)**: Client-side React Context store (`workspaceStore.tsx`) and deterministic state transitions (`workspaceTransitions.ts`) seeded with an illustrative multi-event GTA wedding workspace (`demoWorkspace.ts`) and persisted in browser `localStorage` (with authenticated Supabase persistence in pilot mode).
- **Financial, request & revision engines (`shared/finance/`, `frontend/src/engine/`)**: `shared/finance/calculator.ts` prices scoped packages, overtime, guest rules, add-ons, gratuity, and tax; `quoteRequest.ts` handles local natural-language event matching for Ask Vowly without mutating vendor facts; `quoteRevision.ts` and `revisionPreview.ts` handle pre-approval revision comparison and replay protection; `financialCalculator.ts` enforces approval and booking gates.
- **Extraction adapter (`frontend/src/services/quoteExtractor.ts`)**: Connects `QuoteImportModal` to the server-side `/api/extract` endpoint (`BackendQuoteExtractor`, or `/api/pilot/extraction` in pilot mode) for real Gemini multimodal extraction (with explicit offline demo presets via `SimulatedQuoteExtractor`; never silently falls back to mock on live failure).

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

- **Pilot access & live AI activation still gated:** Restricted Supabase Google sign-in (`#29`), invite-only owner workspace persistence (`#30`), authenticated text & multimodal extraction with durable spending limits (`#31`, `#34`), fail-closed ClamAV private attachment storage/validation/deletion (`#33`, `#38`, `#39`), and **Ask Vowly** quote import (`#64`) are on `main`, while partner invitations (`#20`), file recovery/retention verification, and real-couple document processing remain gated pending PM approval (`#4`, `#5`, [PRIVATE_PILOT_SECURITY.md](docs/PRIVATE_PILOT_SECURITY.md)). Live Gemini extraction quality and hosted save/reload/resume for `#64` remain pending. Local demo mode remains browser `localStorage`-only.
- **Returning to unresolved drafts:** Resuming an unresolved quote directly from Overview via the assistant is the next planned slice after `#64`.
- **Scoped partial revision automation:** Unambiguous, uncoupled partial revisions auto-reconcile, while coupled or ambiguous financial amendments (e.g., quote-wide tax, gratuity, or deposit changes against retained package overrides or service-charge lines) require explicit reviewer confirmation (`Accept proposed value` / `Retain previous value`) before approval.
- **Pilot telemetry not yet end-to-end:** Extraction-level metrics are instrumented in `src/telemetry.ts` and `src/eval.ts`, while pilot hypothesis measures (time to a financially correct reviewable quote, manual corrections per quote, and returning with a second or revised quote without prompting) remain proposed measures pending live couple onboarding.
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
