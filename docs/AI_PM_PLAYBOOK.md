# Vowly AI Product Management Playbook

**Related docs:** [Agent instructions](../AGENTS.md) · [Roadmap & decision log](ROADMAP.md) · [AI eval report](EVAL_REPORT.md) · [Product spec](PRODUCT_SPEC.md)  
**Adapted from:** Selected practices from the [AI Product Academy Toolkit](https://github.com/marilynika/ai-product-academy-toolkit) (MVQ, risk-based failure triage, lightweight AI PRD checks, Go/No-Go gating), tailored to Vowly's deterministic financial architecture and private-pilot scope.

This playbook defines lightweight AI PM guardrails that complement—never duplicate—project invariants in [AGENTS.md](../AGENTS.md), milestone tracking and metrics in [ROADMAP.md](ROADMAP.md), and benchmark evidence in [EVAL_REPORT.md](EVAL_REPORT.md).

## 1. Minimum Viable Quality (MVQ) Tiers

| Tier | Definition | Vowly Criteria |
|---|---|---|
| **Tier 1 — Mandatory Safeguards (Non-Negotiable, Zero Tolerance)** | Hard financial, privacy, evaluation, and recovery invariants. Any violation blocks merge, activation, and launch. | • Deterministic calculation parity (`shared/finance/calculator.ts`), `0` critical financial errors, and **no silently omitted mandatory charges accepted as an AI quality trade-off** ([AGENTS.md](../AGENTS.md) §2–§3)<br>• `0` unsupported currency guesses; approval/booking gates and immutable booked contracts & paid installments ([AGENTS.md](../AGENTS.md) §3)<br>• Server-side credential isolation; `0` committed keys or personal couple data ([AGENTS.md](../AGENTS.md) §5, [PRIVATE_PILOT_SECURITY.md](PRIVATE_PILOT_SECURITY.md))<br>• **Holdout integrity:** never tune against or alter frozen evaluation datasets (`eval-data/regression/`, `held-out/`, `held-out-v2/`, `held-out-v3-multimodal/`, or any future frozen split)<br>• **Required manual recovery:** never silently substitute mock results on live failure; incomplete or failed imports remain saveable as drafts and manually editable |
| **Tier 2 — AI Quality Floors (Pilot Activation Gate)** | Minimum live model performance required before activating live AI for real couples. | • Strict live end-to-end accuracy ≥95% on frozen multimodal and legacy suites<br>• Verbatim / local-span source grounding on extracted prices and open questions<br>• Clear review visibility for any unresolved or ambiguous charges (never silently dropped) |
| **Tier 3 — Optimization Metrics (Tracked, Non-Blocking)** | Efficiency and UX metrics monitored for continuous improvement; do not block merges alone. | • Latency (excl. and incl. retries), retry rate, and token usage<br>• Estimated cost per successful extraction and proposed cost per accepted quote<br>• Actual user correction effort and time to correct vendor decision |

## 2. Risk-Based Failure Triage & Severity-Ranked Analysis

During meaningful evaluation cycles, classify observed failures by **technical root-cause layer** (`prompt/model`, `schema`, `validator`, `calculator`, `UI`) **and** by **risk profile**:

| Dimension | Question to Answer | High-Risk Example |
|---|---|---|
| **Severity** | How large is the financial or trust impact? | Silent undercount of mandatory staffing or tax |
| **Detectability** | Does the UI block/flag it, or does it pass silently? | Omitted conditional surcharge with no `unconfirmedFees` blocker |
| **Recoverability** | Can the couple fix it in one review step, or does it persist into a booking? | Corrupted booked contract total vs. editable draft line item |
| **Customer Consequence** | Does it change a vendor decision or payment obligation? | Wrong venue winner or wrong deposit schedule vs. minor `quoteKind` tag |

**Severity-ranked review rule:** Rank observed failures by risk (prioritizing high-severity, low-detectability financial errors) and review up to the **20 most consequential observed failures** per meaningful cycle. Review only what was actually observed—never manufacture failures or pad reports.

## 3. Lightweight AI Feature Pre-Build Check (AI-Touching Features Only)

Before implementing a feature that introduces or modifies AI extraction or automation, record concise answers to six checks in the feature plan or [ROADMAP.md](ROADMAP.md):

1. **AI justification:** Why is AI required instead of deterministic code or structured UI?
2. **AI / deterministic boundary:** Which exact facts does AI extract, and which calculations/gates stay deterministic?
3. **Failure recovery & manual fallback:** What happens on API failure, malformed output, or ambiguity—and how can the user complete the task manually?
4. **Evaluation criteria & holdout protection:** What measurable pass criteria apply, and how are all frozen datasets protected?
5. **Unit economics & latency:** What is the expected cost per extraction / accepted quote and latency envelope?
6. **Customer success metric:** Which user outcome in [ROADMAP.md](ROADMAP.md) (e.g., time to correct vendor decision, actual user correction effort) should improve?

## 4. Three-Stage Go / No-Go Gate

Separate engineering merge readiness from live-AI activation and customer launch:

- **Gate 1 — Engineering Merge Approval (per PR):** Offline tests/parity/build pass, live evals pass if extraction changed, independent review complete, privacy scan clean, explicit PM merge approval ([vowly-release-validation](../.agents/skills/vowly-release-validation/SKILL.md)).
- **Gate 2 — Live AI Activation Approval (before enabling live AI for users):** All MVQ Tier 1 mandatory safeguards and Tier 2 quality floors verified on the resolved model version; [PRIVATE_PILOT_SECURITY.md](PRIVATE_PILOT_SECURITY.md) provider, privacy, billing, and server-side key-isolation gates satisfied; upload disclosure visible; manual fallback and rollback path verified; **explicit PM approval required before activating live AI**.
- **Gate 3 — Customer / Pilot Launch Approval (before onboarding real couples):** End-to-end browser UAT passed on target workflows; privacy and data-retention boundaries verified; pilot observation plan ready for the 4 metric pillars in [ROADMAP.md](ROADMAP.md); explicit PM launch sign-off.

## 5. Optional Reference — Future Agent Readiness *(Non-Blocking)*

*Optional reference for post-pilot phases only; introduces no current requirements, agents, or dependencies.*

- **Action boundaries:** Any future agent capability that writes state or contacts vendors externally remains read/draft-by-default with explicit human confirmation before external side effects.
- **Auditability & reversibility:** Persist source evidence, proposed-vs-previous diffs, and actor attribution for every agent-assisted change.
- **Graceful degradation:** Core planning, comparison, and booking workflows remain fully usable without agent automation.
