# Vowly | Product specification

Product requirements · v0.3 · December 2026 · Assistant-first pilot direction

## Target user, problem, and core journey

Vowly serves **self-planning couples comparing multiple vendor quotes or managing multiple wedding events**. One partner typically handles most of the vendor outreach and spreadsheets, while the other needs to understand what is known, what is still missing, and why one option is worth the cost before either commits.

Vowly already ships Gemini quote extraction and deterministic financial calculations alongside onboarding, event setup, quote import, draft recovery, side-by-side comparison, booking, and payment tracking. Early walkthrough feedback showed that even with structured extraction, managing the end-to-end flow still felt like too much manual work for a spreadsheet replacement.

The product goal is now assistant-first: a couple should be able to ask Vowly in plain language to turn a vendor reply into an editable quote draft, see the known cost immediately, and be guided straight to the decisions that need their judgment.

### The request -> draft -> review -> decision loop

1. **Request (Ask Vowly overlay):** An overlay handles asking and steering (for example, naming which wedding event a catering reply is for) while keeping user instructions separate from vendor evidence.
2. **Draft (Gemini facts + deterministic math):** Gemini extracts structured vendor facts only; deterministic application code computes totals, fees, taxes, and payment schedules, explains the known cost, and flags missing information or blockers.
3. **Review (editable Quote Review surface):** Couples check extracted items against verbatim source excerpts or page references, jump directly to fields needing confirmation, and edit any value manually.
4. **Decision (explicit couple actions):** Quote approval, selecting which quote counts toward projected spend, confirming a booking, and marking deposits or installments paid remain explicit human actions.

## Pilot hypothesis (proposed measures)

*Proposed measures below are separate from observed eval and UAT results in [EVAL_REPORT.md](EVAL_REPORT.md) and [ROADMAP.md](ROADMAP.md).*

- **First-use efficiency:** Couples should reach a financially correct, reviewable quote faster and with fewer manual corrections than in the prior manual workflow.
- **Repeat-use signal:** Whether eligible couples return with a second or revised vendor quote without prompting.

## Historical design exploration (`v0.2.1`)

Three static prototype directions explored a fictional reception for 160 guests. The assistant-first loop and the acceptance rules below govern implementation where earlier static mockups or shipped pilot slices differ.

### Quote review | Can I trust the change?

![Original venue quote beside proposed changes, with a reduced AV fee and an unresolved bartender fee](quote-review.png)

<details><summary>Walk through reviewing a revision</summary>

The planner opens Juniper Hall and pastes a revised message. The AV fee falls from CAD 600 to 300. The known subtotal falls from 16,900 to 16,600. Bartender staffing is still open. Selecting a changed field should reveal the exact passage in the new message alongside the previous value. The planner can edit a misread amount, dismiss the suggestion or apply the revision. Applying records the source and refreshes the comparison. Booking remains a separate decision. A failed extraction retains the input and offers manual entry.

Test whether someone can explain the savings, identify the outstanding fee and distinguish approving a quote from committing to a venue. This is the first concept I would prototype because a trustworthy revision supplies the data for both other screens.

</details>

### Venue comparison | Which question could change our choice?

![Two venues compared at the same guest count with included and pending charges identified](venue-comparison.png)

<details><summary>Walk through the spending decision</summary>

The couple selects two venues for the same event. At 160 guests the known subtotals differ by CAD 500. With all other items equal, a Juniper bartender fee above 500 reverses its apparent cost advantage. Show that break-even point and let the couple assign the follow-up. They can still prefer a venue for its location or food. Changing the hypothetical guest count recalculates eligible tiers without changing the saved event headcount. If capacity is exceeded, display the constraint beside the price.

Test whether the other partner can explain the tradeoff without reading the original thread. On a phone, keep the same comparison rows aligned and expose the source for each value on tap.

</details>

### Planning overview | Who is picking this up?

![Event-filtered agenda showing a suggested vendor follow-up and owner selection](planning-overview.png)

<details><summary>Walk through delegating the follow-up</summary>

The lead partner assigns “Confirm bartender fee” to a helper. The helper sees the vendor, question and relevant context. The couple sees the owner and whether an answer arrived. A reply can trigger a new proposed revision. Design correction before build: show the task once, moving it from suggested to assigned. Label the amount “known quoted subtotal” until the couple explicitly records a booking. Let the helper complete the task without giving access to the wedding budget.

Test whether each participant can tell who acts next and whether the venue is booked. Compare reminder usefulness with the extra effort of maintaining assignments.

</details>

## Scope decisions

| Priority | Deliverable | Rationale |
|---|---|---|
| Pilot essential | Event setup, venue quote capture and review, side-by-side comparison, quote revisions, and assigned follow-ups | One full decision loop from first quote to revised offer and next step |
| Post-pilot (v0.6+) | Bookings and payment tracking, hourly photographer comparison, spreadsheet import/export, and reminders | Build after the pilot proves couples trust quote revisions and come back (still test hourly photography in `#2`) |
| Later | Vendor discovery, guest schedules, coordinator handover, and destination scenarios | Separate needs and users |

Instagram and WhatsApp remain user-controlled sources. The pilot accepts a pasted excerpt, image, or PDF. Visible controls cover every manual edit and financial decision, while the **Ask Vowly overlay** handles plain-language steering without mixing user instructions into vendor evidence.

## Product rules engineers and designers can test

| Scenario | Expected behavior |
|---|---|
| A screenshot omits a fee or the currency is unclear | Preserve unknowns, ask one targeted clarification and show the known subtotal with its currency |
| A quote contains a minimum spend | Apply the floor only to items and attendance conditions specified by the venue. Ambiguous tier rules require review |
| A vendor agrees to a lower rate in chat but the signed document says otherwise | Show both sources and request reconciliation before changing the committed amount |
| A photographer charges hourly | Multiply hours by rate. Record team size and mini-shoot inclusion separately. Missing coverage stays unknown |
| A couple compares three alternatives | Track one selected forecast per category or booking need. Alternatives never add together as committed spend |
| A deposit is recorded twice or an extraction is retried | Match the existing transaction or request confirmation. Reprocessing the same input leaves the balance unchanged |
| An event changes after someone opens a review | Surface the newer value and require review against the current version before applying |
| A document gives a deadline relative to an unknown event date | Preserve the relative obligation and request the missing date before scheduling a reminder |

The model extracts facts and suggests questions. Application code calculates prices and balances from approved inputs. Store source, event coverage, revision history, booking status, payer-reported payment and linked tasks as distinct records. Use visible labels for missing fields and status changes alongside color. Permit keyboard review, correction and dismissal.

### Statuses, helper access, and privacy

- **Vendor status per event:** `Shortlisted`, `Quoted`, `Revision pending`, `Booked`, or `Declined`. Approving a quote revision updates the price estimate without marking the venue as booked.
- **Task status:** `Suggested`, `Assigned`, `Answered`, or `Closed`. When a helper enters a price they got from a vendor, it shows up as a proposed update for the couple to review—not an automatic change to the quote.
- **Helper access:** Share a link to just the assigned question (vendor name, question, and relevant excerpt). Helpers should not need a full account or see the wedding budget and payments.
- **Privacy for real quotes:** Keep real couples' quotes, spreadsheets, and screenshots private during testing. Never log or commit unredacted vendor messages to the repo, and only save real examples to test sets if the couple agrees and names/contact details are scrubbed.

## How we'll evaluate the pilot

Recruit five self-planning couples. Have each compare two equivalent vendor offers using their current spreadsheet or notes and Vowly, swapping who goes first so practice doesn't skew the timing. Measure how long it takes to get the right answer (including fixing mistakes), how many edits they had to make, and what terms they missed. Interview both partners where possible about who saved time and who took on extra work.

**Repeat use (one definition):** *Of the couples who received a new or revised venue quote during the two-week pilot, how many returned to Vowly to review it?* Report the actual count (for example, 2 of 3 eligible couples). If nobody gets a new or revised quote, mark repeat use as unmeasured.

**Pilot bar (directional for five couples):** Keep going if at least four of five couples find the missing fee and assign the follow-up on their own, and most eligible couples who receive a new or revised venue quote return to Vowly to review it.

- If couples don't trust the numbers, fix source review first.
- If they understand the numbers but stick to their spreadsheet, test exporting updates back to their sheet.
- If they mostly struggle to get initial quotes from vendors, rethink vendor discovery.

**Private alpha (`v0.5`) access requirements:** Local development is fine for the first moderated walkthrough (`v0.4`), but before starting the two-week private alpha (`v0.5`), the prototype must support:
- A helper opening their assigned task link on their own phone.
- A couple returning to their workspace independently days later.

Hosting is left open until `v0.5`—pick the simplest option that meets those two requirements.

**Testing AI extraction before the pilot (`#2`):** Keep a held-out set of test quotes (redacted real quotes or fake ones built from real pricing patterns) separate from the examples used to tune prompts. Cover hourly photography with missing extras, tiered venue pricing, conflicting revisions, bundled multi-event contracts, duplicate screenshots, minimum-spend rules, and relative deadlines. Check that every extracted price matches an exact quote passage, the currency and math are right, missing fees stay unknown, and nothing gets duplicated. Track how long human fixes take, speed, and API cost per update. Never ship if the AI invents fees, shows numbers without a source passage, or double-counts a booking or payment.

## Who we are building for

A self-planning couple makes decisions together even when one partner does most of the research. They need to know what they can afford, what each vendor actually agreed to, and who owns the next step. Family may help select a venue or menu. A friend helping on the day needs an assignment and an arrival time. A coordinator hired later needs the confirmed plan and guidance on which decisions to escalate. Guests need logistics and explanations of the couple's chosen traditions.

## What we learned

The founder's household already uses a spreadsheet, shared messages and AI summaries. Friends' referrals help establish trust. The work continues after discovery as couples request quotes, interpret different packages, negotiate, confirm bookings and update their plans. An hourly photography quote can omit the mini shoot included in a fixed package. A venue price can change with headcount, minimums and separately negotiated fees. An estimate, a signed agreement and a payment are three different facts.

These observations come from one household. The commercial opportunity, frequency of repeat use and willingness to pay remain open questions.

## First release

Help a couple take two real venue offers from first comparison through a quote revision and an assigned follow-up. The private alpha (`v0.5`) covers venue quote capture, side-by-side comparison, revision review, and assigned follow-ups. Booking and payment tracking (step 5) and hourly photographer comparison come right after in `v0.6+`, though `#2` still tests photography quotes so the data model handles them later. Every core action works through visible controls.

1. Create a wedding workspace. Start with one event, allow custom names and optional dates, and add events as needed. Record event headcount, currency and budget. Switch between one event and the whole wedding.
2. Save vendors discovered anywhere with a portfolio link, referral and personal notes. Track status per event so a vendor can be booked for one and under consideration for another.
3. Paste a conversation or add a screenshot or quote. Show each proposed change beside its supporting text. Allow corrections, manual entry and approval. Preserve earlier offers and flag conflicting terms.
4. Compare packages using the couple's required coverage or guest count. Calculate from explicit prices, tiers, minimums and fees. Show unknown charges and capacity limits. Keep estimates distinct from agreed amounts. Help the couple identify a specific follow-up or prepare a counteroffer.
5. *(Post-pilot, `v0.6+`)* On booking, record events covered, agreed price, payment schedule and payments reported by the couple. Deduct deposits from the outstanding balance. Retain contingent amounts until the required inputs are known.
6. Turn explicit obligations into suggested tasks with the source and due date. Let either partner create, accept, edit, assign and complete a task. A helper receives the relevant details. Couples control financial changes and vendor communications.

## Multi-event acceptance examples

- One vendor has one contact record and a separate booking status for each event.
- One contract covering a ceremony and reception counts once in the overall budget. Proposed default: let couples allocate amounts across events or leave them marked shared. Event allocations plus the unallocated amount must equal the contract total.
- A whole-wedding task can stay at workspace level. An event-specific task appears in both its event view and the overall list as the same task.
- A couple planning one ceremony can compare quotes without setting up additional events or choosing a cultural template.

## Competitive rationale

[Coco](https://www.planwithcoco.com/) already advertises AI quote comparison, shared planning and payment tracking. [WedSites](https://wedsites.com/wedding-planning) covers collaborative tasks, contracts and timelines. [Paige](https://weddingpaige.com/) checks planners' vendor emails against their contracts. [Timeline Genius](https://www.timelinegenius.com/) provides stakeholder-specific schedules. [WeddingWire Canada](https://www.weddingwire.ca/my-wedding-planner) offers free planning tools, and [Zola](https://www.zola.com/wedding-budget) connects marketplace bookings to budgets.

Our hypothesis is that couples will return when an off-platform vendor sends a revision and they can quickly verify what changed, see its impact across events and assign the follow-up. The benchmark is their current spreadsheet and messaging workflow. Competitor observations reflect public descriptions.

## Sequencing and open decisions

Build with **TypeScript** and **Gemini** so the quote extraction code from `v0.3` can be used directly in the `v0.4` app. Run locally during `v0.4` development and moderated walkthroughs to keep costs predictable, then pick the simplest hosting option that supports helper phone links and independent couple return visits for the `v0.5` private alpha. Keep real quotes and spreadsheets private while testing, and only commit fake examples to the public repo.

### Initial pilot backlog snapshot (`v0.3–v0.6`)

*For current milestone status, decision history (`D-019`), and the next assistant-first slices, see [ROADMAP.md](ROADMAP.md).*

| Milestone | What we're doing | Tracked issue |
|---|---|---|
| v0.3 — AI experimentation | Build the Gemini quote extractor and test it on labeled real/redacted and fake cases (venues + hourly photography) | [#2 Evaluate AI quote extraction against labeled examples](https://github.com/nimish-hegde/vowly/issues/2) |
| v0.4 — Functional prototype | Create a single event and capture the first two venue quotes | [#7 Capture initial event setup and first two venue quotes](https://github.com/nimish-hegde/vowly/issues/7) |
| v0.4 — Functional prototype | Paste a revised quote, check the source wording, and apply without doubling totals | [#1 Review and apply a revised venue quote](https://github.com/nimish-hegde/vowly/issues/1) |
| v0.4 — Functional prototype | Compare two venues at the same guest count with break-even fees and capacity warnings | [#3 Compare two venues at the same guest count](https://github.com/nimish-hegde/vowly/issues/3) |
| v0.4 — Functional prototype | Assign an open vendor question to a helper without exposing the budget | [#4 Assign a follow-up from an unresolved vendor fee](https://github.com/nimish-hegde/vowly/issues/4) |
| v0.5 — Private alpha | Run the 2-week test with five self-planning couples and check the pilot bar | [#5 Test the quote workflow with five self-planning couples](https://github.com/nimish-hegde/vowly/issues/5) |
| v0.6 — Iteration | Add booking/deposit tracking, photographer comparison, or spreadsheet export based on pilot feedback | Deferred until `#5` finishes |

Later opportunities include local-versus-destination feasibility, family guest-list consolidation, coordinator handover, tailored schedules and guest ceremony guidance. Revisit vendor discovery if pilot couples spend most of their effort obtaining initial prices. Test spreadsheet import against real column layouts before building a full importer.
