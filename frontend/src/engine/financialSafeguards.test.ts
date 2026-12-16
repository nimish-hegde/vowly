import { reconcileQuoteRevision } from './quoteRevision.ts';
import {
  clearUnmatchedPercentageTargets,
  getPercentageTargetCandidates,
  getPercentageTargetSelectionState,
  getScopedPercentageItems,
  isItemScopedToOtherPackage,
  togglePercentageTarget,
} from '../components/percentageTargetHelpers.ts';
import {
  getComparisonGroups,
  getResumableDrafts,
  matchComparisonRequest,
  matchOverviewRequest,
  matchSavedDrafts,
  requestedQuoteEvent,
} from './quoteRequest.ts';
import { isUnsavedComparisonPackagePreview } from './vendorComparison.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoWorkspace } from '../data/demoWorkspace.ts';
import {
  applyMilestoneDeadlineEdit,
  applyMultiMilestoneEdits,
  applyReviewedLinePricing,
  buildBookingMilestones,
  calculateQuoteFinancials,
  calculateVendorComparison,
  calculateWorkspaceFinancials,
  classifyPaymentDueStatus,
  DEFAULT_DEPOSIT_ALREADY_PAID,
  deriveBookingScheduleDefaults,
  detectLegacyQuoteReviewReasons,
  explainEventGuestCountImpact,
  findUnresolvedMilestoneDates,
  formatCurrency,
  formatShortCurrency,
  formatSignedCurrency,
  getEffectiveQuoteDeliveryTerms,
  getEffectiveQuoteInclusions,
  getLocalTodayIso,
  getVendorBookingEligibility,
  normalizeIsoDate,
  uniqueQuoteEventId,
  resolveRelativeDeadlineDate,
} from './financialCalculator.ts';
import { createManualQuoteDraft } from './manualQuoteDraft.ts';
import {
  BackendQuoteExtractor,
  formatStructuredInclusion,
  mapBackendExtractionToFrontendResult,
} from '../services/quoteExtractor.ts';
import {
  applyApproveQuote,
  applyConfirmBooking,
  applySaveDraftQuote,
  applySetPreferredVendor,
  applySetVendorArchived,
  getActivePlanningTasks,
} from '../store/workspaceTransitions.ts';
import { buildVendorComparison } from './vendorComparison.ts';
import type { Quote, Vendor } from '../types/vowly';

function makeCleanQuote(overrides: Partial<Quote> = {}): Quote {
  return {
    id: 'q-test-1',
    title: 'Test Reception Quote',
    approvalState: 'approved',
    quoteKind: 'personalized',
    receivedDate: '2026-11-24',
    sourceType: 'pasted_message',
    sourceChannel: 'Email',
    sourceText: 'Reception package CAD $10,000 + 13% HST.',
    currency: 'CAD',
    currencySource: 'explicit_quote',
    locationContext: 'Mississauga, ON, Canada',
    taxHandling: 'excluded_plus_hst',
    lineItems: [
      {
        id: 'li-test-1',
        label: 'Reception Package',
        pricingModel: 'flat',
        unitPrice: 10000,
      },
    ],
    addOns: [],
    unconfirmedFees: [],
    conflicts: [],
    inclusions: ['Reception hall'],
    paymentTermsSummary: '$2,500 deposit; balance due 30 days prior.',
    clarificationQuestions: [],
    evidenceSpans: [],
    ...overrides,
  };
}

test('archiving a preferred vendor requires confirmation, retains history, and never selects a replacement', () => {
  const demo = createDemoWorkspace();
  const vendorId = 'ven-versailles';
  const vendor = demo.vendors.find((item) => item.id === vendorId)!;
  const history = demo.tasks[0];
  const draft = makeCleanQuote({ approvalState: 'draft' });
  const workspace = {
    ...demo,
    vendors: demo.vendors.map((item) => item.id === vendorId ? { ...item, draftQuote: draft } : item),
    tasks: [...demo.tasks, { ...history, id: 'archived-history', vendorId, status: 'Done' as const }],
  };
  const rejected = applySetVendorArchived(workspace, vendorId, true);
  assert.equal(rejected.workspace, workspace);
  assert.match(rejected.blockingReason ?? '', /projected budget/);

  const archived = applySetVendorArchived(workspace, vendorId, true, true).workspace;
  assert.deepEqual(archived.vendors.find((item) => item.id === vendorId), { ...vendor, draftQuote: draft, archived: true, isPreferred: false });
  assert.deepEqual(archived.vendors.filter((item) => item.id !== vendorId), workspace.vendors.filter((item) => item.id !== vendorId));
  assert.equal(archived.tasks, workspace.tasks);
  assert.deepEqual(getActivePlanningTasks(archived), demo.tasks);
  assert.equal(archived.payments, workspace.payments);
  const before = calculateWorkspaceFinancials(workspace);
  const after = calculateWorkspaceFinancials(archived);
  assert.ok(after.projectedSpend < before.projectedSpend);
  assert.equal(after.committedSpend, before.committedSpend);
  assert.equal(after.paidToDate, before.paidToDate);
  assert.equal(applySetVendorArchived(archived, vendorId, true).workspace, archived);

  const reloaded = JSON.parse(JSON.stringify(archived)) as typeof workspace;
  const restored = applySetVendorArchived(reloaded, vendorId, false).workspace;
  assert.deepEqual(restored.vendors.find((item) => item.id === vendorId), { ...vendor, draftQuote: draft, archived: false, isPreferred: false });
  assert.equal(calculateWorkspaceFinancials(restored).projectedSpend, after.projectedSpend);
  assert.deepEqual(getActivePlanningTasks(restored), workspace.tasks);
});

test('archiving is blocked by booked status, legacy contract details, or any linked payment', () => {
  const demo = createDemoWorkspace();
  const vendor = demo.vendors.find((item) => item.id === 'ven-verdi')!;
  for (const [patch, hasPayment] of [
    [{ status: 'Booked' }, false],
    [{ bookedContractTotal: 0 }, false],
    [{ bookedDate: '2026-11-20' }, false],
    [{}, true],
  ] as const) {
    const workspace = {
      ...demo,
      vendors: [{ ...vendor, ...patch }],
      payments: hasPayment ? [{ ...demo.payments[0], vendorId: vendor.id }] : [],
    };
    const result = applySetVendorArchived(workspace, vendor.id, true, true);
    assert.equal(result.workspace, workspace);
    assert.match(result.blockingReason ?? '', /booking, contract, or payment/);
  }
});

test('archived vendors are excluded from comparison and blocked from quote mutations and booking', () => {
  const workspace = createDemoWorkspace();
  const vendorId = 'ven-versailles';
  const archived = applySetVendorArchived(workspace, vendorId, true, true).workspace;
  const quote = makeCleanQuote();
  const scenario = { category: 'venue' as const, eventId: 'evt-reception' };
  assert.ok(buildVendorComparison(workspace, scenario).entries.some((option) => option.vendor.id === vendorId));
  assert.ok(!buildVendorComparison(archived, scenario).entries.some((option) => option.vendor.id === vendorId));
  const draft = applySaveDraftQuote(archived, vendorId, null, quote, vendorId);
  assert.equal(draft.workspace, archived);
  assert.match(draft.blockingReason ?? '', /restore/i);
  const approval = applyApproveQuote(archived, vendorId, null, quote, vendorId);
  assert.equal(approval.workspace, archived);
  assert.match(approval.blockingReasons.join(' '), /restore/i);
  const booking = applyConfirmBooking(archived, { vendorId, contractTotal: 1000, milestones: [] });
  assert.equal(booking.workspace, archived);
  assert.match(booking.blockingReasons.join(' '), /restore/i);
});

test('failed quote import can preserve its original source in an incomplete draft without changing workspace finances', () => {
  const workspace = createDemoWorkspace();
  const sourceText = '  Venue reply\nDetails to follow.  ';
  const attachmentPreview = {
    fileName: 'original.pdf',
    mimeType: 'application/pdf',
    dataUrl: 'data:application/pdf;base64,JVBERg==',
    sizeBytes: 4,
  };
  const draft = createManualQuoteDraft({ sourceType: 'pdf', sourceChannel: 'Email', sourceText, attachmentPreview });
  const saved = applySaveDraftQuote(workspace, null, null, draft, 'manual-vendor').workspace;
  const savedDraft = saved.vendors[0].draftQuote;
  assert.equal(savedDraft?.sourceText, sourceText);
  assert.deepEqual(savedDraft?.attachmentPreview, attachmentPreview);
  assert.equal(savedDraft?.currency, 'UNKNOWN');
  assert.equal(savedDraft?.approvalState, 'draft');
  assert.deepEqual(saved.vendors.slice(1), workspace.vendors);
  const before = calculateWorkspaceFinancials(workspace);
  const after = calculateWorkspaceFinancials(saved);
  assert.deepEqual(after.budgetRows, before.budgetRows);
  assert.equal(after.projectedSpend, before.projectedSpend);
  assert.equal(after.committedSpend, before.committedSpend);
  assert.equal(after.paidToDate, before.paidToDate);
});

test('manual approval requires a named charge with an explicitly entered amount and a confirmed currency', () => {
  const draft = createManualQuoteDraft({ sourceType: 'pasted_message', sourceChannel: 'Email', sourceText: 'Quote details' });
  const confirmedCurrency: Quote = { ...draft, currency: 'USD', currencySource: 'user_confirmed' };
  const charge = { id: 'manual-charge', label: 'Room rental', unitPrice: 1000, pricingModel: 'flat' as const };
  assert.equal(calculateQuoteFinancials(confirmedCurrency, [], []).canApprove, false);
  assert.equal(calculateQuoteFinancials({ ...confirmedCurrency, lineItems: [{ ...charge, manualAmountPending: true }] }, [], []).canApprove, false);
  assert.equal(calculateQuoteFinancials({ ...draft, lineItems: [charge] }, [], []).canApprove, false);
  const priced = calculateQuoteFinancials({ ...confirmedCurrency, lineItems: [charge] }, [], []);
  assert.equal(priced.canApprove, true);
  assert.equal(priced.currencyLabel, 'USD');
  assert.equal(priced.preTaxTotal, 1000);
});

test('booking eligibility blocks unresolved mandatory fees and confirmBooking refuses to book', () => {
  const ws = createDemoWorkspace();
  const verdi = ws.vendors.find((v) => v.id === 'ven-verdi');
  assert.ok(verdi, 'Verdi demo vendor should exist');

  const eligibility = getVendorBookingEligibility(verdi, ws.events);
  assert.equal(eligibility.canBook, false);
  assert.ok(
    eligibility.blockingReasons.some((r) => /mandatory/i.test(r)),
    'Expected mandatory fee blocker reason'
  );

  const beforeFin = calculateWorkspaceFinancials(ws);
  const res = applyConfirmBooking(ws, {
    vendorId: verdi.id,
    contractTotal: 33877.4,
    milestones: [],
  });
  assert.equal(res.booked, false);
  assert.equal(res.workspace, ws);
  assert.deepEqual(calculateWorkspaceFinancials(res.workspace), beforeFin);
});

test('booking eligibility blocks unresolved price conflicts and confirmBooking refuses to book', () => {
  const ws = createDemoWorkspace();
  const conflictQuote = makeCleanQuote({
    id: 'q-conflict',
    conflicts: [
      {
        id: 'conf-1',
        fieldLabel: 'Package Base Price',
        description: 'DM vs PDF conflict',
        targetLineItemId: 'li-test-1',
        options: [
          { id: 'opt-1', label: '$5,400', sourceLabel: 'DM', amount: 5400 },
          { id: 'opt-2', label: '$6,000', sourceLabel: 'PDF', amount: 6000 },
        ],
      },
    ],
  });
  const vendorWithConflict: Vendor = {
    id: 'ven-conflict',
    name: 'Conflict Vendor',
    category: 'videography',
    eventIds: ['evt-reception'],
    location: 'Vaughan, ON',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Quoted',
    isPreferred: true,
    notes: '',
    quotes: [conflictQuote],
    activeQuoteId: conflictQuote.id,
  };
  const nextWs = { ...ws, vendors: [vendorWithConflict, ...ws.vendors] };

  const eligibility = getVendorBookingEligibility(vendorWithConflict, nextWs.events);
  assert.equal(eligibility.canBook, false);
  assert.ok(
    eligibility.blockingReasons.some((r) => /conflicting price/i.test(r)),
    'Expected price conflict blocker reason'
  );

  const res = applyConfirmBooking(nextWs, {
    vendorId: vendorWithConflict.id,
    contractTotal: 6102,
    milestones: [],
  });
  assert.equal(res.booked, false);
  assert.equal(res.workspace, nextWs);
});

test('booking eligibility blocks vendors with a pending draft quote review', () => {
  const ws = createDemoWorkspace();
  const versailles = ws.vendors.find((v) => v.id === 'ven-versailles');
  assert.ok(versailles);
  assert.equal(getVendorBookingEligibility(versailles, ws.events).canBook, true);

  const { workspace: wsWithDraft } = applySaveDraftQuote(
    ws,
    versailles.id,
    null,
    makeCleanQuote({ id: 'q-vers-draft', approvalState: 'draft' }),
    versailles.id
  );
  const updatedVersailles = wsWithDraft.vendors.find((v) => v.id === versailles.id)!;
  const eligibility = getVendorBookingEligibility(updatedVersailles, wsWithDraft.events);
  assert.equal(eligibility.canBook, false);
  assert.ok(
    eligibility.blockingReasons.some((r) => /pending draft/i.test(r)),
    'Expected pending draft blocker reason'
  );

  const res = applyConfirmBooking(wsWithDraft, {
    vendorId: versailles.id,
    contractTotal: 35000,
    milestones: [],
  });
  assert.equal(res.booked, false);
  assert.equal(res.workspace, wsWithDraft);
});

test('saving a draft revision for an existing vendor does not alter approved budget or event associations until approval', () => {
  const ws = createDemoWorkspace();
  const versailles = ws.vendors.find((v) => v.id === 'ven-versailles');
  assert.ok(versailles);
  const beforeFin = calculateWorkspaceFinancials(ws);

  const draftQuote = makeCleanQuote({
    id: 'q-vers-draft-rev',
    approvalState: 'draft',
    lineItems: [
      {
        id: 'li-vers-draft-pp',
        label: 'Revised Per-Person Rate',
        pricingModel: 'per_person',
        unitPrice: 70,
      },
    ],
  });

  // Attempt to change name, category, and event associations in the draft review
  const editedPayload: Omit<Vendor, 'id' | 'quotes'> = {
    name: 'Versailles Renamed Draft',
    category: 'catering',
    eventIds: ['evt-mehndi'], // 95 guests instead of 320
    location: 'Brampton, ON',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Revision pending',
    isPreferred: false,
    isDemoVenue: true,
    notes: '',
  };

  const { workspace: afterDraft } = applySaveDraftQuote(
    ws,
    versailles.id,
    editedPayload,
    draftQuote,
    versailles.id
  );

  const vendorAfterDraft = afterDraft.vendors.find((v) => v.id === versailles.id)!;
  assert.equal(vendorAfterDraft.name, versailles.name);
  assert.equal(vendorAfterDraft.category, versailles.category);
  assert.deepEqual(vendorAfterDraft.eventIds, versailles.eventIds);
  assert.equal(vendorAfterDraft.location, versailles.location);
  assert.deepEqual(vendorAfterDraft.draftVendorMetadata?.eventIds, ['evt-mehndi']);

  const afterDraftFin = calculateWorkspaceFinancials(afterDraft);
  assert.equal(afterDraftFin.projectedSpend, beforeFin.projectedSpend);
  assert.equal(afterDraftFin.committedSpend, beforeFin.committedSpend);

  // Approving the revision applies the staged metadata and clears draft fields
  const { workspace: afterApprove } = applyApproveQuote(
    afterDraft,
    versailles.id,
    null,
    draftQuote,
    versailles.id
  );
  const vendorAfterApprove = afterApprove.vendors.find((v) => v.id === versailles.id)!;
  assert.equal(vendorAfterApprove.name, 'Versailles Renamed Draft');
  assert.equal(vendorAfterApprove.category, 'catering');
  assert.deepEqual(vendorAfterApprove.eventIds, ['evt-mehndi']);
  assert.equal(vendorAfterApprove.draftQuote, undefined);
  assert.equal(vendorAfterApprove.draftVendorMetadata, undefined);
});

test('approving a competing new venue does not double-count projected budget', () => {
  const ws = createDemoWorkspace();
  const beforeFin = calculateWorkspaceFinancials(ws);

  const competingQuote = makeCleanQuote({ id: 'q-competing-hall' });
  const { workspace: afterImport } = applyApproveQuote(
    ws,
    null,
    {
      name: 'Competing Reception Hall',
      category: 'venue',
      eventIds: ['evt-reception'],
      location: 'Mississauga, ON',
      contactName: '',
      contactEmail: '',
      contactPhone: '',
      status: 'Quoted',
      isPreferred: true,
      notes: '',
    },
    competingQuote,
    'ven-competing'
  );

  const imported = afterImport.vendors.find((v) => v.id === 'ven-competing')!;
  assert.equal(imported.isPreferred, false);
  const afterFin = calculateWorkspaceFinancials(afterImport);
  assert.equal(afterFin.projectedSpend, beforeFin.projectedSpend);
});

test('deposits default to unpaid until explicitly confirmed by the user', () => {
  assert.equal(DEFAULT_DEPOSIT_ALREADY_PAID, false);

  const ws = createDemoWorkspace();
  const beforePaid = calculateWorkspaceFinancials(ws).paidToDate;
  const versailles = ws.vendors.find((v) => v.id === 'ven-versailles')!;

  const defaultMilestones = buildBookingMilestones({
    contractTotal: 35800,
    depositAmount: 6000,
    depositDate: '2026-11-24',
    depositPayer: 'Meera & Kabir',
    coupleNames: ws.coupleNames,
    balanceHasKnownDate: true,
    balanceDueDate: '2027-07-15',
    balanceRelativeLabel: '',
    balancePayer: 'Unassigned',
  });

  assert.equal(defaultMilestones[0].label, 'Booking Deposit');
  assert.equal(defaultMilestones[0].status, 'Upcoming');
  assert.equal(defaultMilestones[0].paidDate, undefined);
  assert.equal(defaultMilestones[0].paidBy, undefined);
  assert.equal(defaultMilestones[0].reminderEnabled, true);

  const bookedUnpaid = applyConfirmBooking(ws, {
    vendorId: versailles.id,
    contractTotal: 35800,
    milestones: defaultMilestones,
    today: '2026-11-24',
    timestamp: 1000,
  });
  assert.equal(bookedUnpaid.booked, true);
  assert.equal(calculateWorkspaceFinancials(bookedUnpaid.workspace).paidToDate, beforePaid);

  // Explicit confirmation marks deposit Paid and increments paidTotal
  const paidMilestones = buildBookingMilestones({
    contractTotal: 35800,
    depositAmount: 6000,
    depositAlreadyPaid: true,
    depositDate: '2026-11-24',
    depositPayer: 'Meera & Kabir',
    coupleNames: ws.coupleNames,
    balanceHasKnownDate: true,
    balanceDueDate: '2027-07-15',
    balanceRelativeLabel: '',
    balancePayer: 'Unassigned',
  });

  assert.equal(paidMilestones[0].status, 'Paid');
  assert.equal(paidMilestones[0].paidDate, '2026-11-24');
  assert.equal(paidMilestones[0].paidBy, 'Meera & Kabir');
  assert.equal(paidMilestones[0].reminderEnabled, false);

  const bookedPaid = applyConfirmBooking(ws, {
    vendorId: versailles.id,
    contractTotal: 35800,
    milestones: paidMilestones,
    today: '2026-11-24',
    timestamp: 2000,
  });
  assert.equal(bookedPaid.booked, true);
  assert.equal(
    calculateWorkspaceFinancials(bookedPaid.workspace).paidToDate,
    beforePaid + 6000
  );
});

test('Parity UAT Case A: missing gratuity percentage blocks approval and booking without fabricating vendor info', () => {
  const ws = createDemoWorkspace();
  const mapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-case-a',
        draftQuote: {
          vendorName: null,
          category: 'venue',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'UNKNOWN',
          taxStatus: 'excluded',
          taxPercent: 13,
          gratuityStatus: 'excluded',
          gratuityPercent: null,
          gratuityBasis: 'unknown',
          lineItems: [
            {
              label: 'Banquet package',
              pricingType: 'per_person',
              amount: 55,
              minGuests: 150,
              isFoodItem: true,
              chargeType: 'mandatory',
              sourceExcerpt: 'Our banquet package is $55 per person',
            },
          ],
          inclusions: [
            { category: 'food', name: 'Appetizers', quantity: 4, unit: 'appetizers' },
            { category: 'food', name: 'Main dishes', quantity: 3, unit: 'main dishes' },
            { category: 'food', name: 'Desserts', quantity: 2, unit: 'desserts' },
            { category: 'beverage', name: 'Unlimited soft drinks' },
          ],
          venueDetails: { minGuests: 150 },
          openQuestions: [],
        },
      },
    },
    {
      sourceType: 'pasted_message',
      sourceChannel: 'Email',
      rawText: 'Our banquet package is $55 per person plus 13% HST and gratuity.',
      targetEventIds: ['evt-reception'],
    }
  );

  assert.equal(mapped.suggestedVendorName, '');
  assert.equal(mapped.vendorNameMissing, true);
  assert.equal(mapped.suggestedLocation, '');
  assert.equal(mapped.quote.structuredInclusions?.length, 4);

  const calc = calculateQuoteFinancials(mapped.quote, ws.events, ['evt-reception'], 120);
  assert.equal(calc.preTaxTotal, 8250); // 150 min * $55
  assert.equal(calc.gratuityUnresolved, true);
  assert.equal(calc.canApprove, false);
  assert.equal(calc.isEstimateComplete, false);
});

test('Parity UAT Case B & C: negotiated photography savings and complex venue food-subtotal gratuity + bartenders', () => {
  const ws = createDemoWorkspace();

  // Case B: Negotiated photography
  const caseB = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-case-b',
        draftQuote: {
          vendorName: null,
          category: 'photographer',
          events: ['Engagement'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'tax_exempt' as 'unknown',
          gratuityStatus: 'unknown',
          serviceDurationHours: 6,
          lineItems: [
            {
              label: '6-hour engagement photography',
              pricingType: 'flat',
              amount: 900,
              originalAmount: 1000,
              hours: 6,
              sourceExcerpt: 'I normally charge $1,000, but I can do $900',
            },
          ],
          inclusions: [
            { category: 'photography', name: 'Edited photos' },
            { category: 'photography', name: 'Online gallery' },
          ],
          paymentTerms: { depositAmount: 200, methodRule: 'unknown' },
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'DM', rawText: 'Negotiated quote' }
  );
  const calcB = calculateQuoteFinancials(caseB.quote, ws.events, []);
  assert.equal(calcB.preTaxTotal, 900);
  assert.equal(calcB.negotiatedSavings, 100);
  assert.equal(calcB.unresolvedConflictsCount, 0);
  assert.equal(caseB.quote.depositAmount, 200);

  // Case C: Complex venue at 175 guests — exact numerical parity with backend calculator
  const caseC = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-case-c',
        draftQuote: {
          vendorName: 'Grand Banquet',
          category: 'venue',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'excluded',
          taxPercent: 13,
          gratuityStatus: 'excluded',
          gratuityPercent: 10,
          gratuityBasis: 'food_subtotal',
          lineItems: [
            {
              label: 'Banquet package',
              pricingType: 'per_person',
              amount: 60,
              minGuests: 150,
              isFoodItem: true,
              sourceExcerpt: 'CAD $60 per guest',
            },
            {
              label: 'AV package',
              pricingType: 'flat',
              amount: 750,
              isThirdParty: true,
              thirdPartyProvider: 'Preferred third-party supplier',
              isFoodItem: false,
              sourceExcerpt: 'AV $750',
            },
            {
              label: 'Bartenders',
              pricingType: 'per_guest_ratio',
              amount: 250,
              ratioGuests: 75,
              unitLabel: 'bartender',
              isFoodItem: false,
              sourceExcerpt: 'Bartenders $250 each, 1 per 75 guests',
            },
          ],
          venueDetails: { minGuests: 150, maxCapacity: 200 },
          paymentTerms: {
            depositPercent: 30,
            methodRule: 'unknown',
            milestones: [
              { label: 'Balance', percent: 70, relativeDaysBeforeEvent: 30 },
            ],
          },
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Complex venue' }
  );

  const calcC = calculateQuoteFinancials(caseC.quote, ws.events, ['evt-reception'], 175);
  assert.equal(calcC.preTaxTotal, 12000); // 10,500 + 750 + 750
  assert.equal(calcC.gratuityAmount, 1050); // 10% of $10,500 food subtotal
  assert.equal(calcC.taxAmount, 1696.5); // 13% of $13,050
  assert.equal(calcC.estimatedAllInTotal, 14746.5);
  assert.equal(resolveRelativeDeadlineDate('2027-08-15', 30), '2027-07-16');
});

test('Case D: BackendQuoteExtractor sends distinct uploaded image payloads and never silently falls back to mock on failure', async () => {
  const originalFetch = globalThis.fetch;
  const sentPayloads: string[] = [];

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      requireLive?: boolean;
      attachments?: Array<{ base64Data: string; fileName: string }>;
    };
    assert.equal(body.requireLive, true);
    const b64 = body.attachments?.[0]?.base64Data ?? '';
    sentPayloads.push(b64);

    if (b64 === 'FAIL_ME') {
      return new Response(JSON.stringify({ error: 'Gemini unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        session: {
          id: 's-img',
          draftQuote: {
            vendorName: b64 === 'IMG_ONE' ? 'First Venue' : 'Second Studio',
            category: 'venue',
            events: ['Reception'],
            quoteKind: 'initial',
            currency: 'CAD',
            taxStatus: 'excluded',
            gratuityStatus: 'unknown',
            lineItems: [
              {
                label: 'Package',
                pricingType: 'flat',
                amount: b64 === 'IMG_ONE' ? 5000 : 9000,
                sourceExcerpt: 'Visible price',
              },
            ],
            openQuestions: [],
          },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const extractor = new BackendQuoteExtractor('/api/extract');
    const r1 = await extractor.extractQuote({
      sourceType: 'screenshot',
      sourceChannel: 'Screenshot',
      rawText: '',
      attachments: [
        { mimeType: 'image/png', base64Data: 'IMG_ONE', fileName: 'a.png', sizeBytes: 100 },
      ],
    });
    const r2 = await extractor.extractQuote({
      sourceType: 'screenshot',
      sourceChannel: 'Screenshot',
      rawText: '',
      attachments: [
        { mimeType: 'image/png', base64Data: 'IMG_TWO', fileName: 'b.png', sizeBytes: 100 },
      ],
    });

    assert.deepEqual(sentPayloads, ['IMG_ONE', 'IMG_TWO']);
    assert.equal(r1.suggestedVendorName, 'First Venue');
    assert.equal(r2.suggestedVendorName, 'Second Studio');
    assert.notEqual(r1.quote.lineItems[0].unitPrice, r2.quote.lineItems[0].unitPrice);

    await assert.rejects(
      () =>
        extractor.extractQuote({
          sourceType: 'screenshot',
          sourceChannel: 'Screenshot',
          rawText: '',
          attachments: [
            { mimeType: 'image/png', base64Data: 'FAIL_ME', fileName: 'c.png', sizeBytes: 100 },
          ],
        }),
      /Gemini unavailable/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Codex P2 fixes: per-person optional add-ons, conditional overtime defaulting to 0 hrs, and confirmed extra fees in whole-subtotal percentage bases', () => {
  const ws = createDemoWorkspace();

  // 1. Optional per-person add-on ($20/person for 100 guests = $2,000, not $20)
  const addOnMapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-addon',
        draftQuote: {
          vendorName: 'Catering Co',
          category: 'catering',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'included',
          gratuityStatus: 'included',
          lineItems: [
            {
              label: 'Base dinner',
              pricingType: 'flat',
              amount: 5000,
              sourceExcerpt: 'Base dinner $5,000',
            },
            {
              label: 'Optional late-night station',
              pricingType: 'per_person',
              amount: 20,
              chargeType: 'optional',
              optionalAddon: true,
              sourceExcerpt: 'Optional late-night station $20/person',
            },
          ],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Catering quote' }
  );
  addOnMapped.quote.addOns[0].selected = true;
  const addOnCalc = calculateQuoteFinancials(addOnMapped.quote, ws.events, ['evt-reception'], 100);
  assert.equal(addOnCalc.selectedAddOnsPreTax, 2000);
  assert.equal(addOnCalc.preTaxTotal, 7000);

  // 2. Conditional overtime ($2,000 8-hr package + $250/hr overtime => $2,000, NOT $2,250)
  const overtimeMapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-overtime',
        draftQuote: {
          vendorName: 'Lens Studio',
          category: 'photographer',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'included',
          gratuityStatus: 'included',
          photographerDetails: { hoursIncluded: 8, extraHourRate: 250 },
          lineItems: [
            {
              label: '8-hour wedding coverage',
              pricingType: 'flat',
              amount: 2000,
              hours: 8,
              sourceExcerpt: '8-hour coverage $2,000',
            },
            {
              label: 'Overtime hours',
              pricingType: 'per_hour',
              amount: 250,
              chargeType: 'conditional',
              sourceExcerpt: 'Additional overtime hours $250/hr',
            },
          ],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Photo quote' }
  );
  const overtimeCalc = calculateQuoteFinancials(overtimeMapped.quote, ws.events, []);
  assert.equal(overtimeCalc.preTaxTotal, 2000);

  // 3. Confirmed extra fees included in whole-subtotal percentage bases ($1,000 + $500 confirmed + 10% = $1,650)
  const pctMapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-pct',
        draftQuote: {
          vendorName: 'Hall Co',
          category: 'venue',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'included',
          gratuityStatus: 'included',
          lineItems: [
            {
              label: 'Hall package',
              pricingType: 'flat',
              amount: 1000,
              sourceExcerpt: 'Hall package $1,000',
            },
            {
              label: 'Setup fee',
              pricingType: 'unknown',
              amount: null,
              chargeType: 'mandatory',
              sourceExcerpt: 'Setup fee TBD',
            },
            {
              label: 'Service surcharge',
              pricingType: 'percentage',
              amount: 10,
              percentageRate: 10,
              percentageBasis: 'entire_subtotal',
              sourceExcerpt: '10% service surcharge on total',
            },
          ],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Hall quote' }
  );
  pctMapped.quote.unconfirmedFees[0].status = 'confirmed_amount';
  pctMapped.quote.unconfirmedFees[0].confirmedAmount = 500;
  const pctCalc = calculateQuoteFinancials(pctMapped.quote, ws.events, []);
  assert.equal(pctCalc.preTaxTotal, 1650); // $1,000 + $500 + 10% of $1,500 ($150)

  // 4. Duplicate service-charge percentage line item matching gratuityPercent counts once in gratuityAmount, not preTaxTotal
  const dupServiceQuote = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-dup-gratuity',
        draftQuote: {
          vendorName: 'Saffron Kitchen Catering',
          category: 'catering',
          events: ['Wedding'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'excluded',
          taxPercent: 13,
          gratuityStatus: 'excluded',
          gratuityPercent: 15,
          gratuityBasis: 'entire_subtotal',
          lineItems: [
            {
              label: 'Wedding buffet',
              pricingType: 'per_person',
              amount: 42,
              minGuests: 120,
              sourceExcerpt: 'Wedding buffet is $42/person',
            },
            {
              label: 'Delivery fee',
              pricingType: 'flat',
              amount: 350,
              sourceExcerpt: 'flat $350 delivery',
            },
            {
              label: 'service charge',
              pricingType: 'percentage',
              amount: 15,
              percentageRate: 15,
              percentageBasis: 'entire_subtotal',
              sourceExcerpt: '15% service charge',
            },
          ],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Catering quote' }
  );
  const dupCalc = calculateQuoteFinancials(dupServiceQuote.quote, ws.events, [], 130);
  assert.equal(dupCalc.preTaxTotal, 5810);
  assert.equal(dupCalc.gratuityAmount, 871.5);
});

test('UAT Multi-package venue parity, package-specific inclusions, and approval/booking gates', () => {
  const ws = createDemoWorkspace();
  const mapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-multi-pkg',
        draftQuote: {
          vendorName: 'Palace Banquet Hall',
          category: 'venue',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'excluded',
          taxPercent: 13,
          gratuityStatus: 'excluded',
          gratuityPercent: 10,
          gratuityBasis: 'entire_subtotal',
          selectedPackageId: null,
          packages: [
            {
              id: 'royal-package',
              name: 'Royal Package',
              pricingType: 'per_person',
              amount: 55,
              minGuests: 150,
              isFoodItem: true,
              inclusions: [
                { name: 'Appetizers', quantity: 4, unit: 'appetizers' },
                { name: 'Main dishes', quantity: 3, unit: 'main dishes' },
              ],
              sourceExcerpt: 'Royal Package $55/person min 150',
            },
            {
              id: 'imperial-package',
              name: 'Imperial Package',
              pricingType: 'per_person',
              amount: 65,
              minGuests: 100,
              isFoodItem: true,
              inclusions: [
                { name: 'Appetizers', quantity: 6, unit: 'appetizers' },
                { name: 'Deluxe dessert table' },
              ],
              sourceExcerpt: 'Imperial Package $65/person min 100',
            },
          ],
          lineItems: [
            {
              label: 'Extra guest pricing',
              pricingType: 'per_person',
              amount: 55,
              chargeType: 'conditional',
              sourceExcerpt: 'Extra guests $55/person',
            },
          ],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Multi-package brochure' }
  );

  // Unselected: cannot approve, packages NOT summed
  const unselectedCalc = calculateQuoteFinancials(mapped.quote, ws.events, [], 175);
  assert.equal(unselectedCalc.unresolvedPackageSelection, true);
  assert.equal(unselectedCalc.canApprove, false);
  assert.equal(unselectedCalc.preTaxTotal, 0);

  // Select Royal: $9,625 pre-tax, $11,963.88 all-in (exact parity with backend), Royal inclusions shown
  const royalQuote: Quote = { ...mapped.quote, selectedPackageId: 'royal-package' };
  const royalCalc = calculateQuoteFinancials(royalQuote, ws.events, [], 175);
  assert.equal(royalCalc.unresolvedPackageSelection, false);
  assert.equal(royalCalc.canApprove, true);
  assert.equal(royalCalc.preTaxTotal, 9625);
  assert.equal(royalCalc.gratuityAmount, 962.5);
  assert.equal(royalCalc.taxAmount, 1376.38);
  assert.equal(royalCalc.estimatedAllInTotal, 11963.88);
  assert.deepEqual(getEffectiveQuoteInclusions(royalQuote), ['4 Appetizers', '3 Main dishes']);

  // Switch to Imperial: $11,375 pre-tax, Imperial inclusions shown, Royal still preserved in packages[]
  const imperialQuote: Quote = { ...mapped.quote, selectedPackageId: 'imperial-package' };
  const imperialCalc = calculateQuoteFinancials(imperialQuote, ws.events, [], 175);
  assert.equal(imperialCalc.preTaxTotal, 11375);
  assert.equal(imperialQuote.packages?.length, 2);
  assert.deepEqual(getEffectiveQuoteInclusions(imperialQuote), [
    '6 Appetizers',
    'Deluxe dessert table',
  ]);
});

test('UAT Photography conditional overtime ($900 + $250/hr), unknown tax booking gate, inclusion hygiene & deliveryTerms', () => {
  const ws = createDemoWorkspace();
  const mapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-hsr-photo',
        draftQuote: {
          vendorName: null,
          category: 'photographer',
          events: ['Wedding'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'unknown',
          gratuityStatus: 'unknown',
          lineItems: [
            {
              label: 'Photography package (5 hours)',
              pricingType: 'flat',
              amount: 900,
              chargeType: 'mandatory',
              sourceExcerpt: '$900 package includes 5 hours',
            },
            {
              label: 'Additional hourly coverage',
              pricingType: 'per_hour',
              amount: 250,
              hours: 1,
              chargeType: 'conditional',
              sourceExcerpt: '$250/hour for additional hours',
            },
          ],
          inclusions: [
            { name: '2 photographers', quantity: 2 },
            { name: 'Second photographer', quantity: 5, unit: 'hours' },
            { name: 'Online gallery (photography_coverage)', unit: 'deliverables' },
          ],
          deliveryTerms: ['Sneak peeks in 48 hours', 'Online gallery delivered in 6-8 weeks'],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Instagram DM', rawText: 'Photo quote' }
  );

  // 1. Conditional overtime defaults to 0 extra hours ($900 subtotal, NOT $1,150)
  const calc = calculateQuoteFinancials(mapped.quote, ws.events, []);
  assert.equal(calc.preTaxTotal, 900);
  assert.equal(mapped.quote.taxHandling, 'unspecified');
  assert.equal(calc.taxNotStated, true);
  assert.equal(calc.taxStatusLabel, 'Tax not stated — excluded from estimate.');
  // Allowed for projected budget approval, clearly labeled incomplete, BLOCKED from booking!
  assert.equal(calc.canApprove, true);
  assert.equal(calc.isEstimateComplete, false);

  const vendorWithUnknownTax: Vendor = {
    id: 'v-photo-unknown-tax',
    name: 'HSR Photography',
    category: 'photography',
    eventIds: [],
    location: '',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Quoted',
    isPreferred: true,
    notes: '',
    quotes: [{ ...mapped.quote, approvalState: 'approved' }],
    activeQuoteId: mapped.quote.id,
  };
  const eligibility = getVendorBookingEligibility(vendorWithUnknownTax, ws.events);
  assert.equal(eligibility.canBook, false);
  assert.ok(eligibility.blockingReasons.some((r) => /confirm tax handling before booking/i.test(r)));

  // 2. Inclusion hygiene & deliveryTerms
  assert.equal(formatStructuredInclusion({ name: '2 photographers', quantity: 2 }), '2 photographers');
  assert.equal(
    formatStructuredInclusion({ name: 'Second photographer', quantity: 5, unit: 'hours' }),
    'Second photographer (5 hours coverage)'
  );
  assert.equal(
    formatStructuredInclusion({ name: 'Second photographer', quantity: 1, unit: 'photographer', durationHours: 5 }),
    'Second photographer (5 hours coverage)'
  );
  assert.equal(
    formatStructuredInclusion({ name: 'Online gallery (photography_coverage)', unit: 'deliverables' }),
    'Online gallery'
  );
  assert.deepEqual(getEffectiveQuoteDeliveryTerms(mapped.quote), [
    'Sneak peeks in 48 hours',
    'Online gallery delivered in 6-8 weeks',
  ]);
});

test('UAT Legacy saved quotes with known calculation bugs are flagged and blocked from booking, while manual edits preserve history & booked totals', () => {
  const ws = createDemoWorkspace();
  const legacyBuggyQuote = makeCleanQuote({
    id: 'q-legacy-buggy',
    legacyReviewAcknowledged: false,
    taxHandling: 'tax_exempt',
    sourceText: 'Royal Package $55/person min 150. Imperial Package $65/person min 100.',
    lineItems: [
      { id: 'l1', label: 'Royal Package', pricingModel: 'per_person', unitPrice: 55, minGuests: 150 },
      { id: 'l2', label: 'Imperial Package', pricingModel: 'per_person', unitPrice: 65, minGuests: 100 },
    ],
  });

  const legacyReasons = detectLegacyQuoteReviewReasons(legacyBuggyQuote);
  assert.ok(legacyReasons.length >= 2); // Summed packages + unstated tax_exempt

  const legacyVendor: Vendor = {
    id: 'v-legacy-1',
    name: 'Legacy Venue',
    category: 'venue',
    eventIds: [ws.events[0].id],
    location: 'GTA',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Quoted',
    isPreferred: false,
    notes: '',
    quotes: [legacyBuggyQuote],
    activeQuoteId: legacyBuggyQuote.id,
  };
  const legacyEligibility = getVendorBookingEligibility(legacyVendor, ws.events);
  assert.equal(legacyEligibility.canBook, false);
  assert.ok(legacyEligibility.blockingReasons.some((r) => /re-review/i.test(r)));

  // Manual edit of an approved quote preserves prior version, adds QuoteRevisionRecord, and never alters bookedContractTotal
  const bookedVendor: Vendor = {
    ...legacyVendor,
    id: 'v-booked-edit',
    status: 'Booked',
    bookedContractTotal: 15000,
    quotes: [makeCleanQuote({ id: 'q-v1', legacyReviewAcknowledged: true })],
    activeQuoteId: 'q-v1',
  };
  const wsWithBooked = { ...ws, vendors: [bookedVendor, ...ws.vendors] };
  const editedQuote: Quote = {
    ...bookedVendor.quotes[0],
    lineItems: [{ id: 'li-1', label: 'Updated package', pricingModel: 'flat', unitPrice: 12000 }],
  };
  const approvedRes = applyApproveQuote(
    wsWithBooked,
    bookedVendor.id,
    null,
    editedQuote,
    bookedVendor.id,
    'Corrected line item after phone call'
  );
  const updatedVendor = approvedRes.workspace.vendors.find((v) => v.id === bookedVendor.id)!;
  assert.equal(updatedVendor.quotes.length, 2); // Prior approved version preserved
  assert.equal(updatedVendor.bookedContractTotal, 15000); // Booked total untouched
  const activeAfterEdit = updatedVendor.quotes.find((q) => q.id === updatedVendor.activeQuoteId)!;
  assert.equal(activeAfterEdit.revisions?.length, 1);
  assert.equal(activeAfterEdit.revisions?.[0].summary, 'Corrected line item after phone call');
});

test('Codex P1/P2 fixes: package unknown fees, unknown package base price, package fee parameters, and package tax override', () => {
  const ws = createDemoWorkspace();
  const mapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-codex-pkg',
        draftQuote: {
          vendorName: 'Emerald Hall',
          category: 'venue',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'excluded',
          taxPercent: 13,
          gratuityStatus: 'included',
          selectedPackageId: null,
          packages: [
            {
              id: 'pkg-tbd-fee',
              name: 'Standard Package',
              pricingType: 'flat',
              amount: 1000,
              taxStatus: 'unknown',
              fees: [
                {
                  label: 'Mandatory setup fee',
                  pricingType: 'unknown',
                  amount: null,
                  chargeType: 'mandatory',
                  sourceExcerpt: 'Setup fee TBD',
                },
                {
                  label: 'Lighting technician',
                  pricingType: 'per_hour',
                  amount: 100,
                  hours: 4,
                  chargeType: 'mandatory',
                  sourceExcerpt: '4 hours at $100/hr',
                },
                {
                  label: 'Admin surcharge',
                  pricingType: 'percentage',
                  amount: 10,
                  percentageRate: 10,
                  percentageBasis: 'entire_subtotal',
                  chargeType: 'mandatory',
                  sourceExcerpt: '10% admin surcharge on subtotal',
                },
              ],
              sourceExcerpt: 'Standard Package $1,000',
            },
            {
              id: 'pkg-unknown-price',
              name: 'Custom Luxury Package',
              pricingType: 'unknown',
              amount: null,
              sourceExcerpt: 'Custom Luxury Package pricing on request',
            },
          ],
          lineItems: [],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Package brochure' }
  );

  // 1. Selecting Standard Package preserves mandatory TBD fee (blocks approval), preserves 4h*$100=$400 + 10%=$140 -> $1,540
  const stdQuote: Quote = { ...mapped.quote, selectedPackageId: 'pkg-tbd-fee' };
  const stdCalc = calculateQuoteFinancials(stdQuote, ws.events, []);
  assert.equal(stdCalc.unresolvedMandatoryFeesCount, 1);
  assert.equal(stdCalc.canApprove, false);
  assert.equal(stdCalc.preTaxTotal, 1540); // $1,000 + $400 + 10% of $1,400 ($140)
  assert.equal(stdCalc.taxNotStated, true); // package-level taxStatus: 'unknown'

  // Updating selected package tax override clears taxNotStated
  const taxResolvedQuote: Quote = {
    ...stdQuote,
    taxHandling: 'excluded_plus_hst',
    packages: stdQuote.packages?.map((p) =>
      p.id === 'pkg-tbd-fee' ? { ...p, taxHandling: 'excluded_plus_hst' } : p
    ),
  };
  const taxResolvedCalc = calculateQuoteFinancials(taxResolvedQuote, ws.events, []);
  assert.equal(taxResolvedCalc.taxNotStated, false);
  assert.equal(taxResolvedCalc.taxRate, 0.13);

  // 2. Selecting Custom Luxury Package preserves unknown price (NOT $0 complete/approvable)
  const unkQuote: Quote = { ...mapped.quote, selectedPackageId: 'pkg-unknown-price' };
  const unkCalc = calculateQuoteFinancials(unkQuote, ws.events, []);
  assert.equal(unkCalc.unresolvedPackagePrice, true);
  assert.equal(unkCalc.canApprove, false);
  assert.equal(unkCalc.isEstimateComplete, false);
  assert.equal(unkCalc.unresolvedMandatoryFeesCount, 0); // Standard Package's TBD fee does not bleed into Custom Luxury
});

test('UAT HSR Photography: "Additional Hourly Pricing: $250/hr" defaults to $900 and BookingModal schedule uses explicit August 13, 2027 date', () => {
  const ws = createDemoWorkspace();
  const mapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-hsr-real',
        draftQuote: {
          vendorName: 'HSR Photography',
          category: 'photographer',
          events: ['Engagement'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'unknown',
          gratuityStatus: 'unknown',
          lineItems: [
            {
              label: 'Photography Package',
              pricingType: 'flat',
              amount: 900,
              chargeType: 'mandatory',
              sourceExcerpt: '$900 package',
            },
            {
              label: 'Additional Hourly Pricing',
              pricingType: 'per_hour',
              amount: 250,
              chargeType: 'conditional',
              sourceExcerpt: 'Additional Hourly Pricing: $250/hr',
            },
          ],
          inclusions: [{ name: 'Wedding coverage', durationHours: 5 }],
          paymentTerms: {
            depositAmount: 200,
            methodRule: 'etransfer',
            scheduleNotes: '$200 deposit due upon signing, $700 balance due August 13, 2027',
            milestones: [
              { label: 'Deposit', amount: 200, relativeDeadlineText: 'Due upon signing' },
              { label: 'Remaining balance', amount: 700, dueDate: 'August 13, 2027' },
            ],
          },
          openQuestions: [],
        },
      },
    },
    { sourceType: 'screenshot', sourceChannel: 'Screenshot', rawText: 'HSR Photography screenshot' }
  );

  // Conditional "Additional Hourly Pricing: $250/hr" defaults to 0 hrs -> $900 subtotal
  const calc = calculateQuoteFinancials(mapped.quote, ws.events, []);
  assert.equal(calc.preTaxTotal, 900);
  const overtime = calc.lineItemBreakdowns.find((row) => row.id === mapped.quote.lineItems[1].id);
  assert.equal(overtime?.conditionalOvertime, true);
  assert.equal(overtime?.billableHours, 0);

  // Explicit date parsing + Booking schedule propagation (NEVER July 14, 2027 or hardcoded dates)
  assert.equal(normalizeIsoDate('August 13, 2027'), '2027-08-13');
  const schedule = deriveBookingScheduleDefaults(mapped.quote, ws.events, [ws.events[0].id], 900);
  assert.equal(schedule.depositAmount, 200);
  assert.equal(schedule.depositHasKnownDate, false);
  assert.equal(schedule.depositRelativeLabel, 'Due upon signing');
  assert.equal(schedule.balanceHasKnownDate, true);
  assert.equal(schedule.balanceDueDate, '2027-08-13');

  // Reconciles $200 + $700 = $900 and defaults to unpaid
  const milestones = buildBookingMilestones({
    contractTotal: 900,
    depositAmount: schedule.depositAmount,
    depositHasKnownDate: schedule.depositHasKnownDate,
    depositDate: schedule.depositDate,
    depositRelativeLabel: schedule.depositRelativeLabel,
    depositPayer: 'Meera & Kabir',
    coupleNames: 'Meera & Kabir',
    balanceHasKnownDate: schedule.balanceHasKnownDate,
    balanceDueDate: schedule.balanceDueDate,
    balanceRelativeLabel: schedule.balanceRelativeLabel,
    balancePayer: 'Unassigned',
  });
  assert.equal(milestones.length, 2);
  assert.equal(milestones[0].amount + milestones[1].amount, 900);
  assert.notEqual(milestones[0].status, 'Paid');
  assert.equal(milestones[1].dueDate, '2027-08-13');

  // Quote with no stated dates leaves both deadlines unresolved (no hardcoded 2026-11-24 or 2027-07-15)
  const noDatesSchedule = deriveBookingScheduleDefaults(
    makeCleanQuote({ paymentMilestones: [], depositAmount: undefined, depositPercent: undefined }),
    ws.events,
    [ws.events[0].id],
    1000
  );
  assert.equal(noDatesSchedule.depositHasKnownDate, false);
  assert.equal(noDatesSchedule.depositDate, '');
  assert.equal(noDatesSchedule.balanceHasKnownDate, false);
  assert.equal(noDatesSchedule.balanceDueDate, '');
});

test('Codex final 3 findings: unknown tax rate on plus-tax quotes, selected percentage add-on unresolved basis blocker, and package-specific deposits', () => {
  const ws = createDemoWorkspace();

  // 1. USD $1,000 "plus tax" without rate must NOT default to 13% ($1,130), must be incomplete & block booking
  const plusTaxMapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-usd-plus-tax',
        draftQuote: {
          vendorName: 'US Studio',
          category: 'photographer',
          events: ['Wedding'],
          quoteKind: 'initial',
          currency: 'USD',
          taxStatus: 'excluded',
          taxPercent: null,
          gratuityStatus: 'included',
          lineItems: [
            {
              label: 'Photography package',
              pricingType: 'flat',
              amount: 1000,
              chargeType: 'mandatory',
              sourceExcerpt: 'USD $1,000 plus tax',
            },
          ],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'USD $1,000 plus tax' }
  );

  assert.equal(plusTaxMapped.quote.taxPercent, null);
  const plusTaxCalc = calculateQuoteFinancials(plusTaxMapped.quote, ws.events, []);
  assert.equal(plusTaxCalc.taxRateUnresolved, true);
  assert.equal(plusTaxCalc.taxAmount, 0);
  assert.equal(plusTaxCalc.estimatedAllInTotal, 1000); // NOT 1130
  assert.equal(plusTaxCalc.canApprove, true); // Allows incomplete projected estimate
  assert.equal(plusTaxCalc.isEstimateComplete, false);

  const plusTaxVendor: Vendor = {
    id: 'v-usd-plus-tax',
    name: 'US Studio',
    category: 'photography',
    eventIds: [],
    location: '',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Quoted',
    isPreferred: true,
    notes: '',
    quotes: [{ ...plusTaxMapped.quote, approvalState: 'approved' }],
    activeQuoteId: plusTaxMapped.quote.id,
  };
  const plusTaxElig = getVendorBookingEligibility(plusTaxVendor, ws.events);
  assert.equal(plusTaxElig.canBook, false);
  assert.ok(plusTaxElig.blockingReasons.some((r) => /tax percentage/i.test(r)));

  // 2. Percentage add-on with unknown basis: nonblocking when unselected, blocks approval & booking when selected
  const addOnQuote = makeCleanQuote({
    id: 'q-pct-addon',
    legacyReviewAcknowledged: true,
    taxHandling: 'included',
    lineItems: [{ id: 'li-1', label: 'Base package', pricingModel: 'flat', unitPrice: 1000 }],
    addOns: [
      {
        id: 'ao-pct',
        label: 'Optional 10% rush fee',
        description: '10% rush processing',
        pricePreTax: 10,
        pricingModel: 'percentage',
        percentageBasis: 'unknown',
        selected: false,
      },
    ],
  });
  const unselectedAddOnCalc = calculateQuoteFinancials(addOnQuote, ws.events, []);
  assert.equal(unselectedAddOnCalc.unresolvedPercentageCount, 0);
  assert.equal(unselectedAddOnCalc.canApprove, true);

  const selectedAddOnQuote: Quote = {
    ...addOnQuote,
    addOns: addOnQuote.addOns.map((a) => ({ ...a, selected: true })),
  };
  const selectedAddOnCalc = calculateQuoteFinancials(selectedAddOnQuote, ws.events, []);
  assert.equal(selectedAddOnCalc.unresolvedPercentageCount, 1);
  assert.equal(selectedAddOnCalc.canApprove, false);
  assert.equal(selectedAddOnCalc.isEstimateComplete, false);

  const addOnVendor: Vendor = {
    ...plusTaxVendor,
    id: 'v-pct-addon',
    quotes: [selectedAddOnQuote],
    activeQuoteId: selectedAddOnQuote.id,
  };
  assert.equal(getVendorBookingEligibility(addOnVendor, ws.events).canBook, false);

  // 3. Package-specific depositAmount / depositPercent prioritized over quote-level defaults
  const pkgDepositMapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-pkg-deposit',
        draftQuote: {
          vendorName: 'Crown Hall',
          category: 'venue',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'included',
          gratuityStatus: 'included',
          selectedPackageId: 'pkg-50pct',
          packages: [
            {
              id: 'pkg-50pct',
              name: 'Gold Package',
              pricingType: 'flat',
              amount: 1000,
              paymentTerms: { depositPercent: 50, methodRule: 'etransfer' },
              sourceExcerpt: 'Gold Package $1,000, 50% deposit',
            },
            {
              id: 'pkg-fixed',
              name: 'Silver Package',
              pricingType: 'flat',
              amount: 1000,
              paymentTerms: { depositAmount: 350, methodRule: 'etransfer' },
              sourceExcerpt: 'Silver Package $1,000, $350 deposit',
            },
          ],
          lineItems: [],
          paymentTerms: { depositAmount: 100, methodRule: 'etransfer' },
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Package deposits' }
  );

  const goldSchedule = deriveBookingScheduleDefaults(pkgDepositMapped.quote, ws.events, [], 1000);
  assert.equal(goldSchedule.depositAmount, 500); // 50% of $1,000 (overrides quote-level $100)

  const silverSchedule = deriveBookingScheduleDefaults(
    { ...pkgDepositMapped.quote, selectedPackageId: 'pkg-fixed' },
    ws.events,
    [],
    1000
  );
  assert.equal(silverSchedule.depositAmount, 350); // $350 fixed (overrides quote-level $100)
});

test('Codex 4 findings + combined rules: null package gratuity, conflicting pricing models, order-independent percentage add-ons, and whole-subtotal gratuity parity', () => {
  const ws = createDemoWorkspace();

  // 1. Explicit null package gratuity under quote-wide 15% default must remain unresolved and block approval & booking
  const nullGratMapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-null-pkg-grat',
        draftQuote: {
          vendorName: 'Royal Estate',
          category: 'venue',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'included',
          gratuityStatus: 'excluded',
          gratuityPercent: 15,
          gratuityBasis: 'entire_subtotal',
          selectedPackageId: 'pkg-tbd-grat',
          packages: [
            {
              id: 'pkg-tbd-grat',
              name: 'Royal Package',
              pricingType: 'flat',
              amount: 1000,
              gratuityStatus: 'excluded',
              gratuityPercent: null,
              sourceExcerpt: 'Royal Package $1,000 plus gratuity',
            },
            {
              id: 'pkg-classic',
              name: 'Classic Package',
              pricingType: 'flat',
              amount: 1200,
              sourceExcerpt: 'Classic Package $1,200',
            },
          ],
          lineItems: [],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Royal Package quote' }
  );

  assert.equal(nullGratMapped.quote.packages?.[0].gratuityPercent, null);
  const nullGratCalc = calculateQuoteFinancials(nullGratMapped.quote, ws.events, []);
  assert.equal(nullGratCalc.gratuityUnresolved, true);
  assert.equal(nullGratCalc.canApprove, false);
  assert.equal(nullGratCalc.isEstimateComplete, false);

  // 2. Conflicting price options with different pricing models (flat $1,000 vs per_person $20 @ 100 guests -> $2,000)
  const conflictModelMapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-conflict-model',
        draftQuote: {
          vendorName: 'Catering Co',
          category: 'catering',
          events: ['Reception'],
          quoteKind: 'revision',
          currency: 'CAD',
          taxStatus: 'included',
          gratuityStatus: 'included',
          lineItems: [
            {
              label: 'Buffet service',
              pricingType: 'flat',
              amount: 1000,
              chargeType: 'mandatory',
              conflictingOptions: [
                {
                  sourceLabel: 'PDF contract',
                  pricingType: 'per_person',
                  amount: 20,
                  sourceExcerpt: '$20/person in PDF contract',
                },
              ],
              sourceExcerpt: '$1,000 flat in DM',
            },
          ],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Conflict quote' }
  );

  const conflict = conflictModelMapped.quote.conflicts[0];
  assert.equal(conflict.options.length, 2);
  const perPersonOpt = conflict.options.find((o) => o.sourceLabel === 'PDF contract')!;
  assert.equal(perPersonOpt.pricingModel, 'per_person');

  const resolvedConflictQuote: Quote = {
    ...conflictModelMapped.quote,
    conflicts: conflictModelMapped.quote.conflicts.map((c) => ({
      ...c,
      resolvedOptionId: perPersonOpt.id,
    })),
  };
  const resolvedConflictCalc = calculateQuoteFinancials(resolvedConflictQuote, ws.events, [], 100);
  assert.equal(resolvedConflictCalc.preTaxTotal, 2000); // 100 * $20, NOT $20!
  assert.equal(resolvedConflictCalc.canApprove, true);

  // 3. Order-independent percentage add-ons + mandatory percentage fee + whole-subtotal gratuity combined
  const baseWithPctFirst = makeCleanQuote({
    id: 'q-order-1',
    legacyReviewAcknowledged: true,
    taxHandling: 'included',
    gratuityStatus: 'excluded',
    gratuityPercent: 15,
    gratuityBasis: 'entire_subtotal',
    lineItems: [
      { id: 'li-1', label: 'Dinner package', pricingModel: 'flat', unitPrice: 1000 },
      {
        id: 'li-2',
        label: 'Administrative fee',
        pricingModel: 'percentage',
        unitPrice: 10,
        percentageBasis: 'entire_subtotal',
      },
    ],
    addOns: [
      {
        id: 'ao-pct',
        label: '10% coordination surcharge',
        description: '10% of entire subtotal',
        pricePreTax: 10,
        pricingModel: 'percentage',
        percentageBasis: 'entire_subtotal',
        selected: true,
      },
      {
        id: 'ao-flat',
        label: 'Late-night dessert station',
        description: 'Flat $500',
        pricePreTax: 500,
        pricingModel: 'flat',
        selected: true,
      },
    ],
  });

  const baseWithFlatFirst: Quote = {
    ...baseWithPctFirst,
    addOns: [...baseWithPctFirst.addOns].reverse(),
  };

  const calcPctFirst = calculateQuoteFinancials(baseWithPctFirst, ws.events, []);
  const calcFlatFirst = calculateQuoteFinancials(baseWithFlatFirst, ws.events, []);

  // Both orders must yield identical pre-tax & all-in totals:
  // Non-pct base: $1,000 + $500 = $1,500; 10% add-on = $150; 10% admin fee = $150 -> preTax = $1,800; 15% gratuity = $270 -> all-in = $2,070
  assert.equal(calcPctFirst.preTaxTotal, 1800);
  assert.equal(calcFlatFirst.preTaxTotal, 1800);
  assert.equal(calcPctFirst.gratuityAmount, 270);
  assert.equal(calcFlatFirst.gratuityAmount, 270);
  assert.equal(calcPctFirst.estimatedAllInTotal, 2070);
  assert.equal(calcFlatFirst.estimatedAllInTotal, 2070);

  // Exact backend parity check on $1,000 + 10% admin fee + 15% whole-subtotal gratuity (no add-ons) = $1,265
  const noAddOnQuote: Quote = { ...baseWithPctFirst, addOns: [] };
  const noAddOnCalc = calculateQuoteFinancials(noAddOnQuote, ws.events, []);
  assert.equal(noAddOnCalc.preTaxTotal, 1100);
  assert.equal(noAddOnCalc.gratuityAmount, 165);
  assert.equal(noAddOnCalc.estimatedAllInTotal, 1265);
});

test('Issue #3: calculateVendorComparison computes CAD 500 break-even bartender fee at 160 guests without mutating event', () => {
  const ws = createDemoWorkspace();
  const evt = ws.events.find((e) => e.id === ws.events[0].id)!;
  const originalGuestCount = evt.guestCount;

  const juniperVenue: Vendor = {
    id: 'v-juniper-be',
    name: 'Juniper Hall',
    category: 'venue',
    eventIds: [evt.id],
    location: 'Mississauga, ON',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Quoted',
    isPreferred: false,
    notes: '',
    quotes: [
      makeCleanQuote({
        id: 'q-juniper-be',
        legacyReviewAcknowledged: true,
        taxHandling: 'tax_exempt',
        minGuests: 120,
        maxCapacity: 200,
        lineItems: [
          {
            id: 'li-jun-1',
            label: 'Reception package',
            pricingModel: 'per_person',
            unitPrice: 100,
            minGuests: 120,
          },
          {
            id: 'li-jun-av',
            label: 'AV fee',
            pricingModel: 'flat',
            unitPrice: 300,
          },
        ],
        unconfirmedFees: [
          {
            id: 'uf-jun-bartender',
            label: 'Bartender staffing',
            description: 'Bartender staffing TBD',
            mandatory: true,
            status: 'unconfirmed',
          },
        ],
      }),
    ],
    activeQuoteId: 'q-juniper-be',
  };

  const mapleVenue: Vendor = {
    ...juniperVenue,
    id: 'v-maple-be',
    name: 'Maple Pavilion',
    quotes: [
      makeCleanQuote({
        id: 'q-maple-be',
        legacyReviewAcknowledged: true,
        taxHandling: 'tax_exempt',
        minGuests: 120,
        maxCapacity: 150,
        lineItems: [
          {
            id: 'li-map-1',
            label: 'Reception package',
            pricingModel: 'per_person',
            unitPrice: 105,
            minGuests: 120,
          },
        ],
        unconfirmedFees: [],
      }),
    ],
    activeQuoteId: 'q-maple-be',
  };

  // At 160 guests: Juniper = $16,300 (excl. unconfirmed bartender), Maple = $16,800 (over 150 cap).
  // Compare within-capacity at 150 guests: Juniper = $15,300, Maple = $15,750 -> $450 diff;
  // With Maple maxCapacity 200 at 160 guests: Juniper = $16,300, Maple = $16,800 -> exact $500 break-even!
  mapleVenue.quotes[0].maxCapacity = 200;
  const comp = calculateVendorComparison([juniperVenue, mapleVenue], ws.events, 160);
  assert.equal(comp.lowestKnownVendorId, 'v-juniper-be');
  assert.ok(comp.breakEvenNote?.includes('$500'));
  assert.ok(comp.breakEvenNote?.includes('Bartender staffing'));
  assert.equal(evt.guestCount, originalGuestCount); // Event guest count unchanged

  // Capacity exceeded flagged when hypothetical guests > maxCapacity
  mapleVenue.quotes[0].maxCapacity = 150;
  const capComp = calculateVendorComparison([juniperVenue, mapleVenue], ws.events, 160);
  const mapleEntry = capComp.entries.find((e) => e.vendor.id === 'v-maple-be')!;
  assert.equal(mapleEntry.calc.capacityExceeded, true);
});

test('direct approval and booking enforce package, cost, conflict, currency, and source blockers', () => {
  const workspace = createDemoWorkspace();
  const vendor = workspace.vendors.find((v) => v.id === 'ven-versailles')!;
  const cases: Array<{ reason: RegExp; overrides: Partial<Quote> }> = [
    { reason: /currency/i, overrides: { currency: 'UNKNOWN' } },
    {
      reason: /mandatory.*fee/i,
      overrides: {
        unconfirmedFees: [
          { id: 'unknown-av', label: 'AV fee', description: 'TBD', mandatory: true, status: 'unconfirmed' },
        ],
      },
    },
    {
      reason: /package option/i,
      overrides: {
        packages: [
          { id: 'mini', name: 'Mini', pricingModel: 'flat', unitPrice: 8000, inclusions: [] },
          { id: 'full', name: 'Full', pricingModel: 'flat', unitPrice: 10000, inclusions: [] },
        ],
      },
    },
    {
      reason: /conflicting price/i,
      overrides: {
        conflicts: [{
          id: 'conf-base', fieldLabel: 'Base price', description: 'Conflicting quotes',
          targetLineItemId: 'li-test-1',
          options: [
            { id: 'one', label: 'Email price', sourceLabel: 'Email', amount: 9000 },
            { id: 'two', label: 'Contract price', sourceLabel: 'Contract', amount: 10000 },
          ],
        }],
      },
    },
    {
      reason: /mandatory gratuity/i,
      overrides: { gratuityStatus: 'excluded', gratuityPercent: null },
    },
    {
      reason: /calculation basis/i,
      overrides: {
        lineItems: [{
          id: 'fee-1', label: 'Admin charge', pricingModel: 'percentage', unitPrice: 5,
          percentageBasis: 'unknown',
        }],
      },
    },
    {
      reason: /source evidence/i,
      overrides: {
        sourceWarnings: ['The line-item excerpt could not be located in the source.'],
        sourceWarningsAcknowledged: false,
      },
    },
  ];

  for (const { reason, overrides } of cases) {
    const quote = makeCleanQuote(overrides);
    const approval = applyApproveQuote(workspace, vendor.id, null, quote, vendor.id);
    assert.equal(approval.approved, false, reason.toString());
    assert.equal(approval.workspace, workspace);
    assert.ok(approval.blockingReasons.some((item) => reason.test(item)), reason.toString());

    const draft = applySaveDraftQuote(workspace, vendor.id, null, quote, vendor.id).workspace;
    assert.equal(draft.vendors.find((item) => item.id === vendor.id)!.draftQuote?.approvalState, 'draft');
    assert.equal(calculateWorkspaceFinancials(draft).projectedSpend, calculateWorkspaceFinancials(workspace).projectedSpend);

    const staleWorkspace = {
      ...workspace,
      vendors: workspace.vendors.map((item) =>
        item.id === vendor.id ? { ...item, quotes: [quote], activeQuoteId: quote.id } : item
      ),
    };
    const booking = applyConfirmBooking(staleWorkspace, {
      vendorId: vendor.id,
      contractTotal: 11300,
      milestones: [{
        label: 'Balance', status: 'Date TBD', amount: 11300, dueDate: null, reminderEnabled: false,
      }],
    });
    assert.equal(booking.booked, false, reason.toString());
    assert.equal(booking.workspace, staleWorkspace);
    assert.ok(booking.blockingReasons.some((item) => reason.test(item)), reason.toString());
  }
});

test('approving one quote cannot discard a different pending draft', () => {
  const workspace = createDemoWorkspace();
  const vendor = workspace.vendors.find((v) => v.id === 'ven-versailles')!;
  const pending = makeCleanQuote({ id: 'resume-this-draft' });
  const staged = applySaveDraftQuote(workspace, vendor.id, null, pending, vendor.id).workspace;

  const rejected = applyApproveQuote(staged, vendor.id, null, makeCleanQuote(), vendor.id);
  assert.equal(rejected.approved, false);
  assert.equal(rejected.workspace, staged);
  assert.match(rejected.blockingReasons[0], /pending draft/i);

  const approved = applyApproveQuote(staged, vendor.id, null, pending, vendor.id);
  assert.equal(approved.approved, true);
  assert.equal(approved.workspace.vendors.find((item) => item.id === vendor.id)!.activeQuoteId, pending.id);
});

test('booking reconciles existing paid milestones and protects the confirmed contract', () => {
  const original = createDemoWorkspace();
  const vendor = original.vendors.find((v) => v.id === 'ven-versailles')!;
  const priorPayment = {
    id: 'prior-deposit',
    vendorId: vendor.id,
    vendorName: vendor.name,
    label: 'Prior deposit',
    amount: 22.33,
    dueDate: '2026-11-24',
    paidDate: '2026-11-24',
    status: 'Paid' as const,
    reminderEnabled: false,
  };
  const ws = {
    ...original,
    payments: [...original.payments.filter((p) => p.vendorId !== vendor.id), priorPayment],
  };
  const inputs = {
    vendorId: vendor.id,
    contractTotal: 100.01,
    milestones: [{
      label: 'Balance', status: 'Upcoming' as const, amount: 77.68, dueDate: '2027-06-01', reminderEnabled: true,
    }],
  };
  const mismatched = applyConfirmBooking(ws, {
    ...inputs, milestones: [{ ...inputs.milestones[0], amount: 77.67 }],
  });
  assert.equal(mismatched.booked, false);
  assert.equal(mismatched.workspace, ws);
  assert.match(mismatched.blockingReasons[0], /add up to the agreed contract total/i);

  const booked = applyConfirmBooking(ws, inputs);
  assert.equal(booked.booked, true);
  const payments = booked.workspace.payments.filter((p) => p.vendorId === vendor.id);
  assert.equal(payments.length, 2);
  assert.deepEqual(payments[0], priorPayment);
  assert.equal(payments[1].status, 'Upcoming');
  assert.equal(payments[1].amount, 77.68);
  assert.equal(booked.workspace.vendors.find((v) => v.id === vendor.id)!.bookedContractTotal, 100.01);

  const repeated = applyConfirmBooking(booked.workspace, inputs);
  assert.equal(repeated.booked, false);
  assert.equal(repeated.workspace, booked.workspace);
});

test('ambiguous v1 overtime stays billable until the couple explicitly reviews the quantity', () => {
  const ws = createDemoWorkspace();
  const vendor = ws.vendors.find((v) => v.id === 'ven-versailles')!;
  const quote = makeCleanQuote({
    legacyReviewAcknowledged: true,
    lineItems: [
      { id: 'base', label: 'Full Collection', pricingModel: 'flat', unitPrice: 3100 },
      { id: 'rate', label: 'Overtime', pricingModel: 'hourly', unitPrice: 275 },
    ],
  });
  const restored = JSON.parse(JSON.stringify(quote)) as Quote;
  const previous = calculateQuoteFinancials(restored, ws.events, vendor.eventIds);
  assert.equal(previous.preTaxTotal, 3375);

  const blocked = applyApproveQuote(ws, vendor.id, null, restored, vendor.id);
  assert.equal(blocked.approved, false);
  assert.equal(blocked.workspace, ws);
  assert.match(blocked.blockingReasons[0], /hourly quantity|overtime/i);

  restored.lineItems[1] = {
    ...restored.lineItems[1],
    isConditionalOvertime: false,
    quantity: 1,
  };
  const approved = applyApproveQuote(ws, vendor.id, null, restored, vendor.id);
  assert.equal(approved.approved, true);
  assert.equal(calculateQuoteFinancials(restored, ws.events, vendor.eventIds).preTaxTotal, 3375);
});

test('workspace minimums do not change a separately selected per-guest add-on', () => {
  const quote = makeCleanQuote({
    minGuests: 200,
    taxPercent: 13,
    addOns: [{
      id: 'li-extra-dessert',
      label: 'Dessert',
      description: 'Optional dessert',
      pricingModel: 'per_person',
      pricePreTax: 20,
      selected: true,
    }],
  });
  const calc = calculateQuoteFinancials(quote, [], [], 100);
  assert.equal(calc.selectedAddOnsPreTax, 2000);
  assert.equal(calc.preTaxTotal, 12000);
  assert.equal(calc.taxAmount, 1560);
  assert.equal(calc.estimatedAllInTotal, 13560);
});

test('saved v1 demo workspace round trips its projected, committed, and paid totals', () => {
  const stored = JSON.stringify({ workspaces: [createDemoWorkspace()] });
  const [workspace] = JSON.parse(stored).workspaces;
  const before = calculateWorkspaceFinancials(workspace);
  const [reopened] = JSON.parse(JSON.stringify({ workspaces: [workspace] })).workspaces;
  const after = calculateWorkspaceFinancials(reopened);

  assert.equal(before.projectedSpend, 96177.20);
  assert.equal(before.committedSpend, 30555.20);
  assert.equal(before.paidToDate, 8000);
  assert.deepEqual(after, before);
});

test('optional hourly add-ons retain billable units alongside unrequested overtime', () => {
  const { quote } = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 'session-hourly-add-on',
        draftQuote: {
          vendorName: 'Synthetic Photography',
          events: [],
          quoteKind: 'initial',
          gratuityStatus: 'unknown',
          openQuestions: [],
          category: 'photographer',
          currency: 'CAD',
          taxStatus: 'excluded',
          taxPercent: 13,
          packages: [{
            id: 'full',
            name: 'Full Collection',
            pricingType: 'flat',
            amount: 1000,
            hours: 8,
            sourceExcerpt: 'Full Collection — $1,000 for 8 hours',
          }],
          lineItems: [
            {
              label: 'Overtime',
              pricingType: 'per_hour',
              amount: 250,
              chargeType: 'conditional',
              sourceExcerpt: 'Overtime is $250/hr if needed.',
            },
            {
              label: 'Extra hour',
              pricingType: 'per_hour',
              amount: 250,
              chargeType: 'optional',
              sourceExcerpt: 'Optional extra hour: $250.',
            },
          ],
        },
        sourceWarnings: [],
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Regression fixture', rawText: '', guestCount: 100 },
  );

  const preview = calculateQuoteFinancials(quote, [], [], undefined, 8);
  assert.equal(preview.preTaxTotal, 1000);
  assert.equal(preview.lineItemBreakdowns.find((line) => line.label === 'Overtime')?.billableHours, 0);
  assert.equal(preview.addOnImpacts[0]?.pricePreTax, 250);
  assert.equal(preview.addOnImpacts[0]?.impactWithTax, 282.50);

  const selected = { ...quote, addOns: quote.addOns.map((item) => ({ ...item, selected: true })) };
  const estimate = calculateQuoteFinancials(selected, [], [], undefined, 8);
  assert.equal(estimate.preTaxTotal, 1250);
  assert.equal(estimate.estimatedAllInTotal, 1412.50);

  const explicitUnits = { ...selected, addOns: selected.addOns.map((item) => ({ ...item, quantity: 2 })) };
  assert.equal(calculateQuoteFinancials(explicitUnits, [], [], undefined, 8).preTaxTotal, 1500);
});

test('optional imported tiers preserve caps independently of minimums and block mismatches when selected', () => {
  const { quote } = mapBackendExtractionToFrontendResult({
    session: {
      id: 'optional-tiers',
      draftQuote: {
        vendorName: 'Synthetic Caterer', category: 'catering', events: [], quoteKind: 'initial',
        currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', openQuestions: [],
        lineItems: [
          { label: 'Optional dinner', pricingType: 'per_person', amount: 75, minGuests: 50,
            guestThreshold: 120, guestPricingGroup: 'dinner', chargeType: 'optional', sourceExcerpt: '$75/person up to 120' },
          { label: 'Optional dinner extra guest', pricingType: 'per_extra_guest', amount: 85,
            guestThreshold: 120, guestPricingGroup: 'dinner', extraGuestTreatment: 'replacement',
            chargeType: 'optional', sourceExcerpt: '$85/person above 120' },
        ],
      },
    },
  }, { sourceType: 'pasted_message', sourceChannel: 'Regression fixture', rawText: '' });
  assert.deepEqual(quote.addOns.map((item) => item.guestThreshold), [120, 120]);
  assert.deepEqual(quote.addOns.map((item) => item.guestPricingGroup), ['dinner', 'dinner']);
  assert.equal(quote.addOns[1]?.extraGuestTreatment, 'replacement');
  assert.equal(calculateQuoteFinancials(quote, [], [], 150).preTaxTotal, 0);
  const selected = { ...quote, addOns: quote.addOns.map((item) => ({ ...item, selected: true })) };
  for (const [guests, subtotal] of [[30, 3750], [120, 9000], [150, 11550]]) {
    const result = calculateQuoteFinancials(selected, [], [], guests);
    assert.equal(result.preTaxTotal, subtotal);
    assert.ok(!result.blockingReasons.some((reason) => /guest-tier pricing/i.test(reason)));
  }
  const mismatched = { ...selected, addOns: selected.addOns.map((item) =>
    item.pricingModel === 'per_extra_guest' ? { ...item, guestThreshold: 100 } : item) };
  const invalid = calculateQuoteFinancials(mismatched, [], [], 150);
  assert.ok(invalid.blockingReasons.some((reason) => /guest-tier pricing/i.test(reason)));
  assert.equal(invalid.canApprove, false);
  assert.equal(invalid.isEstimateComplete, false);
});

test('a manually entered flat-service cap requires coverage even without a pricing group', () => {
  const quote: Quote = {
    ...createManualQuoteDraft({ sourceType: 'pasted_message', sourceChannel: 'Test', sourceText: 'Hall for 150 guests' }),
    currency: 'CAD', currencySource: 'user_confirmed', taxHandling: 'included',
    lineItems: [],
  };
  const hall: Quote['lineItems'][number] = {
    id: 'hall', label: 'Hall', pricingModel: 'flat', unitPrice: 8250, guestThreshold: 150,
  };
  const overage: Quote['addOns'][number] = {
    id: 'hall-overage', label: 'Hall extra guests', description: '', pricingModel: 'per_extra_guest',
    pricePreTax: 55, guestThreshold: 150, selected: true,
  };
  for (const [guests, cap, addOn, subtotal, blocked] of [
    [175, 150, undefined, 8250, true],
    [150, 150, undefined, 8250, false],
    [undefined, 150, undefined, 8250, true],
    [175, 0, undefined, 0, true],
    [175, 150, { ...overage, selected: false }, 8250, true],
    [175, 150, { ...overage, guestThreshold: 160 }, 8250, true],
    [175, 150, overage, 9625, false],
  ] as const) {
    const result = calculateQuoteFinancials({
      ...quote, lineItems: [{ ...hall, guestThreshold: cap }], addOns: addOn ? [addOn] : [],
    }, [], [], guests);
    assert.equal(result.preTaxTotal, subtotal);
    assert.equal(result.unresolvedPricingRuleCount > 0, blocked);
    assert.equal(result.canApprove, !blocked);
    assert.equal(result.isEstimateComplete, !blocked);
  }
});

test('guest tiers classify selected services, surcharges and restatements consistently', () => {
  type Line = Quote['lineItems'][number];
  type AddOn = Quote['addOns'][number];
  const quote = createManualQuoteDraft({ sourceType: 'pasted_message', sourceChannel: 'Test', sourceText: '' });
  const dinner: Line = { id: 'dinner', label: 'Dinner', pricingModel: 'per_person', unitPrice: 75, guestThreshold: 120 };
  const dinnerExtra: Line = {
    id: 'dinner-extra', label: 'Dinner extra guest', pricingModel: 'per_extra_guest', unitPrice: 85, guestThreshold: 120,
  };
  const drinks = { ...dinner, id: 'drinks', label: 'Drinks', unitPrice: 20, guestThreshold: 100 };
  const drinksExtra = { ...dinnerExtra, id: 'drinks-extra', label: 'Drinks extra guest', unitPrice: 25, guestThreshold: 100 };
  const surcharge = { ...dinnerExtra, id: 'surcharge', label: 'Independent guest surcharge', unitPrice: 10, guestThreshold: 100 };
  const uncappedDinner = { ...dinner, guestThreshold: undefined };
  const restatement = { ...dinnerExtra, unitPrice: 75 };
  const asAddOn = ({ id, label, pricingModel, unitPrice, guestThreshold }: Line, selected = true): AddOn =>
    ({ id, label, pricingModel, pricePreTax: unitPrice, guestThreshold, description: '', selected });
  const caseTable: Array<[string, number, Line[], AddOn[], number, boolean?]> = [
    ['below a replacement threshold', 80, [dinner], [asAddOn(dinnerExtra)], 6000],
    ['at a replacement threshold', 120, [dinnerExtra], [asAddOn(dinner)], 9000],
    ['above a replacement threshold', 150, [dinner], [asAddOn(dinnerExtra)], 11550],
    ['mismatched optional replacement', 150, [dinner], [asAddOn({ ...dinnerExtra, guestThreshold: 150 })], 9000, true],
    ['mismatched mandatory replacement', 150, [{ ...dinnerExtra, guestThreshold: 150 }], [asAddOn(dinner)], 9000, true],
    ['declined cap has no effect', 150, [], [asAddOn({ ...surcharge, label: 'Guest fee' }), asAddOn(dinner, false)], 500],
    ['same-rate capped replacement still bills', 150, [dinner], [asAddOn(restatement)], 11250],
    ['two services use independent thresholds', 150, [drinksExtra, dinner, dinnerExtra, drinks], [], 14800],
    ['a named extension cannot use another service cap', 150, [dinner, drinks, drinksExtra, { ...dinnerExtra, guestThreshold: 100 }], [], 12250, true],
    ['a generic extension with two plausible services blocks', 150, [dinner, { ...drinks, guestThreshold: 120 }, { ...dinnerExtra, label: 'Extra guests' }], [], 11400, true],
    ['independent surcharge is additive', 150, [dinner, dinnerExtra, surcharge], [], 12050],
    ['same-rate restatement ignores the unrelated drinks cap', 150,
      [uncappedDinner, restatement, { ...drinks, guestThreshold: 120 }, { ...drinksExtra, guestThreshold: 120 }], [], 14400],
    ['selected restatement uses the same deduplication rule', 150, [uncappedDinner, drinks, drinksExtra], [asAddOn(restatement)], 14500],
    ['same-rate explicit surcharge still bills', 150, [uncappedDinner], [asAddOn({ ...restatement, label: 'Dinner guest surcharge' })], 13500],
    ['a cleared cap remains invalid', 150, [{ ...dinner, guestThreshold: 0 }, dinnerExtra], [], 0, true],
    ['an optional extension with no threshold remains unresolved', 150, [], [asAddOn({ ...surcharge, guestThreshold: undefined })], 0, true],
  ];
  for (const [name, guests, lineItems, addOns, subtotal, blocked = false] of caseTable) {
    const result = calculateQuoteFinancials({ ...quote, lineItems, addOns }, [], [], guests);
    assert.equal(result.preTaxTotal, subtotal, name);
    assert.equal(result.blockingReasons.some((reason) => /guest-tier pricing/i.test(reason)), blocked, name);
    if (blocked) assert.equal(result.canApprove, false, name);
  }
});

test('Harbourview Catering tiered per-person parity, additive surcharges, per_person add-ons, and approval blockers', () => {
  const { quote: tieredQuote } = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-harbourview-tiered',
        draftQuote: {
          vendorName: 'Harbourview Catering',
          category: 'catering',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'included',
          gratuityStatus: 'included',
          lineItems: [
            {
              label: 'Buffet package (up to 120 guests)',
              pricingType: 'per_person',
              amount: 75,
              guestThreshold: 120,
              chargeType: 'mandatory',
              sourceExcerpt: '$75/person for up to 120 guests',
            },
            {
              label: 'Extra guest fee above 120',
              pricingType: 'per_extra_guest',
              amount: 85,
              guestThreshold: 120,
              chargeType: 'mandatory',
              sourceExcerpt: '$85/person for each extra guest',
            },
            {
              label: 'Late-night dessert station',
              pricingType: 'per_person',
              amount: 10,
              minGuests: 50,
              chargeType: 'optional',
              optionalAddon: true,
              sourceExcerpt: 'Optional late-night dessert station: $10/person (min 50 guests)',
            },
          ],
          openQuestions: [],
        },
        sourceWarnings: [],
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Regression fixture', rawText: '', guestCount: 150 },
  );

  assert.equal(calculateQuoteFinancials(tieredQuote, [], [], 100).preTaxTotal, 7500);
  assert.equal(calculateQuoteFinancials(tieredQuote, [], [], 120).preTaxTotal, 9000);
  assert.equal(calculateQuoteFinancials(tieredQuote, [], [], 150).preTaxTotal, 11550);
  assert.equal(calculateQuoteFinancials(tieredQuote, [], [], 200).preTaxTotal, 15800);

  // Optional per_person add-on with minGuests must NOT be capped at minGuests (50) when guestCount is 150
  const withAddOn = { ...tieredQuote, addOns: tieredQuote.addOns.map((a) => ({ ...a, selected: true })) };
  assert.equal(calculateQuoteFinancials(withAddOn, [], [], 150).preTaxTotal, 11550 + 1500);

  // Ambiguous / mismatched tier threshold blocks approval in calculateQuoteFinancials & applyApproveQuote
  const mismatched = {
    ...tieredQuote,
    lineItems: tieredQuote.lineItems.map((li) =>
      li.pricingModel === 'per_extra_guest' ? { ...li, guestThreshold: 150 } : li
    ),
  };
  const mismatchedCalc = calculateQuoteFinancials(mismatched, [], [], 150);
  assert.ok(mismatchedCalc.blockingReasons.some((r) => /guest-tier pricing/i.test(r)));

  const ws = createDemoWorkspace();
  const approval = applyApproveQuote(
    ws,
    null,
    {
      name: 'Harbourview Catering',
      category: 'catering',
      eventIds: [ws.events[0]!.id],
      location: 'Montréal',
      contactName: '',
      contactEmail: '',
      contactPhone: '',
      status: 'Quoted',
      isPreferred: false,
      notes: '',
    },
    mismatched,
    'ven-harbourview-ambiguous',
  );
  assert.equal(approval.approved, false);
  assert.ok(approval.blockingReasons.some((r) => /guest-tier pricing/i.test(r)));
});

test('budget rollup flags incomplete estimates when guest count moves into an unpriced tier and preserves booked, draft, comparison, and preferred invariants', () => {
  const demo = createDemoWorkspace();
  const receptionEvent = {
    ...demo.events[0]!,
    id: 'evt-reception',
    name: 'Reception',
    guestCount: 100,
  };

  const cappedCateringQuote = makeCleanQuote({
    id: 'q-capped-catering',
    title: 'Capped Catering Quote',
    taxHandling: 'included',
    lineItems: [
      {
        id: 'li-capped-base',
        label: 'Catering menu (up to 120 guests)',
        pricingModel: 'per_person',
        unitPrice: 75,
        guestThreshold: 120,
      },
    ],
  });

  const harbourviewTieredQuote = makeCleanQuote({
    id: 'q-harbourview-tiered',
    title: 'Harbourview Tiered Catering',
    taxHandling: 'included',
    lineItems: [
      {
        id: 'li-hv-base',
        label: 'Base menu (up to 120 guests)',
        pricingModel: 'per_person',
        unitPrice: 75,
        guestThreshold: 120,
      },
      {
        id: 'li-hv-extra',
        label: 'Additional guests above 120',
        pricingModel: 'per_extra_guest',
        unitPrice: 85,
        guestThreshold: 120,
      },
    ],
  });

  const cappedVendor: Vendor = {
    id: 'ven-capped',
    name: 'Capped Catering Co.',
    category: 'catering',
    eventIds: ['evt-reception'],
    location: 'Montréal, QC',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Quoted',
    isPreferred: true,
    notes: '',
    quotes: [cappedCateringQuote],
    activeQuoteId: cappedCateringQuote.id,
  };

  const harbourviewVendor: Vendor = {
    id: 'ven-harbourview',
    name: 'Harbourview Catering',
    category: 'catering',
    eventIds: ['evt-reception'],
    location: 'Montréal, QC',
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    status: 'Quoted',
    isPreferred: false,
    notes: '',
    quotes: [harbourviewTieredQuote],
    activeQuoteId: harbourviewTieredQuote.id,
  };

  const makeWs = (guestCount: number, vendors: Vendor[], payments = [] as typeof demo.payments) => ({
    ...demo,
    events: [{ ...receptionEvent, guestCount }],
    vendors,
    manualExpenses: [],
    payments,
    tasks: [],
  });

  // 1. Below threshold (100 guests): complete, $7,500
  const below = calculateWorkspaceFinancials(makeWs(100, [cappedVendor]));
  assert.equal(below.projectedSpend, 7500);
  assert.equal(below.pricedExpenseCount, 1);
  assert.equal(below.completeExpenseCount, 1);
  assert.equal(below.incompleteEstimateCount, 0);
  assert.equal(below.completenessPercent, 100);
  assert.equal(below.isForecastComplete, true);
  assert.equal(below.budgetRows[0]!.isEstimateComplete, true);
  assert.equal(below.eventSummaries['evt-reception']!.incompleteEstimateCount, 0);
  assert.equal(below.eventSummaries['evt-reception']!.isEstimateComplete, true);

  // 2. At threshold (120 guests): complete, $9,000
  const atThreshold = calculateWorkspaceFinancials(makeWs(120, [cappedVendor]));
  assert.equal(atThreshold.projectedSpend, 9000);
  assert.equal(atThreshold.completeExpenseCount, 1);
  assert.equal(atThreshold.incompleteEstimateCount, 0);
  assert.equal(atThreshold.completenessPercent, 100);
  assert.equal(atThreshold.isForecastComplete, true);
  assert.equal(atThreshold.budgetRows[0]!.isEstimateComplete, true);

  // 3. Above threshold (150 guests, unpriced tier): clearly flagged incomplete
  const wsAbove = makeWs(150, [cappedVendor]);
  const above = calculateWorkspaceFinancials(wsAbove);
  assert.equal(above.projectedSpend, 9000);
  assert.equal(above.pricedExpenseCount, 1);
  assert.equal(above.completeExpenseCount, 0);
  assert.equal(above.incompleteEstimateCount, 1);
  assert.equal(above.completenessPercent, 0);
  assert.equal(above.isForecastComplete, false);
  assert.equal(above.budgetRows[0]!.isEstimateComplete, false);
  assert.ok((above.budgetRows[0]!.incompleteReasons?.length ?? 0) > 0);
  assert.equal(above.eventSummaries['evt-reception']!.incompleteEstimateCount, 1);
  assert.equal(above.eventSummaries['evt-reception']!.isEstimateComplete, false);

  const impact = explainEventGuestCountImpact(wsAbove, 'evt-reception', 120, 150);
  assert.equal(impact.isEstimateComplete, false);
  assert.equal(impact.signedDelta, 0);
  assert.match(impact.unchangedReason ?? '', /incomplete|exceeds quoted pricing tier/i);

  // 4. Harbourview Catering CAD $11,550 regression at 150 guests remains complete
  const hvWs = makeWs(150, [{ ...harbourviewVendor, isPreferred: true }]);
  const hvSummary = calculateWorkspaceFinancials(hvWs);
  assert.equal(hvSummary.projectedSpend, 11550);
  assert.equal(hvSummary.completeExpenseCount, 1);
  assert.equal(hvSummary.incompleteEstimateCount, 0);
  assert.equal(hvSummary.completenessPercent, 100);
  assert.equal(hvSummary.isForecastComplete, true);
  assert.equal(hvSummary.budgetRows[0]!.isEstimateComplete, true);

  // 5. Booked commitment & payment history are preserved even if guest count later rises above tier cap
  const bookedVendor: Vendor = {
    ...cappedVendor,
    status: 'Booked',
    bookedContractTotal: 9000,
    bookedDate: '2026-11-25',
  };
  const paidDeposit = {
    id: 'pay-dep-1',
    vendorId: bookedVendor.id,
    vendorName: bookedVendor.name,
    label: 'Booking deposit',
    amount: 2500,
    dueDate: '2026-11-25',
    dueDateDisplay: 'Nov 25, 2026',
    status: 'Paid' as const,
    paidDate: '2026-11-25',
    reminderEnabled: false,
  };
  const bookedAt150 = calculateWorkspaceFinancials(makeWs(150, [bookedVendor], [paidDeposit]));
  assert.equal(bookedAt150.projectedSpend, 9000);
  assert.equal(bookedAt150.committedSpend, 9000);
  assert.equal(bookedAt150.paidToDate, 2500);
  assert.equal(bookedAt150.remainingToPay, 6500);
  assert.equal(bookedAt150.incompleteEstimateCount, 0);
  assert.equal(bookedAt150.isForecastComplete, true);
  assert.equal(bookedAt150.budgetRows[0]!.isEstimateComplete, true);

  // 6. Drafts and comparison scenarios do not affect workspace forecasts
  const wsWithDraft = makeWs(120, [
    {
      ...cappedVendor,
      draftQuote: makeCleanQuote({
        id: 'q-draft-unpriced',
        approvalState: 'draft',
        currency: 'UNKNOWN',
        currencySource: 'unknown',
      }),
    },
    harbourviewVendor,
  ]);
  const forecastBeforeComparison = calculateWorkspaceFinancials(wsWithDraft);
  assert.equal(forecastBeforeComparison.projectedSpend, 9000);
  assert.equal(forecastBeforeComparison.isForecastComplete, true);
  assert.equal(forecastBeforeComparison.incompleteEstimateCount, 0);

  const comparisonAt150 = buildVendorComparison(wsWithDraft, {
    category: 'catering',
    eventId: 'evt-reception',
    guestCount: 150,
  });
  assert.equal(comparisonAt150.entries.length, 2);
  const forecastAfterComparison = calculateWorkspaceFinancials(wsWithDraft);
  assert.deepEqual(forecastAfterComparison, forecastBeforeComparison);

  // 7. Switching preferred vendor never double-counts and updates completeness accurately
  const bothVendorsAt150 = makeWs(150, [cappedVendor, harbourviewVendor]);
  const preferredCapped = calculateWorkspaceFinancials(bothVendorsAt150);
  assert.equal(preferredCapped.budgetRows.length, 1);
  assert.equal(preferredCapped.projectedSpend, 9000);
  assert.equal(preferredCapped.incompleteEstimateCount, 1);
  assert.equal(preferredCapped.isForecastComplete, false);

  const preferredHarbourview = calculateWorkspaceFinancials(
    makeWs(150, [
      { ...cappedVendor, isPreferred: false },
      { ...harbourviewVendor, isPreferred: true },
    ])
  );
  assert.equal(preferredHarbourview.budgetRows.length, 1);
  assert.equal(preferredHarbourview.projectedSpend, 11550);
  assert.equal(preferredHarbourview.incompleteEstimateCount, 0);
  assert.equal(preferredHarbourview.isForecastComplete, true);

  // 8. Shared multi-event vendor with capped per-person line (no explicit eventId) propagates
  // incomplete status into both workspace/event rollups and explainEventGuestCountImpact
  const ceremonyEvent = {
    ...demo.events[0]!,
    id: 'evt-ceremony',
    name: 'Ceremony',
    guestCount: 100,
  };
  const sharedCappedVendor: Vendor = {
    ...cappedVendor,
    id: 'ven-shared-capped',
    eventIds: ['evt-reception', 'evt-ceremony'],
  };
  const sharedWs120 = {
    ...demo,
    events: [ceremonyEvent, { ...receptionEvent, guestCount: 120 }],
    vendors: [sharedCappedVendor],
    manualExpenses: [],
    payments: [],
    tasks: [],
  };
  const sharedWs150 = {
    ...sharedWs120,
    events: [ceremonyEvent, { ...receptionEvent, guestCount: 150 }],
  };

  assert.equal(calculateWorkspaceFinancials(sharedWs120).isForecastComplete, true);
  assert.equal(
    explainEventGuestCountImpact(sharedWs120, 'evt-reception', 100, 120).isEstimateComplete,
    true
  );

  const sharedSummary150 = calculateWorkspaceFinancials(sharedWs150);
  assert.equal(sharedSummary150.incompleteEstimateCount, 1);
  assert.equal(sharedSummary150.isForecastComplete, false);
  assert.equal(sharedSummary150.eventSummaries['evt-reception']!.incompleteEstimateCount, 1);
  assert.equal(sharedSummary150.eventSummaries['evt-reception']!.isEstimateComplete, false);

  const sharedImpact150 = explainEventGuestCountImpact(sharedWs150, 'evt-reception', 120, 150);
  assert.equal(sharedImpact150.isEstimateComplete, false);
  assert.match(sharedImpact150.unchangedReason ?? '', /incomplete|exceeds quoted pricing tier/i);

  // 9. Capped flat package above threshold also flags incomplete in guest-count impact
  const cappedFlatVendor: Vendor = {
    ...cappedVendor,
    id: 'ven-capped-flat',
    quotes: [
      makeCleanQuote({
        id: 'q-capped-flat',
        title: 'Flat Venue Package (up to 120)',
        taxHandling: 'included',
        lineItems: [
          {
            id: 'li-flat-cap',
            label: 'Venue package (up to 120 guests)',
            pricingModel: 'flat',
            unitPrice: 9000,
            guestThreshold: 120,
          },
        ],
      }),
    ],
    activeQuoteId: 'q-capped-flat',
  };
  const flatWs150 = makeWs(150, [cappedFlatVendor]);
  const flatImpact150 = explainEventGuestCountImpact(flatWs150, 'evt-reception', 120, 150);
  assert.equal(flatImpact150.isEstimateComplete, false);
  assert.match(flatImpact150.unchangedReason ?? '', /incomplete|exceeds quoted pricing tier/i);
});

test('hosted UAT draft uses the associated 120 guests and matches fresh pricing after explicit fee resolution', () => {
  const demo = createDemoWorkspace();
  const [selected, old] = demo.events;
  const events = [{ ...selected, guestCount: 120 }, { ...old, guestCount: 150 }];
  const ws = { ...demo, events, vendors: [], manualExpenses: [], payments: [] };
  const details = {
    name: 'Synthetic UAT venue', category: 'venue' as const, eventIds: [selected.id],
    location: '', contactName: '', contactEmail: '', contactPhone: '',
    status: 'Researching' as const, isPreferred: false, notes: '',
  };
  const initial = makeCleanQuote({
    id: 'uat-reopened', approvalState: 'draft',
    taxPercent: 13, gratuityStatus: 'excluded', gratuityPercent: 18, gratuityBasis: 'food_subtotal',
    lineItems: [
      { id: 'dinner', label: 'Dinner', pricingModel: 'per_person', unitPrice: 80, isFoodItem: true,
        guestThreshold: 130, guestPricingGroup: 'dinner', eventId: old.id },
      { id: 'bar', label: 'Bartender', pricingModel: 'flat', unitPrice: 0, extraGuestTreatment: 'unresolved' },
      { id: 'av', label: 'AV equipment', pricingModel: 'flat', unitPrice: 450 },
    ],
    unconfirmedFees: [{ id: 'security', label: 'Security', description: '', mandatory: true, status: 'unconfirmed' }],
  });
  const before = calculateWorkspaceFinancials(ws).projectedSpend;
  const saved = applySaveDraftQuote(ws, null, details, initial, 'uat-vendor').workspace;
  assert.equal(calculateWorkspaceFinancials(saved).projectedSpend, before);
  const persisted = JSON.parse(JSON.stringify(saved)) as typeof saved;
  const reopened = persisted.vendors[0]!.draftQuote!;
  const blocked = calculateQuoteFinancials(reopened, events, [selected.id]);
  assert.equal(blocked.effectiveGuestCountUsed, 120);
  assert.equal(blocked.unresolvedPricingRuleCount, 1);
  assert.equal(blocked.unresolvedMandatoryFeesCount, 1);
  assert.equal(applyApproveQuote(persisted, 'uat-vendor', details, reopened, 'uat-vendor').approved, false);

  const corrected = {
    ...reopened,
    lineItems: reopened.lineItems.map((line) => line.id === 'bar'
      ? applyReviewedLinePricing(line, { unitPrice: 400 }) : line),
    unconfirmedFees: reopened.unconfirmedFees.map((fee) => ({ ...fee, status: 'waived_or_included' as const, confirmedAmount: 0 })),
  };
  const result = calculateQuoteFinancials(corrected, events, [selected.id]);
  const fresh = {
    ...corrected,
    lineItems: corrected.lineItems.map((line) => line.id === 'dinner' ? { ...line, eventId: selected.id } : line),
  };
  assert.equal(result.effectiveGuestCountUsed, 120);
  assert.equal(result.estimatedAllInTotal, 13_761.14);
  assert.deepEqual(result, calculateQuoteFinancials(fresh, events, [selected.id]));
  assert.equal(result.canApprove, true);
  const overCap = calculateQuoteFinancials(corrected, [{ ...events[0]!, guestCount: 131 }, events[1]!], [selected.id]);
  assert.equal(overCap.canApprove, false);
  const multiEvent = calculateQuoteFinancials(corrected, events, [selected.id, old.id]);
  assert.equal(multiEvent.unresolvedPricingRuleCount, 1, 'multi-event lines keep their explicit scope');

  const resaved = applySaveDraftQuote(persisted, 'uat-vendor', details, corrected, 'uat-vendor').workspace;
  assert.equal(calculateWorkspaceFinancials(resaved).projectedSpend, before);
  const approved = applyApproveQuote(resaved, 'uat-vendor', { ...details, isPreferred: true }, corrected, 'uat-vendor');
  assert.equal(approved.approved, true, approved.blockingReasons.join(', '));
  assert.equal(approved.workspace.vendors[0]?.quotes.length, 1);
  assert.equal(calculateWorkspaceFinancials(approved.workspace).projectedSpend, before + 13_761.14);
  const reloaded = JSON.parse(JSON.stringify(approved.workspace));
  assert.equal(reloaded.vendors[0].quotes.length, 1);
  assert.equal(calculateWorkspaceFinancials(reloaded).projectedSpend, before + 13_761.14);

  const competitor = { ...approved.workspace.vendors[0]!, id: 'competitor', name: 'Existing preferred venue' };
  const withCompetitor = { ...resaved, vendors: [...resaved.vendors, competitor] };
  const second = applyApproveQuote(withCompetitor, 'uat-vendor', { ...details, isPreferred: true }, corrected, 'uat-vendor');
  assert.equal(second.approved, true);
  assert.equal(second.workspace.vendors.find((vendor) => vendor.id === 'uat-vendor')?.isPreferred, false);
  assert.equal(calculateWorkspaceFinancials(second.workspace).projectedSpend, 13_761.14);
});

test('reviewed fee amount preserves unresolved relationships and recovers complete capped bases', () => {
  const base = { id: 'bar', label: 'Bartender', pricingModel: 'flat' as const,
    unitPrice: 0, extraGuestTreatment: 'unresolved' as const };
  assert.equal(applyReviewedLinePricing(base, { label: 'Bartending' }).extraGuestTreatment, 'unresolved');
  assert.equal(applyReviewedLinePricing(base, { unitPrice: -400 }).extraGuestTreatment, 'unresolved');
  assert.equal(applyReviewedLinePricing({ ...base, guestThreshold: 130 }, { unitPrice: 400 }).extraGuestTreatment, 'unresolved');
  assert.equal(applyReviewedLinePricing({ ...base, guestThreshold: 130 }, {
    unitPrice: 400, guestPricingGroup: 'bar',
  }).extraGuestTreatment, undefined);
  assert.equal(applyReviewedLinePricing({ ...base, pricingModel: 'per_extra_guest', guestThreshold: 130 }, {
    unitPrice: 400,
  }).extraGuestTreatment, 'unresolved');
});

test('pilot event matching prefers unique exact names and leaves ambiguity for review', () => {
  const events = [
    { id: 'pre', name: 'Pre-Reception' }, { id: 'grand', name: 'Grand Reception' },
    { id: 'reception', name: 'Reception' },
  ];
  assert.equal(uniqueQuoteEventId(events, [' RECEPTION ']), 'reception');
  assert.equal(uniqueQuoteEventId(events, ['Grand   Reception']), 'grand');
  assert.equal(uniqueQuoteEventId(events.slice(0, 2), ['Reception']), 'grand');
  assert.equal(uniqueQuoteEventId([...events, { id: 'second', name: 'Reception' }], ['Reception']), undefined);
  assert.equal(uniqueQuoteEventId(events, ['Reception', 'Grand Reception']), undefined);
  assert.equal(uniqueQuoteEventId(events, ['Cocktail hour']), undefined);
  assert.equal(uniqueQuoteEventId(events, []), undefined);
});

test('quote requests steer only one unambiguous existing event', () => {
  const events = [{ id: 'r', name: 'Reception' }, { id: 'g', name: 'Grand Reception' }];
  for (const [request, expected] of [
    ['Draft this catering quote for our reception and show me what I still need to confirm.', 'r'],
    ['Please organize this for GRAND   RECEPTION!', 'g'],
    ['Compare Grand Reception and Reception', undefined],
    ['Not for Reception', undefined],
    ['Prepare the brunch estimate', undefined],
    ['Send a payment', undefined],
  ] as const) assert.equal(requestedQuoteEvent(events, request), expected, request);
  assert.equal(requestedQuoteEvent([...events, { id: 'duplicate', name: 'Reception' }], 'For reception'), undefined);
  assert.equal(requestedQuoteEvent(events.slice(1), 'Draft for our reception and flag gaps'), 'g');
  assert.equal(requestedQuoteEvent([events[1], { id: 'd', name: 'Day Reception' }], 'Draft for our reception'), undefined);
  assert.equal(requestedQuoteEvent([events[1], { id: 'c', name: 'Garden Ceremony' }], 'For reception and ceremony'), undefined);
});

test('trailing prose on an alternative event still requires manual assignment', () => {
  const events = [{ id: 'grand', name: 'Grand Reception' }, { id: 'garden', name: 'Garden Ceremony' }];
  assert.equal(requestedQuoteEvent(events, 'For reception or ceremony please'), undefined);
  assert.equal(requestedQuoteEvent(events, 'For Grand Reception and show me what to confirm'), 'grand');
});

test('Overview draft matcher handles single match, multiple matches, no match, staged metadata, and out-of-scope guards', () => {
  const ws = createDemoWorkspace();
  const events = [
    { id: 'evt-grand', name: 'Grand Reception' },
    { id: 'evt-ceremony', name: 'Garden Ceremony' },
    { id: 'evt-day', name: 'Day Reception' },
  ];
  const baseDraft = { ...ws.vendors[0].quotes[0], approvalState: 'draft' as const };
  const vendors = [
    {
      ...ws.vendors[0],
      id: 'v-catering',
      name: 'Synthetic Grand Catering',
      category: 'catering' as const,
      eventIds: ['evt-grand'],
      archived: false,
      draftQuote: baseDraft,
    },
    {
      ...ws.vendors[0],
      id: 'v-decor',
      name: 'Petal & Bloom Studio',
      category: 'decor' as const,
      eventIds: ['evt-ceremony'],
      archived: false,
      draftQuote: baseDraft,
      draftVendorMetadata: {
        name: 'Cedar Florals Draft',
        category: 'decor' as const,
        eventIds: ['evt-grand', 'evt-day'],
        location: 'Toronto, ON',
      },
    },
    {
      ...ws.vendors[0],
      id: 'v-archived',
      name: 'Archived Photo Draft',
      category: 'photography' as const,
      eventIds: ['evt-grand'],
      archived: true,
      draftQuote: baseDraft,
    },
  ];

  // Excludes archived drafts and prefers staged draftVendorMetadata
  const resumable = getResumableDrafts(vendors, events);
  assert.deepEqual(resumable.map((d) => d.vendorId), ['v-catering', 'v-decor']);
  assert.equal(resumable[1].vendorName, 'Cedar Florals Draft');
  assert.deepEqual(resumable[1].eventNames, ['Grand Reception', 'Day Reception']);

  // Single matches (category, vendor name, vendor+event, vendor word collision with event name)
  const cateringOnly = matchSavedDrafts(vendors, events, 'Resume my catering quote');
  assert.equal(cateringOnly.kind, 'single');
  if (cateringOnly.kind === 'single') assert.equal(cateringOnly.draft.vendorId, 'v-catering');

  const stagedVendorMatch = matchSavedDrafts(vendors, events, 'Finish Cedar Florals Draft');
  assert.equal(stagedVendorMatch.kind, 'single');
  if (stagedVendorMatch.kind === 'single') assert.equal(stagedVendorMatch.draft.vendorId, 'v-decor');

  // Partial vendor name falls back to manual choice rather than guessing.
  const partialVendorFallback = matchSavedDrafts(
    [
      vendors[1],
      {
        ...vendors[1],
        id: 'v-decor-2',
        name: 'Rose Florals Studio',
        draftVendorMetadata: { name: 'Rose Florals Studio', category: 'decor', eventIds: ['evt-grand'], location: 'Toronto, ON' },
      },
    ],
    events,
    'Resume Cedar Florals',
  );
  assert.equal(partialVendorFallback.kind, 'none');

  const dayEventMatch = matchSavedDrafts(vendors, events, 'Finish the Day Reception quote');
  assert.equal(dayEventMatch.kind, 'single');
  if (dayEventMatch.kind === 'single') assert.equal(dayEventMatch.draft.vendorId, 'v-decor');

  // "Synthetic Grand Catering" strips "grand" with the vendor name rather than triggering Grand Reception
  const vendorStrip = matchSavedDrafts(vendors, events, 'Reopen Synthetic Grand Catering');
  assert.equal(vendorStrip.kind, 'single');
  if (vendorStrip.kind === 'single') assert.equal(vendorStrip.draft.vendorId, 'v-catering');

  // Multiple matches (shared event, generic multi-draft request)
  const sharedGrand = matchSavedDrafts(vendors, events, 'Finish the Grand Reception quote');
  assert.equal(sharedGrand.kind, 'multiple');
  if (sharedGrand.kind === 'multiple') {
    assert.deepEqual(sharedGrand.matches.map((m) => m.vendorId), ['v-catering', 'v-decor']);
  }

  const genericMulti = matchSavedDrafts(vendors, events, 'Resume my quote');
  assert.equal(genericMulti.kind, 'multiple');
  if (genericMulti.kind === 'multiple') assert.equal(genericMulti.matches.length, 2);

  // Generic single-draft request opens directly when only 1 non-archived draft exists
  const genericSingle = matchSavedDrafts([vendors[0], vendors[2]], events, 'Finish my draft');
  assert.equal(genericSingle.kind, 'single');
  if (genericSingle.kind === 'single') assert.equal(genericSingle.draft.vendorId, 'v-catering');

  // Empty, no-match, negation, ambiguous OR, unrecognized entity, and out-of-scope guards
  assert.equal(matchSavedDrafts(vendors, events, '   ').kind, 'empty');
  assert.equal(matchSavedDrafts(vendors, events, 'Resume my photography quote').kind, 'none');
  assert.equal(matchSavedDrafts(vendors, events, 'Resume my brunch quote').kind, 'none');
  assert.equal(matchSavedDrafts(vendors, events, 'Resume the Garden Ceremony quote').kind, 'none');
  assert.equal(matchSavedDrafts([vendors[0]], events, 'Resume Grand Reception or Garden Ceremony').kind, 'none');
  assert.equal(matchSavedDrafts(vendors, events, 'Not for Grand Reception').kind, 'none');
  assert.equal(matchSavedDrafts(vendors, events, 'Compare quotes for Grand Reception').kind, 'none');
  assert.equal(matchSavedDrafts(vendors, events, 'Book Synthetic Grand Catering').kind, 'none');
  assert.equal(matchSavedDrafts(vendors, events, 'Pay the deposit').kind, 'none');
  assert.equal(matchSavedDrafts([], events, 'Resume my quote').kind, 'none');
});

test('Overview draft matcher rejects unmatched qualifiers and excludes matched event names from category detection', () => {
  const ws = createDemoWorkspace();
  const events = [
    { id: 'evt-grand', name: 'Grand Reception' },
    { id: 'evt-rehearsal', name: 'Rehearsal Dinner' },
  ];
  const baseDraft = { ...ws.vendors[0].quotes[0], approvalState: 'draft' as const };
  const sgc = {
    ...ws.vendors[0],
    id: 'v-sgc',
    name: 'Synthetic Grand Catering',
    category: 'catering' as const,
    eventIds: ['evt-grand'],
    archived: false,
    draftQuote: baseDraft,
  };
  const rdCatering = {
    ...ws.vendors[0],
    id: 'v-rd-catering',
    name: 'Bistro Catering',
    category: 'catering' as const,
    eventIds: ['evt-rehearsal'],
    archived: false,
    draftQuote: baseDraft,
  };
  const rdPhoto = {
    ...ws.vendors[0],
    id: 'v-rd-photo',
    name: 'Lens Studio',
    category: 'photography' as const,
    eventIds: ['evt-rehearsal'],
    archived: false,
    draftQuote: baseDraft,
  };

  // Unmatched explicit vendor or event qualifiers must not auto-open by category alone.
  assert.equal(matchSavedDrafts([sgc], events, 'Resume Rose Catering').kind, 'none');
  assert.equal(matchSavedDrafts([sgc], events, 'Resume my catering quote for brunch').kind, 'none');
  assert.equal(matchSavedDrafts([sgc, rdCatering], events, 'Resume Rose Catering').kind, 'none');
  const validCategoryOnly = matchSavedDrafts([sgc], events, 'Resume my catering quote');
  assert.equal(validCategoryOnly.kind, 'single');
  if (validCategoryOnly.kind === 'single') assert.equal(validCategoryOnly.draft.vendorId, 'v-sgc');

  // Matched event name ("Rehearsal Dinner") must not supply the catering category ("dinner").
  const rdBoth = matchSavedDrafts([rdCatering, rdPhoto], events, 'Resume the Rehearsal Dinner quote');
  assert.equal(rdBoth.kind, 'multiple');
  if (rdBoth.kind === 'multiple') {
    assert.deepEqual(rdBoth.matches.map((m) => m.vendorId), ['v-rd-catering', 'v-rd-photo']);
  }

  const rdPhotoOnly = matchSavedDrafts([rdPhoto], events, 'Resume the Rehearsal Dinner quote');
  assert.equal(rdPhotoOnly.kind, 'single');
  if (rdPhotoOnly.kind === 'single') assert.equal(rdPhotoOnly.draft.vendorId, 'v-rd-photo');

  const rdExplicitCatering = matchSavedDrafts([rdCatering, rdPhoto], events, 'Resume the catering quote for Rehearsal Dinner');
  assert.equal(rdExplicitCatering.kind, 'single');
  if (rdExplicitCatering.kind === 'single') assert.equal(rdExplicitCatering.draft.vendorId, 'v-rd-catering');

  // Partial event wording ("Rehearsal") falls back to manual choice rather than guessing.
  assert.equal(matchSavedDrafts([rdPhoto], events, 'Resume the Rehearsal quote').kind, 'none');

  // Overlapping partial vendor/event tokens ("Cedar Florals" vs "Cedar Reception") never auto-open the wrong vendor.
  const collisionEvents = [
    { id: 'evt-garden', name: 'Garden Ceremony' },
    { id: 'evt-cedar', name: 'Cedar Reception' },
  ];
  const cedarVendor = {
    ...sgc,
    id: 'v-cedar-florals',
    name: 'Cedar Florals Studio',
    category: 'decor' as const,
    eventIds: ['evt-garden'],
  };
  const roseVendor = {
    ...sgc,
    id: 'v-rose-florals',
    name: 'Rose Florals Studio',
    category: 'decor' as const,
    eventIds: ['evt-cedar'],
  };
  assert.equal(matchSavedDrafts([cedarVendor, roseVendor], collisionEvents, 'Resume Cedar Florals').kind, 'none');
  const exactVendorMatch = matchSavedDrafts([cedarVendor, roseVendor], collisionEvents, 'Resume Cedar Florals Studio');
  assert.equal(exactVendorMatch.kind, 'single');
  if (exactVendorMatch.kind === 'single') assert.equal(exactVendorMatch.draft.vendorId, 'v-cedar-florals');
  const exactEventMatch = matchSavedDrafts([cedarVendor, roseVendor], collisionEvents, 'Resume the Cedar Reception quote');
  assert.equal(exactEventMatch.kind, 'single');
  if (exactEventMatch.kind === 'single') assert.equal(exactEventMatch.draft.vendorId, 'v-rose-florals');

  // Exact vendor/event name collision falls back safely to manual choice.
  const sameNameEvents = [{ id: 'evt-rg', name: 'Rose Garden' }];
  const sameNameVendor = {
    ...sgc,
    id: 'v-rg',
    name: 'Rose Garden',
    category: 'venue' as const,
    eventIds: ['evt-rg'],
  };
  assert.equal(matchSavedDrafts([sameNameVendor], sameNameEvents, 'Resume Rose Garden').kind, 'none');
});

test('Overview draft matcher blocks silent auto-open on multi-category, multi-event, and multi-vendor alternatives', () => {
  const ws = createDemoWorkspace();
  const events = [
    { id: 'evt-grand', name: 'Grand Reception' },
    { id: 'evt-ceremony', name: 'Garden Ceremony' },
    { id: 'evt-day', name: 'Day Reception' },
  ];
  const baseDraft = { ...ws.vendors[0].quotes[0], approvalState: 'draft' as const };
  const sgc = {
    ...ws.vendors[0],
    id: 'v-sgc',
    name: 'Synthetic Grand Catering',
    category: 'catering' as const,
    eventIds: ['evt-grand'],
    archived: false,
    draftQuote: baseDraft,
  };
  const lens = {
    ...ws.vendors[0],
    id: 'v-lens',
    name: 'Lens Studio',
    category: 'photography' as const,
    eventIds: ['evt-ceremony'],
    archived: false,
    draftQuote: baseDraft,
  };
  const jazz = {
    ...ws.vendors[0],
    id: 'v-jazz',
    name: 'Jazz Quartet',
    category: 'entertainment' as const,
    eventIds: ['evt-grand'],
    archived: false,
    draftQuote: baseDraft,
  };
  const sharedFlorals = {
    ...ws.vendors[0],
    id: 'v-florals',
    name: 'Cedar Florals Draft',
    category: 'decor' as const,
    eventIds: ['evt-grand', 'evt-day'],
    archived: false,
    draftQuote: baseDraft,
  };

  // Multi-category requests must never auto-open a sole surviving category draft.
  assert.equal(matchSavedDrafts([sgc], events, 'Resume my catering or photography quote').kind, 'none');
  assert.equal(matchSavedDrafts([sgc], events, 'Resume my catering/photography quote').kind, 'none');
  assert.equal(matchSavedDrafts([sgc], events, 'Resume my catering and photography quotes').kind, 'none');

  const multiCategoryMatch = matchSavedDrafts([sgc, lens], events, 'Resume my catering or photography quote');
  assert.equal(multiCategoryMatch.kind, 'multiple');
  if (multiCategoryMatch.kind === 'multiple') {
    assert.deepEqual(multiCategoryMatch.matches.map((m) => m.vendorId), ['v-sgc', 'v-lens']);
  }

  // "live music" must match entertainment cleanly without tripping dj's "music", unless dj is also requested.
  const liveMusic = matchSavedDrafts([jazz], events, 'Resume my live music quote');
  assert.equal(liveMusic.kind, 'single');
  if (liveMusic.kind === 'single') assert.equal(liveMusic.draft.vendorId, 'v-jazz');
  assert.equal(matchSavedDrafts([jazz], events, 'Resume my live music or dj quote').kind, 'none');

  // Multi-event and multi-vendor requests fall back to manual choice when collapsing onto one draft.
  assert.equal(matchSavedDrafts([sgc], events, 'Resume Grand Reception and Garden Ceremony').kind, 'none');
  assert.equal(matchSavedDrafts([sgc], events, 'Resume Grand Reception/Garden Ceremony').kind, 'none');
  assert.equal(matchSavedDrafts([sharedFlorals], events, 'Resume Grand Reception and Day Reception').kind, 'none');
  assert.equal(
    matchSavedDrafts([sgc, lens], events, 'Resume Synthetic Grand Catering or Lens Studio for Grand Reception').kind,
    'none',
  );

  // Slash and shared-word partial event/vendor alternatives preserve manual fallback (while exact event OR shows both drafts).
  assert.equal(matchSavedDrafts([sgc], events, 'Resume Grand/Garden quote').kind, 'none');
  assert.equal(matchSavedDrafts([sgc, lens], events, 'Resume Grand/Garden quote').kind, 'none');
  assert.equal(matchSavedDrafts([sgc], events, 'Resume Grand, Garden quote').kind, 'none');
  assert.equal(matchSavedDrafts([sgc], events, 'Resume the reception quote').kind, 'none');
  const exactBothEvents = matchSavedDrafts([sgc, lens], events, 'Resume Grand Reception or Garden Ceremony');
  assert.equal(exactBothEvents.kind, 'multiple');
  if (exactBothEvents.kind === 'multiple') {
    assert.deepEqual(exactBothEvents.matches.map((m) => m.vendorId), ['v-sgc', 'v-lens']);
  }
  assert.equal(matchSavedDrafts([sharedFlorals], events, 'Resume Grand/Day quote').kind, 'none');

  const sangeetEvents = [...events, { id: 'evt-sangeet', name: 'Sangeet / Jaggo' }];
  const sangeetDraft = {
    ...ws.vendors[0],
    id: 'v-sangeet',
    name: 'Royal Tent Decor',
    category: 'decor' as const,
    eventIds: ['evt-sangeet'],
    archived: false,
    draftQuote: baseDraft,
  };
  const sangeetMatch = matchSavedDrafts([sangeetDraft], sangeetEvents, 'Resume Sangeet / Jaggo quote');
  assert.equal(sangeetMatch.kind, 'single');
  if (sangeetMatch.kind === 'single') assert.equal(sangeetMatch.draft.vendorId, 'v-sangeet');

  const bistroGrand = {
    ...ws.vendors[0],
    id: 'v-bistro',
    name: 'Bistro Catering',
    category: 'catering' as const,
    eventIds: ['evt-grand'],
    archived: false,
    draftQuote: baseDraft,
  };
  assert.equal(
    matchSavedDrafts([bistroGrand, lens], events, 'Resume Bistro/Lens for Grand Reception').kind,
    'none',
  );
});

test('Overview comparison matcher routes exact event+category, ambiguous choices, insufficient drafts, and leaves projected spend unchanged until Use for budget', () => {
  const ws = createDemoWorkspace();
  const events = [
    { ...ws.events[0], id: 'evt-grand', name: 'Grand Reception', guestCount: 100 },
    { ...ws.events[0], id: 'evt-rehearsal', name: 'Rehearsal Dinner', guestCount: 50 },
    { ...ws.events[0], id: 'evt-ceremony', name: 'Garden Ceremony', guestCount: 80 },
  ];
  const makeQuote = (id: string, amount: number, approvalState: 'approved' | 'draft') => ({
    ...ws.vendors[0].quotes[0],
    id,
    approvalState,
    currency: 'CAD' as const,
    taxHandling: 'included' as const,
    taxRate: 0,
    gratuityStatus: 'included' as const,
    gratuityPercent: null,
    packages: undefined,
    selectedPackageId: undefined,
    lineItems: [
      {
        id: `li-${id}`,
        label: 'Flat Package',
        pricingModel: 'flat' as const,
        unitPrice: amount,
        isFoodItem: true,
        sourceExcerpt: `Flat Package CAD $${amount}`,
      },
    ],
    addOns: [],
    unconfirmedFees: [],
    conflicts: [],
  });

  const catA = {
    ...ws.vendors[0],
    id: 'v-cat-a',
    name: 'Grand Feast Catering',
    category: 'catering' as const,
    status: 'Quoted' as const,
    eventIds: ['evt-grand'],
    archived: false,
    isPreferred: true,
    activeQuoteId: 'q-cat-a',
    quotes: [makeQuote('q-cat-a', 5000, 'approved')],
    draftQuote: undefined,
  };
  const catB = {
    ...ws.vendors[0],
    id: 'v-cat-b',
    name: 'Harbour Table Catering',
    category: 'catering' as const,
    status: 'Quoted' as const,
    eventIds: ['evt-grand'],
    archived: false,
    isPreferred: false,
    activeQuoteId: 'q-cat-b',
    quotes: [makeQuote('q-cat-b', 6200, 'approved')],
    draftQuote: undefined,
  };
  const catDeclined = {
    ...catB,
    id: 'v-cat-declined',
    name: 'Declined Caterer',
    status: 'Declined' as const,
  };
  const photoReviewed = {
    ...ws.vendors[0],
    id: 'v-photo-reviewed',
    name: 'North Light Photo',
    category: 'photography' as const,
    status: 'Quoted' as const,
    eventIds: ['evt-rehearsal'],
    archived: false,
    isPreferred: true,
    activeQuoteId: 'q-photo-1',
    quotes: [makeQuote('q-photo-1', 1800, 'approved')],
    draftQuote: undefined,
  };
  const photoDraftOnly = {
    ...ws.vendors[0],
    id: 'v-photo-draft',
    name: 'Lens Studio',
    category: 'photography' as const,
    status: 'Researching' as const,
    eventIds: ['evt-rehearsal'],
    archived: false,
    isPreferred: false,
    activeQuoteId: undefined,
    quotes: [],
    draftQuote: makeQuote('q-photo-draft', 2100, 'draft'),
  };
  const venueA = {
    ...ws.vendors[0],
    id: 'v-venue-a',
    name: 'Atrium Hall',
    category: 'venue' as const,
    status: 'Quoted' as const,
    eventIds: ['evt-grand'],
    archived: false,
    isPreferred: true,
    activeQuoteId: 'q-venue-a',
    quotes: [makeQuote('q-venue-a', 9000, 'approved')],
    draftQuote: undefined,
  };
  const venueB = {
    ...ws.vendors[0],
    id: 'v-venue-b',
    name: 'Conservatory Hall',
    category: 'venue' as const,
    status: 'Quoted' as const,
    eventIds: ['evt-grand'],
    archived: false,
    isPreferred: false,
    activeQuoteId: 'q-venue-b',
    quotes: [makeQuote('q-venue-b', 10500, 'approved')],
    draftQuote: undefined,
  };

  const vendors = [catA, catB, catDeclined, photoReviewed, photoDraftOnly, venueA, venueB];

  // Eligibility matches buildVendorComparison: declined and draft-only vendors are excluded.
  const groups = getComparisonGroups(vendors, events);
  assert.deepEqual(
    groups.map((g) => `${g.eventId}:${g.category}:${g.eligibleCount}`),
    ['evt-grand:venue:2', 'evt-grand:catering:2'],
  );

  // Clear exact request opens the single comparison group.
  const clear = matchOverviewRequest(vendors, events, 'Compare my catering quotes for Grand Reception');
  assert.equal(clear.mode, 'compare');
  assert.equal(clear.outcome.kind, 'single');
  if (clear.mode === 'compare' && clear.outcome.kind === 'single') {
    assert.equal(clear.outcome.group.eventId, 'evt-grand');
    assert.equal(clear.outcome.group.category, 'catering');
    assert.equal(clear.outcome.group.eligibleCount, 2);
  }

  // Category-only opens when only one event has >= 2 eligible quotes.
  const categoryOnly = matchComparisonRequest(vendors, events, 'Compare my catering quotes');
  assert.equal(categoryOnly.kind, 'single');
  if (categoryOnly.kind === 'single') assert.equal(categoryOnly.group.eventId, 'evt-grand');

  // Ambiguous request matching multiple comparison groups returns a choice list.
  const ambiguousEvent = matchComparisonRequest(vendors, events, 'Compare quotes for Grand Reception');
  assert.equal(ambiguousEvent.kind, 'multiple');
  if (ambiguousEvent.kind === 'multiple') {
    assert.deepEqual(
      ambiguousEvent.matches.map((g) => `${g.eventId}:${g.category}`),
      ['evt-grand:venue', 'evt-grand:catering'],
    );
  }

  const genericCompare = matchComparisonRequest(vendors, events, 'Compare my quotes');
  assert.equal(genericCompare.kind, 'multiple');
  if (genericCompare.kind === 'multiple') assert.equal(genericCompare.matches.length, 2);

  // One reviewed quote + one incomplete draft explains what's missing and surfaces the relevant draft.
  const insufficientPhoto = matchComparisonRequest(vendors, events, 'Compare my photography quotes for Rehearsal Dinner');
  assert.equal(insufficientPhoto.kind, 'insufficient');
  if (insufficientPhoto.kind === 'insufficient') {
    assert.equal(insufficientPhoto.eligibleCount, 1);
    assert.equal(insufficientPhoto.eventId, 'evt-rehearsal');
    assert.equal(insufficientPhoto.category, 'photography');
    assert.deepEqual(insufficientPhoto.relevantDrafts.map((d) => d.vendorId), ['v-photo-draft']);
  }

  // Matched full event name ("Rehearsal Dinner") must not supply catering ("dinner").
  const rehearsalGeneric = matchComparisonRequest(vendors, events, 'Compare quotes for Rehearsal Dinner');
  assert.equal(rehearsalGeneric.kind, 'insufficient');
  if (rehearsalGeneric.kind === 'insufficient') {
    assert.equal(rehearsalGeneric.eventId, 'evt-rehearsal');
    assert.equal(rehearsalGeneric.category, undefined);
    assert.equal(rehearsalGeneric.eligibleCount, 1);
    assert.deepEqual(rehearsalGeneric.relevantDrafts.map((d) => d.vendorId), ['v-photo-draft']);
  }

  // Conservative exact-match & ambiguity guards.
  assert.equal(matchComparisonRequest(vendors, events, 'Compare Rose Catering for Grand Reception').kind, 'none');
  assert.equal(matchComparisonRequest(vendors, events, 'Compare my catering quotes for brunch').kind, 'none');
  assert.equal(matchComparisonRequest(vendors, events, 'Compare Grand/Garden quotes').kind, 'none');
  assert.equal(
    matchComparisonRequest(vendors, events, 'Compare my catering or photography quotes for Grand Reception').kind,
    'none',
  );
  const twoValidOr = matchComparisonRequest(vendors, events, 'Compare my venue or catering quotes for Grand Reception');
  assert.equal(twoValidOr.kind, 'multiple');
  if (twoValidOr.kind === 'multiple') assert.equal(twoValidOr.matches.length, 2);
  assert.equal(matchComparisonRequest(vendors, events, 'Compare and book my catering quotes').kind, 'none');
  assert.equal(matchComparisonRequest(vendors, events, 'Compare and resume my catering quotes').kind, 'none');
  assert.equal(matchComparisonRequest(vendors, events, 'Compare not for Grand Reception').kind, 'none');
  assert.equal(matchComparisonRequest(vendors, events, 'Compare my catering drafts for Grand Reception').kind, 'none');

  // Alternate unsaved package previews in vendor comparison must be distinguished from the saved budget package.
  assert.equal(isUnsavedComparisonPackagePreview('vendors', 'pkg-gold', 'pkg-silver'), true);
  assert.equal(isUnsavedComparisonPackagePreview('vendors', 'pkg-gold', null), true);
  assert.equal(isUnsavedComparisonPackagePreview('vendors', 'pkg-silver', 'pkg-silver'), false);
  assert.equal(isUnsavedComparisonPackagePreview('vendors', undefined, undefined), false);
  assert.equal(isUnsavedComparisonPackagePreview('packages', 'pkg-gold', 'pkg-silver'), false);

  // Opening comparison leaves projected spend unchanged; explicit Use for budget changes projected spend by exact difference ($1,200).
  const isolatedWs = {
    ...ws,
    events,
    vendors: [catA, catB],
    manualExpenses: [],
    payments: [],
  };
  const before = calculateWorkspaceFinancials(isolatedWs).projectedSpend;
  assert.equal(before, 5000);
  const opened = matchOverviewRequest(isolatedWs.vendors, isolatedWs.events, 'Compare my catering quotes for Grand Reception');
  assert.equal(opened.mode, 'compare');
  assert.equal(opened.outcome.kind, 'single');
  assert.equal(calculateWorkspaceFinancials(isolatedWs).projectedSpend, 5000);

  const switched = applySetPreferredVendor(isolatedWs, 'v-cat-b');
  assert.equal(switched.blockingReason, undefined);
  const after = calculateWorkspaceFinancials(switched.workspace).projectedSpend;
  assert.equal(after, 6200);
  assert.equal(after - before, 1200);
});

test('issue #56: Quote Review percentage target picker handles manual & imported charges, package scoping, draft resume, and unconfirmed fee bases', () => {
  const ws = createDemoWorkspace();
  const baseEvent = ws.events[0];
  const makeBaseDraft = (): Quote => ({
    ...createManualQuoteDraft({ sourceType: 'pasted_message', sourceChannel: 'Email', sourceText: 'Manual quote' }),
    currency: 'CAD',
    currencySource: 'user_confirmed',
    taxHandling: 'included',
    gratuityStatus: 'included',
    gratuityPercent: null,
    lineItems: [
      {
        id: 'li-floral',
        label: 'Floral Arrangement',
        pricingModel: 'flat',
        unitPrice: 1000,
      },
      {
        id: 'li-dj',
        label: 'DJ Package',
        pricingModel: 'flat',
        unitPrice: 2000,
      },
      {
        id: 'li-pct',
        label: 'Service Surcharge',
        pricingModel: 'percentage',
        unitPrice: 10,
        percentageBasis: 'specific_line_items',
      },
    ],
  });

  // 1. Repro condition: Specific line items with no targets selected is unresolved and blocks approval.
  let quote: Quote = makeBaseDraft();
  let calc = calculateQuoteFinancials(quote, ws.events, [baseEvent.id]);
  assert.equal(calc.unresolvedPercentageCount, 1);
  assert.equal(calc.canApprove, false);
  assert.equal(calc.blockingReasons.some((r) => r.includes('percentage-based charge')), true);
  const candidates = getPercentageTargetCandidates(quote, calc);
  assert.deepEqual(
    candidates.map((c) => `${c.label}:${c.amount}`),
    ['Floral Arrangement:1000', 'DJ Package:2000'],
  );
  const scoped = getScopedPercentageItems(quote, calc, candidates);
  assert.deepEqual(scoped.unresolvedLineItems.map((i) => i.id), ['li-pct']);

  // Incomplete draft can be saved without affecting workspace projected spend.
  const baselineSpend = calculateWorkspaceFinancials(ws).projectedSpend;
  const savedIncomplete = applySaveDraftQuote(
    ws,
    null,
    {
      name: 'Manual Target Test Vendor',
      category: 'decor',
      location: 'Toronto, ON',
      eventIds: [baseEvent.id],
      status: 'Researching',
      isPreferred: false,
      contactName: '',
      contactEmail: '',
      contactPhone: '',
      notes: '',
    },
    quote,
    'manual-target-test',
  );
  assert.equal(calculateWorkspaceFinancials(savedIncomplete.workspace).projectedSpend, baselineSpend);
  const savedVendor = savedIncomplete.workspace.vendors.find((v) => v.name === 'Manual Target Test Vendor');
  assert.ok(savedVendor);

  // 2. Selecting Floral Arrangement ($1,000) yields $100 surcharge; untargeted $2,000 item contributes $0 -> $3,100 total.
  const floralCandidate = candidates.find((c) => c.label === 'Floral Arrangement')!;
  const djCandidate = candidates.find((c) => c.label === 'DJ Package')!;
  let toggleResult = togglePercentageTarget(quote.lineItems[2].percentageTargetLabels, floralCandidate, candidates);
  assert.equal(toggleResult.safe, true);
  let targetLabels = toggleResult.nextTargetLabels;
  assert.deepEqual(targetLabels, ['Floral Arrangement']);
  quote = {
    ...quote,
    lineItems: quote.lineItems.map((li) => (li.id === 'li-pct' ? { ...li, percentageTargetLabels: targetLabels } : li)),
  };
  calc = calculateQuoteFinancials(quote, ws.events, [baseEvent.id]);
  assert.equal(calc.unresolvedPercentageCount, 0);
  assert.equal(calc.canApprove, true);
  assert.equal(calc.estimatedAllInTotal, 3100);
  const pctBreakdown = calc.lineItemBreakdowns.find((b) => b.id === 'li-pct');
  assert.equal(pctBreakdown?.amount, 100);

  // 3. Selected targets survive draft save, reload/resume, and preserve the exact $3,100 total.
  const savedComplete = applySaveDraftQuote(
    savedIncomplete.workspace,
    savedVendor.id,
    null,
    quote,
    savedVendor.name,
  );
  const resumedDraft = savedComplete.workspace.vendors.find((v) => v.id === savedVendor.id)?.draftQuote;
  assert.ok(resumedDraft);
  assert.deepEqual(resumedDraft.lineItems.find((li) => li.id === 'li-pct')?.percentageTargetLabels, ['Floral Arrangement']);
  const resumedCalc = calculateQuoteFinancials(resumedDraft, ws.events, [baseEvent.id]);
  assert.equal(resumedCalc.unresolvedPercentageCount, 0);
  assert.equal(resumedCalc.estimatedAllInTotal, 3100);
  const resumedState = getPercentageTargetSelectionState(
    resumedDraft.lineItems.find((li) => li.id === 'li-pct')?.percentageTargetLabels,
    getPercentageTargetCandidates(resumedDraft, resumedCalc),
  );
  assert.equal(resumedState.selectedKeys.has('line:li-floral'), true);

  // 4. User can edit targets later: add DJ Package (+$200 -> $300 surcharge), uncheck Floral (-$100 -> $200), clear invalid target, or switch to Confirmed custom amount.
  toggleResult = togglePercentageTarget(targetLabels, djCandidate, candidates);
  assert.equal(toggleResult.safe, true);
  targetLabels = toggleResult.nextTargetLabels;
  assert.deepEqual(targetLabels, ['Floral Arrangement', 'DJ Package']);
  quote = {
    ...quote,
    lineItems: quote.lineItems.map((li) => (li.id === 'li-pct' ? { ...li, percentageTargetLabels: targetLabels } : li)),
  };
  assert.equal(calculateQuoteFinancials(quote, ws.events, [baseEvent.id]).estimatedAllInTotal, 3300);

  toggleResult = togglePercentageTarget(targetLabels, floralCandidate, candidates);
  assert.equal(toggleResult.safe, true);
  targetLabels = toggleResult.nextTargetLabels;
  assert.deepEqual(targetLabels, ['DJ Package']);
  quote = {
    ...quote,
    lineItems: quote.lineItems.map((li) => (li.id === 'li-pct' ? { ...li, percentageTargetLabels: targetLabels } : li)),
  };
  assert.equal(calculateQuoteFinancials(quote, ws.events, [baseEvent.id]).estimatedAllInTotal, 3200);

  // Imported partial substring label ("floral") matches multiple floral items and can be cleanly unchecked individually.
  const multiFloralQuote: Quote = {
    ...quote,
    lineItems: [
      { id: 'li-f1', label: 'Floral Arch', pricingModel: 'flat', unitPrice: 1000 },
      { id: 'li-f2', label: 'Floral Centerpieces', pricingModel: 'flat', unitPrice: 500 },
      { ...quote.lineItems[2], percentageTargetLabels: ['floral'] },
    ],
  };
  const multiCalc = calculateQuoteFinancials(multiFloralQuote, ws.events, [baseEvent.id]);
  assert.equal(multiCalc.lineItemBreakdowns.find((b) => b.id === 'li-pct')?.amount, 150);
  const multiCandidates = getPercentageTargetCandidates(multiFloralQuote, multiCalc);
  const afterUncheckCenterpieces = togglePercentageTarget(
    ['floral'],
    multiCandidates.find((c) => c.label === 'Floral Centerpieces')!,
    multiCandidates,
  );
  assert.equal(afterUncheckCenterpieces.safe, true);
  assert.deepEqual(afterUncheckCenterpieces.nextTargetLabels, ['Floral Arch']);

  // Deleted / missing target stays unresolved & blocks approval; clearing invalid target removes stale text.
  const missingTargetQuote: Quote = {
    ...quote,
    lineItems: quote.lineItems.map((li) =>
      li.id === 'li-pct' ? { ...li, percentageTargetLabels: ['Removed Line Item'] } : li,
    ),
  };
  const missingCalc = calculateQuoteFinancials(missingTargetQuote, ws.events, [baseEvent.id]);
  assert.equal(missingCalc.unresolvedPercentageCount, 1);
  assert.equal(missingCalc.canApprove, false);
  const missingState = getPercentageTargetSelectionState(['Removed Line Item'], candidates);
  assert.deepEqual(missingState.unmatchedTargets, ['Removed Line Item']);
  assert.equal(clearUnmatchedPercentageTargets(['Removed Line Item'], candidates), undefined);

  // Confirmed custom amount ($3,000 basis -> $300 surcharge -> $3,300 total).
  const customQuote: Quote = {
    ...missingTargetQuote,
    lineItems: quote.lineItems.map((li) =>
      li.id === 'li-pct'
        ? { ...li, percentageBasis: 'custom_amount', customBasisAmount: 3000 }
        : li,
    ),
  };
  const customCalc = calculateQuoteFinancials(customQuote, ws.events, [baseEvent.id]);
  assert.equal(customCalc.unresolvedPercentageCount, 0);
  assert.equal(customCalc.canApprove, true);
  assert.equal(customCalc.lineItemBreakdowns.find((b) => b.id === 'li-pct')?.amount, 300);

  // 5. Package scoping: multi-package quote exposes only quote-wide + selected package items, flags cross-package targets.
  const multiPkgQuote: Quote = {
    ...createManualQuoteDraft({ sourceType: 'pasted_message', sourceChannel: 'Email', sourceText: 'Packages quote' }),
    currency: 'CAD',
    currencySource: 'user_confirmed',
    taxHandling: 'included',
    gratuityStatus: 'included',
    gratuityPercent: null,
    selectedPackageId: 'pkg-silver',
    packages: [
      {
        id: 'pkg-silver',
        name: 'Silver Tier',
        pricingModel: 'flat',
        unitPrice: 1000,
        inclusions: [],
      },
      {
        id: 'pkg-gold',
        name: 'Gold Tier',
        pricingModel: 'flat',
        unitPrice: 2000,
        inclusions: [],
      },
    ],
    lineItems: [
      { id: 'li-gold-extra', label: 'Gold Lounge', pricingModel: 'flat', unitPrice: 400, packageId: 'pkg-gold' },
      {
        id: 'li-pkg-pct',
        label: 'Staffing Surcharge',
        pricingModel: 'percentage',
        unitPrice: 10,
        percentageBasis: 'specific_line_items',
        percentageTargetLabels: ['Silver Tier'],
      },
    ],
  };
  const silverCalc = calculateQuoteFinancials(multiPkgQuote, ws.events, [baseEvent.id]);
  const silverCandidates = getPercentageTargetCandidates(multiPkgQuote, silverCalc);
  assert.deepEqual(silverCandidates.map((c) => c.label), ['Silver Tier']);
  assert.equal(isItemScopedToOtherPackage(multiPkgQuote, 'pkg-gold'), true);
  assert.equal(isItemScopedToOtherPackage(multiPkgQuote, 'pkg-silver'), false);
  assert.equal(silverCalc.lineItemBreakdowns.find((b) => b.id === 'li-pkg-pct')?.amount, 100);

  // Switching to Gold Tier leaves "Silver Tier" out of scope and blocks approval.
  const switchedToGold: Quote = { ...multiPkgQuote, selectedPackageId: 'pkg-gold' };
  const goldCalc = calculateQuoteFinancials(switchedToGold, ws.events, [baseEvent.id]);
  assert.equal(goldCalc.unresolvedPercentageCount, 1);
  const goldCandidates = getPercentageTargetCandidates(switchedToGold, goldCalc);
  assert.deepEqual(goldCandidates.map((c) => c.label), ['Gold Tier', 'Gold Lounge']);
  assert.deepEqual(getPercentageTargetSelectionState(['Silver Tier'], goldCandidates).unmatchedTargets, ['Silver Tier']);

  // 6. Targeting an unconfirmed fee (Bartender) keeps percentage unresolved -> $500 gives $50/$550 -> waived gives $0/$0.
  const feeQuote: Quote = {
    ...createManualQuoteDraft({ sourceType: 'pasted_message', sourceChannel: 'Email', sourceText: 'Bartender quote' }),
    currency: 'CAD',
    currencySource: 'user_confirmed',
    taxHandling: 'included',
    gratuityStatus: 'included',
    gratuityPercent: null,
    lineItems: [
      {
        id: 'li-bar-pct',
        label: '10% Staffing Surcharge',
        pricingModel: 'percentage',
        unitPrice: 10,
        percentageBasis: 'specific_line_items',
        percentageTargetLabels: ['Bartender Fee'],
      },
    ],
    unconfirmedFees: [
      {
        id: 'fee-bar',
        label: 'Bartender Fee',
        description: 'Two bartenders',
        status: 'unconfirmed',
        mandatory: true,
      },
    ],
  };
  let feeCalc = calculateQuoteFinancials(feeQuote, ws.events, [baseEvent.id]);
  assert.equal(feeCalc.unresolvedMandatoryFeesCount, 1);
  assert.equal(feeCalc.unresolvedPercentageCount, 1);
  assert.equal(feeCalc.canApprove, false);
  const feeState = getPercentageTargetSelectionState(
    ['Bartender Fee'],
    getPercentageTargetCandidates(feeQuote, feeCalc),
  );
  assert.deepEqual(feeState.unconfirmedSelectedLabels, ['Bartender Fee']);

  const confirmedFeeQuote: Quote = {
    ...feeQuote,
    unconfirmedFees: [{ ...feeQuote.unconfirmedFees[0], status: 'confirmed_amount', confirmedAmount: 500 }],
  };
  feeCalc = calculateQuoteFinancials(confirmedFeeQuote, ws.events, [baseEvent.id]);
  assert.equal(feeCalc.unresolvedMandatoryFeesCount, 0);
  assert.equal(feeCalc.unresolvedPercentageCount, 0);
  assert.equal(feeCalc.canApprove, true);
  assert.equal(feeCalc.estimatedAllInTotal, 550);

  const waivedFeeQuote: Quote = {
    ...feeQuote,
    unconfirmedFees: [{ ...feeQuote.unconfirmedFees[0], status: 'waived_or_included', confirmedAmount: 0 }],
  };
  feeCalc = calculateQuoteFinancials(waivedFeeQuote, ws.events, [baseEvent.id]);
  assert.equal(feeCalc.unresolvedMandatoryFeesCount, 0);
  assert.equal(feeCalc.unresolvedPercentageCount, 0);
  assert.equal(feeCalc.canApprove, true);
  assert.equal(feeCalc.estimatedAllInTotal, 0);
});

test('PR #68 Codex P1: percentage target picker blocks unsafe overlapping or duplicate label selections without silently overcharging', () => {
  const ws = createDemoWorkspace();
  const baseEvent = ws.events[0];
  const baselineSpend = calculateWorkspaceFinancials(ws).projectedSpend;

  // 1. Overlapping labels: Flowers ($1,000), Flowers delivery ($200), and a 10% charge.
  const overlappingQuote: Quote = {
    ...createManualQuoteDraft({
      sourceType: 'pasted_message',
      sourceChannel: 'Manual',
      sourceText: 'Flowers $1,000, Flowers delivery $200, 10% service charge',
    }),
    currency: 'CAD',
    taxHandling: 'included',
    taxPercent: 0,
    lineItems: [
      { id: 'li-flowers', label: 'Flowers', pricingModel: 'flat', unitPrice: 1000 },
      { id: 'li-delivery', label: 'Flowers delivery', pricingModel: 'flat', unitPrice: 200 },
      {
        id: 'li-pct',
        label: 'Service Charge',
        pricingModel: 'percentage',
        unitPrice: 10,
        percentageBasis: 'specific_line_items',
      },
    ],
  };

  const overlapCalc = calculateQuoteFinancials(overlappingQuote, ws.events, [baseEvent.id]);
  const overlapCandidates = getPercentageTargetCandidates(overlappingQuote, overlapCalc);
  const flowersCand = overlapCandidates.find((c) => c.key === 'line:li-flowers')!;
  const deliveryCand = overlapCandidates.find((c) => c.key === 'line:li-delivery')!;

  // Selecting Flowers alone MUST NOT store ['Flowers'] (which would silently calculate $120).
  const selectFlowersAlone = togglePercentageTarget(undefined, flowersCand, overlapCandidates);
  assert.equal(selectFlowersAlone.safe, false);
  assert.equal(selectFlowersAlone.nextTargetLabels, undefined);
  assert.deepEqual(selectFlowersAlone.extraMatchedLabels, ['Flowers delivery']);
  assert.match(selectFlowersAlone.conflictReason ?? '', /Flowers delivery/);
  assert.match(selectFlowersAlone.conflictReason ?? '', /Confirmed custom amount/);

  const stillUnresolvedQuote: Quote = {
    ...overlappingQuote,
    lineItems: overlappingQuote.lineItems.map((li) =>
      li.id === 'li-pct' ? { ...li, percentageTargetLabels: selectFlowersAlone.nextTargetLabels } : li,
    ),
  };
  const stillUnresolvedCalc = calculateQuoteFinancials(stillUnresolvedQuote, ws.events, [baseEvent.id]);
  assert.equal(stillUnresolvedCalc.unresolvedPercentageCount, 1);
  assert.equal(stillUnresolvedCalc.canApprove, false);
  assert.equal(stillUnresolvedCalc.lineItemBreakdowns.find((b) => b.id === 'li-pct')?.amount, null);

  // Incomplete draft can still be saved without altering projected spend.
  const savedIncomplete = applySaveDraftQuote(
    ws,
    null,
    {
      name: 'Overlapping Floral Studio',
      category: 'decor',
      location: 'Toronto, ON',
      eventIds: [baseEvent.id],
      status: 'Researching',
      isPreferred: false,
      contactName: '',
      contactEmail: '',
      contactPhone: '',
      notes: '',
    },
    stillUnresolvedQuote,
    'overlapping-floral-draft',
  );
  assert.equal(calculateWorkspaceFinancials(savedIncomplete.workspace).projectedSpend, baselineSpend);

  // Switching to Confirmed custom amount ($1,000) yields $100 charge -> $1,300 total and enables approval.
  const customBasisQuote: Quote = {
    ...stillUnresolvedQuote,
    lineItems: stillUnresolvedQuote.lineItems.map((li) =>
      li.id === 'li-pct'
        ? { ...li, percentageBasis: 'custom_amount', percentageTargetLabels: undefined, customBasisAmount: 1000 }
        : li,
    ),
  };
  const customBasisCalc = calculateQuoteFinancials(customBasisQuote, ws.events, [baseEvent.id]);
  assert.equal(customBasisCalc.unresolvedPercentageCount, 0);
  assert.equal(customBasisCalc.canApprove, true);
  assert.equal(customBasisCalc.lineItemBreakdowns.find((b) => b.id === 'li-pct')?.amount, 100);
  assert.equal(customBasisCalc.estimatedAllInTotal, 1300);

  // Imported/saved substring target ['Flowers'] keeps compatibility ($120), while unchecking delivery refuses to silently stay at $120.
  const importedOverlapQuote: Quote = {
    ...overlappingQuote,
    lineItems: overlappingQuote.lineItems.map((li) =>
      li.id === 'li-pct' ? { ...li, percentageTargetLabels: ['Flowers'] } : li,
    ),
  };
  assert.equal(
    calculateQuoteFinancials(importedOverlapQuote, ws.events, [baseEvent.id]).lineItemBreakdowns.find((b) => b.id === 'li-pct')?.amount,
    120,
  );
  const uncheckDelivery = togglePercentageTarget(['Flowers'], deliveryCand, overlapCandidates);
  assert.equal(uncheckDelivery.safe, false);
  assert.equal(uncheckDelivery.nextTargetLabels, undefined);

  // Selecting only the longer label ("Flowers delivery") is exact ($20), and adding "Flowers" explicitly targets both ($120).
  const selectDeliveryAlone = togglePercentageTarget(undefined, deliveryCand, overlapCandidates);
  assert.equal(selectDeliveryAlone.safe, true);
  assert.deepEqual(selectDeliveryAlone.nextTargetLabels, ['Flowers delivery']);
  const selectBoth = togglePercentageTarget(selectDeliveryAlone.nextTargetLabels, flowersCand, overlapCandidates);
  assert.equal(selectBoth.safe, true);
  assert.deepEqual(selectBoth.nextTargetLabels, ['Flowers', 'Flowers delivery']);

  // 2. Duplicate labels: two distinct "Flowers" rows ($1,000 and $200).
  const duplicateLabelQuote: Quote = {
    ...overlappingQuote,
    lineItems: [
      { id: 'li-dup-1', label: 'Flowers', pricingModel: 'flat', unitPrice: 1000 },
      { id: 'li-dup-2', label: 'Flowers', pricingModel: 'flat', unitPrice: 200 },
      {
        id: 'li-pct',
        label: 'Service Charge',
        pricingModel: 'percentage',
        unitPrice: 10,
        percentageBasis: 'specific_line_items',
      },
    ],
  };
  const dupCalc = calculateQuoteFinancials(duplicateLabelQuote, ws.events, [baseEvent.id]);
  const dupCandidates = getPercentageTargetCandidates(duplicateLabelQuote, dupCalc);
  assert.equal(dupCandidates.length, 2);
  assert.deepEqual(
    dupCandidates.map((c) => `${c.key}:${c.label}:${c.amount}`),
    ['line:li-dup-1:Flowers:1000', 'line:li-dup-2:Flowers:200'],
  );
  const selectFirstDuplicate = togglePercentageTarget(undefined, dupCandidates[0], dupCandidates);
  assert.equal(selectFirstDuplicate.safe, false);
  assert.equal(selectFirstDuplicate.nextTargetLabels, undefined);
  assert.match(selectFirstDuplicate.conflictReason ?? '', /another item also uses the label "Flowers"/i);

  // 3. Ordinary non-overlapping selection: "Centerpieces" ($1,000) and "Delivery" ($200).
  const ordinaryQuote: Quote = {
    ...overlappingQuote,
    lineItems: [
      { id: 'li-ord-1', label: 'Centerpieces', pricingModel: 'flat', unitPrice: 1000 },
      { id: 'li-ord-2', label: 'Delivery', pricingModel: 'flat', unitPrice: 200 },
      {
        id: 'li-pct',
        label: 'Service Charge',
        pricingModel: 'percentage',
        unitPrice: 10,
        percentageBasis: 'specific_line_items',
      },
    ],
  };
  const ordCalc = calculateQuoteFinancials(ordinaryQuote, ws.events, [baseEvent.id]);
  const ordCandidates = getPercentageTargetCandidates(ordinaryQuote, ordCalc);
  const selectCenterpieces = togglePercentageTarget(undefined, ordCandidates[0], ordCandidates);
  assert.equal(selectCenterpieces.safe, true);
  assert.deepEqual(selectCenterpieces.nextTargetLabels, ['Centerpieces']);
  const ordResolvedCalc = calculateQuoteFinancials(
    {
      ...ordinaryQuote,
      lineItems: ordinaryQuote.lineItems.map((li) =>
        li.id === 'li-pct' ? { ...li, percentageTargetLabels: selectCenterpieces.nextTargetLabels } : li,
      ),
    },
    ws.events,
    [baseEvent.id],
  );
  assert.equal(ordResolvedCalc.unresolvedPercentageCount, 0);
  assert.equal(ordResolvedCalc.canApprove, true);
  assert.equal(ordResolvedCalc.lineItemBreakdowns.find((b) => b.id === 'li-pct')?.amount, 100);
  assert.equal(ordResolvedCalc.estimatedAllInTotal, 1300);
});

test('confirmed fees reconcile with both explicit gratuity bases and an unknown basis stays blocked', () => {
  const ws = createDemoWorkspace();
  const event = { ...ws.events[0], guestCount: 120 };
  const payload = {
    quote: {
      vendorName: 'Synthetic venue', category: 'venue', events: ['Reception'],
      currency: 'CAD', taxStatus: 'excluded', taxPercent: 13, gratuityStatus: 'excluded', gratuityPercent: 18,
      quoteKind: 'personalized',
      lineItems: [{ label: 'Dinner', pricingType: 'per_person', amount: 80, isFoodItem: true, sourceExcerpt: 'Dinner $80 per person' }],
      openQuestions: [],
    },
  } as const;
  const input = { sourceType: 'pasted_message' as const, sourceChannel: 'Email', rawText: 'Dinner $80 per person; 18% gratuity plus 13% tax.' };
  const imported = mapBackendExtractionToFrontendResult({ session: { draftQuote: payload.quote } } as unknown as Parameters<typeof mapBackendExtractionToFrontendResult>[0], input);
  assert.deepEqual(imported.suggestedEventNames, ['Reception']);
  const quote = {
    ...imported.quote,
    unconfirmedFees: [
      { id: 'bar', label: 'Bartender', description: '', status: 'confirmed_amount' as const, mandatory: true, confirmedAmount: 400 },
      { id: 'av', label: 'AV', description: '', status: 'confirmed_amount' as const, mandatory: true, confirmedAmount: 450 },
    ],
  };
  const calculate = (candidate: Quote) => calculateQuoteFinancials(candidate, [event], [event.id]);
  assert.equal(quote.gratuityBasis, 'unknown');
  assert.equal(calculate(quote).canApprove, false);
  assert.equal(calculate(quote).gratuityUnresolved, true);
  for (const [basis, total] of [['food_subtotal', 13761.14], ['entire_subtotal', 13934.03]] as const) {
    const resolved = { ...quote, gratuityBasis: basis };
    const result = calculate(resolved);
    assert.equal(result.estimatedAllInTotal, total);
    assert.equal(result.canApprove, true);
    assert.deepEqual(result.confirmedFeeBreakdowns, [
      { id: 'bar', label: 'Bartender', amount: 400 }, { id: 'av', label: 'AV', amount: 450 },
    ]);
    assert.equal(result.confirmedFeeBreakdowns.reduce((sum, fee) => sum + fee.amount, 0), result.confirmedExtraFeesPreTax);
    const manual = makeCleanQuote({
      ...resolved, manualEntry: true, sourceText: '', lineItems: resolved.lineItems.map((line) => ({
        ...line, sourceExcerpt: undefined, evidenceId: undefined,
      })),
    });
    assert.equal(calculate(manual).estimatedAllInTotal, total);
  }
});

test('booking eligibility blocks per-guest quotes when event guest attendance is missing and allows flat-only quotes', () => {
  const demo = createDemoWorkspace();
  const eventId = 'evt-unknown-guests';
  const baseEvent = { ...demo.events[0]!, id: eventId, name: 'Reception', guestCount: null };
  const baseWs = { ...demo, events: [baseEvent], vendors: [], manualExpenses: [], payments: [], tasks: [] };
  const vendorDetails = {
    name: 'Garden Venue', category: 'venue' as const, eventIds: [eventId],
    location: 'Montréal, QC', contactName: '', contactEmail: '', contactPhone: '',
    status: 'Quoted' as const, isPreferred: true, notes: '',
  };
  const perGuestPlusFlat = makeCleanQuote({
    id: 'q-per-guest-missing',
    taxHandling: 'included',
    lineItems: [
      { id: 'li-pg', label: 'Plated dinner', pricingModel: 'per_person', unitPrice: 80 },
      { id: 'li-room', label: 'Room fee', pricingModel: 'flat', unitPrice: 300 },
    ],
  });

  // 1. $80/guest + $300 fixed fee with unknown attendance: saveable estimate, booking blocked cleanly
  const saved = applyApproveQuote(baseWs, null, vendorDetails, perGuestPlusFlat, 'ven-pg');
  assert.equal(saved.approved, true);
  const vendorMissing = saved.workspace.vendors[0]!;
  const partialCalc = calculateQuoteFinancials(perGuestPlusFlat, saved.workspace.events, [eventId]);
  assert.equal(partialCalc.guestCountMissing, true);
  assert.equal(partialCalc.isEstimateComplete, false);
  assert.equal(partialCalc.estimatedAllInTotal, 300);

  const blockedElig = getVendorBookingEligibility(vendorMissing, saved.workspace.events);
  assert.equal(blockedElig.canBook, false);
  assert.ok(blockedElig.blockingReasons.some((r) => /guest count/i.test(r)));

  const blockedBooking = applyConfirmBooking(saved.workspace, { vendorId: 'ven-pg', contractTotal: 300, milestones: [] });
  assert.equal(blockedBooking.booked, false);
  assert.equal(blockedBooking.workspace, saved.workspace);
  assert.deepEqual(blockedBooking.workspace.vendors, saved.workspace.vendors);
  assert.deepEqual(blockedBooking.workspace.payments, []);

  // 2. Same quote with 10 guests: booking eligible and canonical total = $1,100
  const eventsWith10 = [{ ...baseEvent, guestCount: 10 }];
  assert.equal(calculateQuoteFinancials(perGuestPlusFlat, eventsWith10, [eventId]).estimatedAllInTotal, 1100);
  assert.equal(getVendorBookingEligibility(vendorMissing, eventsWith10).canBook, true);
  const wsWith10 = { ...saved.workspace, events: eventsWith10 };
  const booked10 = applyConfirmBooking(wsWith10, {
    vendorId: 'ven-pg',
    contractTotal: 1100,
    milestones: [{ label: 'Contract', amount: 1100, dueDate: '', status: 'Date TBD', reminderEnabled: false }],
  });
  assert.equal(booked10.booked, true);
  assert.equal(booked10.workspace.vendors[0]?.bookedContractTotal, 1100);

  // 3. $300 flat-only quote with unknown attendance: booking remains eligible
  const flatOnly = makeCleanQuote({
    id: 'q-flat-only',
    taxHandling: 'included',
    lineItems: [{ id: 'li-room', label: 'Room fee', pricingModel: 'flat', unitPrice: 300 }],
  });
  const savedFlat = applyApproveQuote(baseWs, null, vendorDetails, flatOnly, 'ven-flat').workspace;
  assert.equal(getVendorBookingEligibility(savedFlat.vendors[0]!, savedFlat.events).canBook, true);
  const bookedFlat = applyConfirmBooking(savedFlat, {
    vendorId: 'ven-flat',
    contractTotal: 300,
    milestones: [{ label: 'Contract', amount: 300, dueDate: '', status: 'Date TBD', reminderEnabled: false }],
  });
  assert.equal(bookedFlat.booked, true);
  assert.equal(bookedFlat.workspace.vendors[0]?.bookedContractTotal, 300);
});

test('foreign-currency quotes stay preserved without becoming preferred, booked, or counted in domestic totals', () => {
  const demo = createDemoWorkspace();
  const evt = demo.events[0]!;
  const makeWs = (currency: 'CAD' | 'USD') => ({
    ...demo, currency, events: [evt], vendors: [], manualExpenses: [], payments: [], tasks: [],
  });
  const makeQuote = (currency: 'CAD' | 'USD', amount = 100) => makeCleanQuote({
    id: `q-${currency.toLowerCase()}`, currency, taxHandling: 'included',
    lineItems: [{ id: `li-${currency.toLowerCase()}`, label: 'Service fee', pricingModel: 'flat', unitPrice: amount }],
    evidenceSpans: [{ id: 'ev-fx', excerpt: `${currency} $${amount} flat fee`, sourceLabel: 'Email' }],
  });
  const vendorMeta = {
    name: 'Cross-Border Vendor', category: 'other' as const, eventIds: [evt.id], location: '',
    contactName: '', contactEmail: '', contactPhone: '', status: 'Quoted' as const, isPreferred: true, notes: '',
  };

  for (const [wsCurrency, quoteCurrency] of [['CAD', 'USD'], ['USD', 'CAD']] as const) {
    const quote = makeQuote(quoteCurrency, 100);
    const approved = applyApproveQuote(makeWs(wsCurrency), null, vendorMeta, quote, 'ven-fx');
    assert.equal(approved.approved, true);
    const savedVendor = approved.workspace.vendors[0]!;
    assert.equal(savedVendor.quotes[0]?.currency, quoteCurrency);
    assert.deepEqual(savedVendor.quotes[0]?.evidenceSpans, quote.evidenceSpans);
    assert.equal(savedVendor.isPreferred, false);

    const preferAttempt = applySetPreferredVendor(approved.workspace, 'ven-fx');
    assert.match(preferAttempt.blockingReason ?? '', new RegExp(`${quoteCurrency}.*${wsCurrency}.*convert`, 'i'));
    assert.deepEqual(preferAttempt.workspace, approved.workspace);

    const elig = getVendorBookingEligibility(savedVendor, approved.workspace.events, wsCurrency);
    assert.equal(elig.canBook, false);
    assert.match(elig.blockingReasons.join(' '), new RegExp(`${quoteCurrency}.*${wsCurrency}.*convert`, 'i'));

    const bookAttempt = applyConfirmBooking(approved.workspace, {
      vendorId: 'ven-fx', contractTotal: 100,
      milestones: [{ label: 'Full', amount: 100, dueDate: null, status: 'Date TBD', reminderEnabled: false }],
    });
    assert.equal(bookAttempt.booked, false);
    assert.deepEqual(bookAttempt.workspace, approved.workspace);

    const summary = calculateWorkspaceFinancials(approved.workspace);
    assert.deepEqual([summary.projectedSpend, summary.committedSpend, summary.paidToDate], [0, 0, 0]);
  }

  const matching = applyApproveQuote(makeWs('USD'), null, vendorMeta, makeQuote('USD', 100), 'ven-usd');
  assert.equal(matching.workspace.vendors[0]?.isPreferred, true);
  assert.equal(getVendorBookingEligibility(matching.workspace.vendors[0]!, matching.workspace.events, 'USD').canBook, true);
  const bookedMatching = applyConfirmBooking(matching.workspace, {
    vendorId: 'ven-usd', contractTotal: 100,
    milestones: [{ label: 'Full', amount: 100, dueDate: null, status: 'Date TBD', reminderEnabled: false }],
  });
  assert.equal(bookedMatching.booked, true);
  assert.equal(calculateWorkspaceFinancials(bookedMatching.workspace).committedSpend, 100);

  const domestic = applyApproveQuote(makeWs('CAD'), null, { ...vendorMeta, name: 'Local Vendor' }, makeQuote('CAD', 250), 'ven-cad').workspace;
  const legacyForeign: Vendor = {
    ...vendorMeta, id: 'ven-legacy-usd', name: 'Legacy US Vendor', status: 'Booked', isPreferred: true,
    bookedContractTotal: 100, bookedDate: '2026-10-01', quotes: [makeQuote('USD', 100)], activeQuoteId: 'q-usd',
  };
  const historicalWs = {
    ...domestic,
    vendors: [...domestic.vendors, legacyForeign],
    payments: [
      { id: 'pay-usd', vendorId: 'ven-legacy-usd', vendorName: 'Legacy US Vendor', eventId: evt.id, label: 'Paid USD', amount: 100, dueDate: '2026-10-01', status: 'Paid' as const, paidDate: '2026-10-01', reminderEnabled: false },
      { id: 'pay-cad', vendorId: 'ven-cad', vendorName: 'Local Vendor', eventId: evt.id, label: 'Paid CAD', amount: 50, dueDate: '2026-10-01', status: 'Paid' as const, paidDate: '2026-10-01', reminderEnabled: false },
    ],
  };
  const historicalSummary = calculateWorkspaceFinancials(historicalWs);
  assert.deepEqual([historicalSummary.projectedSpend, historicalSummary.committedSpend, historicalSummary.paidToDate], [250, 0, 50]);
  assert.equal(historicalWs.vendors.find((v) => v.id === 'ven-legacy-usd')?.bookedContractTotal, 100);
  assert.equal(historicalWs.payments.find((p) => p.id === 'pay-usd')?.amount, 100);
  assert.match(historicalSummary.insights.join(' '), /1 USD vendor is excluded from CAD totals/i);

  // 5. Booked CAD vendor ($100 locked contract, $30 paid) rejects USD replacement without revisionDraft
  const bookedCad = applyConfirmBooking(
    applyApproveQuote(makeWs('CAD'), null, { ...vendorMeta, name: 'Booked CAD Vendor' }, makeQuote('CAD', 100), 'ven-booked-cad').workspace,
    {
      vendorId: 'ven-booked-cad', contractTotal: 100,
      milestones: [{ label: 'Deposit', amount: 30, dueDate: '2026-10-01', status: 'Paid', paidDate: '2026-10-01', reminderEnabled: false },
        { label: 'Balance', amount: 70, dueDate: null, status: 'Date TBD', reminderEnabled: false }],
    }
  ).workspace;
  const blockedUsdOnBooked = applyApproveQuote(bookedCad, 'ven-booked-cad', null, makeQuote('USD', 100), 'ven-booked-cad');
  assert.equal(blockedUsdOnBooked.approved, false);
  assert.match(blockedUsdOnBooked.blockingReasons.join(' '), /booked in CAD.*USD quote|contract currency/i);
  assert.deepEqual(blockedUsdOnBooked.workspace, bookedCad);
  const bookedTotalsAfterReject = calculateWorkspaceFinancials(blockedUsdOnBooked.workspace);
  assert.deepEqual([bookedTotalsAfterReject.committedSpend, bookedTotalsAfterReject.paidToDate], [100, 30]);
  const unknownReplacement = { ...makeQuote('CAD', 100), id: 'q-unknown-booked', currency: 'UNKNOWN' as const, currencySource: 'unknown' as const };
  for (const candidate of [
    unknownReplacement,
    { ...unknownReplacement, id: 'q-unknown-manual', revisionDraft: { baselineQuoteId: 'q-cad', mode: 'manual' as const } },
  ]) {
    const blockedUnknownOnBooked = applyApproveQuote(bookedCad, 'ven-booked-cad', null, candidate, 'ven-booked-cad');
    assert.equal(blockedUnknownOnBooked.approved, false);
    assert.match(blockedUnknownOnBooked.blockingReasons.join(' '), /confirm currency/i);
    assert.deepEqual(blockedUnknownOnBooked.workspace, bookedCad);
    assert.equal(blockedUnknownOnBooked.workspace.vendors[0]?.activeQuoteId, 'q-cad');
    const summaryAfterUnknown = calculateWorkspaceFinancials(blockedUnknownOnBooked.workspace);
    assert.deepEqual([summaryAfterUnknown.committedSpend, summaryAfterUnknown.paidToDate], [100, 30]);
  }
  assert.equal(applyApproveQuote(bookedCad, 'ven-booked-cad', null, { ...makeQuote('CAD', 120), id: 'q-cad-2' }, 'ven-booked-cad').approved, true);

  // 6. Preferred quote with UNKNOWN currency stays in budgetRows as incomplete without polluting totals
  const unknownVendor: Vendor = {
    ...vendorMeta, id: 'ven-unknown', name: 'Currency TBD Vendor', status: 'Quoted', isPreferred: true,
    quotes: [{ ...makeQuote('CAD', 100), id: 'q-unknown', currency: 'UNKNOWN', currencySource: 'unknown' }],
    activeQuoteId: 'q-unknown',
  };
  const unknownSummary = calculateWorkspaceFinancials({ ...makeWs('CAD'), vendors: [unknownVendor] });
  assert.deepEqual([unknownSummary.projectedSpend, unknownSummary.committedSpend, unknownSummary.paidToDate], [0, 0, 0]);
  assert.equal(unknownSummary.budgetRows.length, 1);
  assert.equal(unknownSummary.budgetRows[0]?.projectedCost, null);
  assert.equal(unknownSummary.budgetRows[0]?.isEstimateComplete, false);
  assert.equal(unknownSummary.isForecastComplete, false);
  assert.equal(unknownSummary.eventSummaries[evt.id]?.isEstimateComplete, false);
  assert.match(unknownSummary.insights.join(' '), /unknown currency/i);
  assert.doesNotMatch(unknownSummary.insights.join(' '), /foreign-currency/i);
});

test('competing preferred vendors cannot duplicate booked obligations across transitions or forecast aggregation', () => {
  const demo = createDemoWorkspace();
  const evt1 = demo.events[0]!;
  const evt2 = demo.events[1] ?? { ...evt1, id: 'evt-other', name: 'Ceremony' };
  const makeQuote = (id: string, amount = 100) => makeCleanQuote({
    id, currency: 'CAD', taxHandling: 'included',
    lineItems: [{ id: `li-${id}`, label: 'Service', pricingModel: 'flat', unitPrice: amount }],
  });
  const baseVendor = {
    category: 'photography' as const, eventIds: [evt1.id], location: '',
    contactName: '', contactEmail: '', contactPhone: '', status: 'Quoted' as const, isPreferred: false, notes: '',
  };
  const ws0 = { ...demo, currency: 'CAD' as const, events: [evt1, evt2], vendors: [], manualExpenses: [], payments: [], tasks: [] };

  // 1. Booked vendor ($100 contract, $30 paid) + competing vendor ($100) on same event & category
  const withBooked = applyConfirmBooking(
    applyApproveQuote(ws0, null, { ...baseVendor, name: 'Booked Studio', isPreferred: true }, makeQuote('q-a', 100), 'ven-a').workspace,
    {
      vendorId: 'ven-a', contractTotal: 100,
      milestones: [
        { label: 'Deposit', amount: 30, dueDate: '2026-10-01', status: 'Paid', paidDate: '2026-10-01', reminderEnabled: false },
        { label: 'Balance', amount: 70, dueDate: null, status: 'Date TBD', reminderEnabled: false },
      ],
    }
  ).workspace;
  const withCompetitor = applyApproveQuote(
    withBooked, null, { ...baseVendor, name: 'Competing Studio', isPreferred: true }, makeQuote('q-b', 100), 'ven-b'
  ).workspace;
  assert.equal(withCompetitor.vendors.find((v) => v.id === 'ven-b')?.isPreferred, false);

  const blockedPrefer = applySetPreferredVendor(withCompetitor, 'ven-b');
  assert.match(blockedPrefer.blockingReason ?? '', /Booked Studio.*already booked/i);
  assert.deepEqual(blockedPrefer.workspace, withCompetitor);
  const summaryBlocked = calculateWorkspaceFinancials(blockedPrefer.workspace);
  assert.deepEqual([summaryBlocked.projectedSpend, summaryBlocked.committedSpend, summaryBlocked.paidToDate], [100, 100, 30]);

  // Aggregation guard on stale/legacy snapshot where competing vendor already has isPreferred: true
  const staleDouble = {
    ...withCompetitor,
    vendors: withCompetitor.vendors.map((v) => v.id === 'ven-b' ? { ...v, isPreferred: true } : v),
  };
  const summaryStale = calculateWorkspaceFinancials(staleDouble);
  assert.deepEqual([summaryStale.projectedSpend, summaryStale.committedSpend, summaryStale.paidToDate], [100, 100, 30]);
  assert.match(summaryStale.insights.join(' '), /excluded from projected totals.*booking/i);

  // 2. Partial event overlap ([evt1, evt2] booked vs [evt2] or [evt1, evt2] competing) is blocked and never double-counted
  const bookedMulti = {
    ...withBooked,
    vendors: withBooked.vendors.map((v) => v.id === 'ven-a' ? { ...v, eventIds: [evt1.id, evt2.id] } : v),
  };
  const partialCompetitor = applyApproveQuote(
    bookedMulti, null, { ...baseVendor, name: 'Partial Studio', eventIds: [evt2.id], isPreferred: true }, makeQuote('q-p', 100), 'ven-p'
  ).workspace;
  const blockedPartial = applySetPreferredVendor(partialCompetitor, 'ven-p');
  assert.match(blockedPartial.blockingReason ?? '', /already booked/i);
  assert.deepEqual(blockedPartial.workspace, partialCompetitor);
  assert.equal(calculateWorkspaceFinancials(partialCompetitor).projectedSpend, 100);

  // 3. Disjoint events in same category coexist cleanly
  const disjoint = applyApproveQuote(
    withBooked, null, { ...baseVendor, name: 'Other Event Studio', eventIds: [evt2.id], isPreferred: false }, makeQuote('q-d', 100), 'ven-d'
  ).workspace;
  const preferredDisjoint = applySetPreferredVendor(disjoint, 'ven-d');
  assert.equal(preferredDisjoint.blockingReason, undefined);
  assert.equal(preferredDisjoint.workspace.vendors.find((v) => v.id === 'ven-d')?.isPreferred, true);
  const summaryDisjoint = calculateWorkspaceFinancials(preferredDisjoint.workspace);
  assert.deepEqual([summaryDisjoint.projectedSpend, summaryDisjoint.committedSpend, summaryDisjoint.paidToDate], [200, 100, 30]);

  // 4. Ordinary unbooked alternatives can still switch preference
  const unbooked1 = applyApproveQuote(ws0, null, { ...baseVendor, name: 'Unbooked One', isPreferred: true }, makeQuote('q-u1', 100), 'ven-u1').workspace;
  const unbooked2 = applyApproveQuote(unbooked1, null, { ...baseVendor, name: 'Unbooked Two', isPreferred: false }, makeQuote('q-u2', 120), 'ven-u2').workspace;
  const switched = applySetPreferredVendor(unbooked2, 'ven-u2');
  assert.equal(switched.blockingReason, undefined);
  assert.equal(switched.workspace.vendors.find((v) => v.id === 'ven-u1')?.isPreferred, false);
  assert.equal(switched.workspace.vendors.find((v) => v.id === 'ven-u2')?.isPreferred, true);
  assert.equal(calculateWorkspaceFinancials(switched.workspace).projectedSpend, 120);

  // 5. CAD workspace with overlapping legacy USD booking allows selecting a CAD alternative
  const legacyUsdBooked: Vendor = {
    ...baseVendor, id: 'ven-legacy-usd-ov', name: 'Legacy US Photo', status: 'Booked', isPreferred: true,
    bookedContractTotal: 100, bookedDate: '2026-10-01',
    quotes: [{ ...makeQuote('q-usd-ov', 100), currency: 'USD' }], activeQuoteId: 'q-usd-ov',
  };
  const legacyPayment = {
    id: 'pay-legacy-usd-ov', vendorId: 'ven-legacy-usd-ov', vendorName: 'Legacy US Photo', eventId: evt1.id,
    label: 'USD Deposit', amount: 40, dueDate: '2026-10-01', status: 'Paid' as const, paidDate: '2026-10-01', reminderEnabled: false,
  };
  const wsWithLegacyUsd = {
    ...applyApproveQuote(ws0, null, { ...baseVendor, name: 'CAD Photo', isPreferred: false }, makeQuote('q-cad-alt', 250), 'ven-cad-alt').workspace,
    vendors: [
      legacyUsdBooked,
      ...applyApproveQuote(ws0, null, { ...baseVendor, name: 'CAD Photo', isPreferred: false }, makeQuote('q-cad-alt', 250), 'ven-cad-alt').workspace.vendors,
    ],
    payments: [legacyPayment],
  };
  const preferredOverLegacyUsd = applySetPreferredVendor(wsWithLegacyUsd, 'ven-cad-alt');
  assert.equal(preferredOverLegacyUsd.blockingReason, undefined);
  assert.equal(preferredOverLegacyUsd.workspace.vendors.find((v) => v.id === 'ven-cad-alt')?.isPreferred, true);
  assert.equal(preferredOverLegacyUsd.workspace.vendors.find((v) => v.id === 'ven-legacy-usd-ov')?.bookedContractTotal, 100);
  assert.deepEqual(preferredOverLegacyUsd.workspace.payments, [legacyPayment]);
  const legacySummary = calculateWorkspaceFinancials(preferredOverLegacyUsd.workspace);
  assert.deepEqual([legacySummary.projectedSpend, legacySummary.committedSpend, legacySummary.paidToDate], [250, 0, 0]);
});

test('package-only quotes with manualEntry pass when a valid priced package is selected and block incomplete states', () => {
  const mapped = mapBackendExtractionToFrontendResult(
    {
      session: {
        id: 's-pkg-only',
        draftQuote: {
          vendorName: 'Package Only Studio',
          category: 'photography',
          events: ['Reception'],
          quoteKind: 'initial',
          currency: 'CAD',
          taxStatus: 'included',
          taxPercent: null,
          gratuityStatus: 'included',
          gratuityPercent: null,
          gratuityBasis: 'unknown',
          packages: [
            { id: 'pkg-500', name: 'Essential', pricingType: 'flat', amount: 500, inclusions: [], sourceExcerpt: 'Essential package CAD $500' },
            { id: 'pkg-900', name: 'Full', pricingType: 'flat', amount: 900, inclusions: [], sourceExcerpt: 'Full package CAD $900' },
          ],
          lineItems: [],
          openQuestions: [],
        },
      },
    },
    { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: 'Essential package CAD $500 or Full package CAD $900, tax included.' },
  );
  const manualMarked: Quote = { ...mapped.quote, manualEntry: true };
  assert.equal(calculateQuoteFinancials(manualMarked, [], []).canApprove, false);
  const selected = { ...manualMarked, selectedPackageId: 'pkg-500' };
  const calc = calculateQuoteFinancials(selected, [], []);
  assert.equal(calc.canApprove, true);
  assert.equal(calc.estimatedAllInTotal, 500);
  const unpricedPkg = {
    ...selected,
    packages: [{ id: 'pkg-tbd', name: 'TBD', pricingModel: 'unknown' as const, unitPrice: null, inclusions: [] }],
    selectedPackageId: 'pkg-tbd',
  };
  assert.equal(calculateQuoteFinancials(unpricedPkg, [], []).canApprove, false);
  assert.equal(calculateQuoteFinancials({ ...selected, packages: [{ ...selected.packages![0]!, name: '  ' }], selectedPackageId: 'pkg-500' }, [], []).canApprove, false);
});

test('payment due classification uses local calendar dates across midnight boundaries', () => {
  const beforeMidnight = getLocalTodayIso(new Date(2026, 11, 3, 23, 59, 59, 999));
  const afterMidnight = getLocalTodayIso(new Date(2026, 11, 4, 0, 0, 0, 0));
  assert.equal(beforeMidnight, '2026-12-03');
  assert.equal(afterMidnight, '2026-12-04');

  assert.equal(classifyPaymentDueStatus({ status: 'Upcoming', dueDate: '2026-12-02' }, beforeMidnight), 'overdue');
  assert.equal(classifyPaymentDueStatus({ status: 'Upcoming', dueDate: '2026-12-03' }, beforeMidnight), 'due_today');
  assert.equal(classifyPaymentDueStatus({ status: 'Upcoming', dueDate: '2026-12-04' }, beforeMidnight), 'upcoming');
  assert.equal(classifyPaymentDueStatus({ status: 'Date TBD', dueDate: null }, beforeMidnight), 'undated');
  assert.equal(classifyPaymentDueStatus({ status: 'Paid', dueDate: '2026-12-02' }, beforeMidnight), 'paid');
  assert.equal(classifyPaymentDueStatus({ status: 'Paid', dueDate: '2026-12-04' }, beforeMidnight), 'paid');
  assert.equal(classifyPaymentDueStatus({ status: 'Upcoming', dueDate: '2026-12-03' }, afterMidnight), 'overdue');
});

test('currency formatting helpers reflect CAD, USD, and UNKNOWN without defaulting unknown to CAD or USD', () => {
  assert.equal(formatShortCurrency(1250, 'CAD'), 'CAD $1,250');
  assert.equal(formatShortCurrency(1250, 'USD'), 'USD $1,250');
  assert.equal(formatShortCurrency(1250, 'UNKNOWN'), '$1,250');
  assert.equal(formatShortCurrency(1250, 'Currency TBD'), '$1,250');
  assert.equal(formatCurrency(1250, 'Currency TBD'), '$1,250');
  assert.equal(formatShortCurrency(null, 'USD'), 'TBD');
  assert.equal(formatSignedCurrency(150, 'CAD'), '+$150 CAD');
  assert.equal(formatSignedCurrency(-75, 'USD'), '-$75 USD');
  assert.equal(formatSignedCurrency(150, 'UNKNOWN'), '+$150');
  assert.equal(formatSignedCurrency(0, 'USD'), '$0 USD');
  assert.equal(formatSignedCurrency(0, 'Currency TBD'), '$0');
});

test('payment schedule accuracy: preserves 1-, 2-, and 3-installment schedules ($100/$400/$500) and package terms', () => {
  const ws = createDemoWorkspace();

  // 1. 3-installment quote ($100 Jan, $400 Mar, $500 May) must preserve all 3 milestones (never $100 + $900)
  const threeInstallmentQuote = makeCleanQuote({
    paymentMilestones: [
      { label: 'Booking Deposit', amount: 100, dueDate: '2027-01-15' },
      { label: 'Spring Installment', amount: 400, dueDate: '2027-03-15' },
      { label: 'Final Balance', amount: 500, dueDate: '2027-05-15' },
    ],
  });
  const threeSchedule = deriveBookingScheduleDefaults(threeInstallmentQuote, ws.events, [ws.events[0].id], 1000);
  assert.equal(threeSchedule.usesExplicitSchedule, true);
  assert.equal(threeSchedule.milestones.length, 3);
  assert.deepEqual(
    threeSchedule.milestones.map((m) => ({ label: m.label, amount: m.amount, dueDate: m.dueDate })),
    [
      { label: 'Booking Deposit', amount: 100, dueDate: '2027-01-15' },
      { label: 'Spring Installment', amount: 400, dueDate: '2027-03-15' },
      { label: 'Final Balance', amount: 500, dueDate: '2027-05-15' },
    ]
  );

  const builtThree = buildBookingMilestones({
    contractTotal: 1000,
    depositAmount: threeSchedule.depositAmount,
    depositDate: threeSchedule.depositDate,
    depositPayer: 'Meera & Kabir',
    coupleNames: ws.coupleNames,
    balanceHasKnownDate: threeSchedule.balanceHasKnownDate,
    balanceDueDate: threeSchedule.balanceDueDate,
    balanceRelativeLabel: threeSchedule.balanceRelativeLabel,
    balancePayer: 'Unassigned',
    explicitMilestones: threeSchedule.milestones,
    defaultPayer: 'Meera & Kabir',
  });
  assert.equal(builtThree.length, 3);
  assert.deepEqual(
    builtThree.map((m) => ({ label: m.label, amount: m.amount, dueDate: m.dueDate, status: m.status })),
    [
      { label: 'Booking Deposit', amount: 100, dueDate: '2027-01-15', status: 'Upcoming' },
      { label: 'Spring Installment', amount: 400, dueDate: '2027-03-15', status: 'Upcoming' },
      { label: 'Final Balance', amount: 500, dueDate: '2027-05-15', status: 'Upcoming' },
    ]
  );

  // 2. 1- and 2-installment workflows continue to work as before
  const oneInstallmentQuote = makeCleanQuote({
    paymentMilestones: [{ label: 'Full Payment', amount: 1000, dueDate: '2027-04-01' }],
  });
  const oneSchedule = deriveBookingScheduleDefaults(oneInstallmentQuote, ws.events, [ws.events[0].id], 1000);
  assert.equal(oneSchedule.usesExplicitSchedule, false);
  assert.equal(oneSchedule.milestones.length, 1);
  assert.equal(oneSchedule.balanceDueDate, '2027-04-01');
  assert.equal(oneSchedule.depositAmount, 0);

  const twoInstallmentQuote = makeCleanQuote({
    paymentMilestones: [
      { label: 'Deposit', amount: 250, dueDate: '2027-01-10' },
      { label: 'Balance', amount: 750, dueDate: '2027-06-10' },
    ],
  });
  const twoSchedule = deriveBookingScheduleDefaults(twoInstallmentQuote, ws.events, [ws.events[0].id], 1000);
  assert.equal(twoSchedule.usesExplicitSchedule, false);
  assert.equal(twoSchedule.depositAmount, 250);
  assert.equal(twoSchedule.depositDate, '2027-01-10');
  assert.equal(twoSchedule.balanceDueDate, '2027-06-10');

  // 3. Selected-package payment terms override quote-level milestones
  const pkgQuote = makeCleanQuote({
    selectedPackageId: 'pkg-gold',
    packages: [
      {
        id: 'pkg-gold',
        name: 'Gold',
        pricingModel: 'flat',
        unitPrice: 1200,
        inclusions: [],
        paymentMilestones: [
          { label: 'Retainer', amount: 200, dueDate: '2027-02-01' },
          { label: 'Midterm', amount: 500, dueDate: '2027-04-01' },
          { label: 'Final', amount: 500, dueDate: '2027-06-01' },
        ],
      },
    ],
    paymentMilestones: [{ label: 'Quote Deposit', amount: 100, dueDate: '2027-01-01' }],
  });
  const pkgSchedule = deriveBookingScheduleDefaults(pkgQuote, ws.events, [ws.events[0].id], 1200);
  assert.equal(pkgSchedule.usesExplicitSchedule, true);
  assert.equal(pkgSchedule.milestones.length, 3);
  assert.equal(pkgSchedule.milestones[0].label, 'Retainer');
  assert.equal(pkgSchedule.milestones[1].amount, 500);
});

test('payment schedule accuracy: relative deadlines are order-independent and require confirmation on ambiguous anchors', () => {
  const ws = createDemoWorkspace();
  const evtA = { ...ws.events[0], id: 'evt-ceremony', name: 'Ceremony', date: '2027-08-14' };
  const evtB = { ...ws.events[0], id: 'evt-reception', name: 'Reception', date: '2027-08-15' };

  const relativeQuote = makeCleanQuote({
    paymentMilestones: [
      { label: 'Deposit', amount: 300, relativeDeadlineText: 'Due upon signing' },
      { label: 'Final Balance', amount: 700, relativeDaysBeforeEvent: 30 },
    ],
  });

  // Unambiguous single linked event resolves identically regardless of events array order
  const singleFwd = deriveBookingScheduleDefaults(relativeQuote, [evtA, evtB], ['evt-reception'], 1000);
  const singleRev = deriveBookingScheduleDefaults(relativeQuote, [evtB, evtA], ['evt-reception'], 1000);
  assert.equal(singleFwd.requiresEventAnchorSelection, false);
  assert.equal(singleFwd.balanceHasKnownDate, true);
  assert.equal(singleFwd.balanceDueDate, '2027-07-16');
  assert.deepEqual(singleRev, singleFwd);

  // Ambiguous multi-event anchor must NOT pick the first event; reordering events must produce identical unresolved output
  const multiFwd = deriveBookingScheduleDefaults(relativeQuote, [evtA, evtB], ['evt-ceremony', 'evt-reception'], 1000);
  const multiRev = deriveBookingScheduleDefaults(relativeQuote, [evtB, evtA], ['evt-ceremony', 'evt-reception'], 1000);
  assert.equal(multiFwd.requiresEventAnchorSelection, true);
  assert.equal(multiFwd.balanceHasKnownDate, false);
  assert.equal(multiFwd.balanceDueDate, '');
  assert.deepEqual(multiRev, multiFwd);

  // Explicit anchor selection resolves deterministically regardless of events array order
  const chosenFwd = deriveBookingScheduleDefaults(relativeQuote, [evtA, evtB], ['evt-ceremony', 'evt-reception'], 1000, 'evt-ceremony');
  const chosenRev = deriveBookingScheduleDefaults(relativeQuote, [evtB, evtA], ['evt-ceremony', 'evt-reception'], 1000, 'evt-ceremony');
  assert.equal(chosenFwd.requiresEventAnchorSelection, false);
  assert.equal(chosenFwd.balanceHasKnownDate, true);
  assert.equal(chosenFwd.balanceDueDate, '2027-07-15');
  assert.deepEqual(chosenRev, chosenFwd);

  // Multi-event vendor with explicit calendar dates does NOT require event anchor selection
  const explicitDateQuote = makeCleanQuote({
    paymentMilestones: [
      { label: 'Deposit', amount: 300, dueDate: '2027-01-15' },
      { label: 'Final Balance', amount: 700, dueDate: '2027-05-15' },
    ],
  });
  const explicitMulti = deriveBookingScheduleDefaults(explicitDateQuote, [evtA, evtB], ['evt-ceremony', 'evt-reception'], 1000);
  assert.equal(explicitMulti.requiresEventAnchorSelection, false);
  assert.equal(explicitMulti.balanceDueDate, '2027-05-15');

  // Reconciled 3-installment amounts (e.g., $1,000 schedule + $130 tax = $1,130 contract) preserve count & deadlines
  const taxReconciled = buildBookingMilestones({
    contractTotal: 1130,
    depositAmount: 100,
    depositDate: '2027-01-15',
    depositPayer: 'Meera & Kabir',
    coupleNames: 'Meera & Kabir',
    balanceHasKnownDate: true,
    balanceDueDate: '2027-05-15',
    balanceRelativeLabel: '',
    balancePayer: 'Unassigned',
    explicitMilestones: [
      { label: 'Booking Deposit', amount: 100, hasKnownDate: true, dueDate: '2027-01-15', relativeLabel: '', usesRelativeDeadline: false },
      { label: 'Spring Installment', amount: 400, hasKnownDate: true, dueDate: '2027-03-15', relativeLabel: '', usesRelativeDeadline: false },
      { label: 'Final Balance', amount: 630, hasKnownDate: true, dueDate: '2027-05-15', relativeLabel: '', usesRelativeDeadline: false },
    ],
    defaultPayer: 'Meera & Kabir',
  });
  assert.equal(taxReconciled.length, 3);
  assert.equal(taxReconciled.reduce((s, m) => s + m.amount, 0), 1130);
  assert.deepEqual(
    taxReconciled.map((m) => m.dueDate),
    ['2027-01-15', '2027-03-15', '2027-05-15']
  );
});

test('payment schedule accuracy: already-paid installments can be zeroed/omitted cleanly including fully-paid contracts', () => {
  const ws = createDemoWorkspace();
  const threeInstallmentQuote = makeCleanQuote({
    paymentMilestones: [
      { label: 'Booking Deposit', amount: 100, dueDate: '2027-01-15' },
      { label: 'Spring Installment', amount: 400, dueDate: '2027-03-15' },
      { label: 'Final Balance', amount: 500, dueDate: '2027-05-15' },
    ],
  });
  const derived = deriveBookingScheduleDefaults(threeInstallmentQuote, ws.events, [ws.events[0].id], 1000);

  // Start with the quoted amounts even if payment history exists. The user closes the paid row explicitly.
  assert.deepEqual(applyMultiMilestoneEdits(derived.milestones, []).map((m) => m.amount), [100, 400, 500]);
  const resolvedPartialPaid = applyMultiMilestoneEdits(derived.milestones, [{ amount: '0' }]);
  const partialPaidMilestones = buildBookingMilestones({
    contractTotal: 1000,
    existingPaidAmount: 100,
    depositAmount: 0,
    depositDate: '',
    depositPayer: 'Meera & Kabir',
    coupleNames: ws.coupleNames,
    balanceHasKnownDate: true,
    balanceDueDate: '2027-05-15',
    balanceRelativeLabel: '',
    balancePayer: 'Unassigned',
    explicitMilestones: resolvedPartialPaid,
    defaultPayer: 'Meera & Kabir',
  });
  assert.deepEqual(
    partialPaidMilestones.map((m) => ({ label: m.label, amount: m.amount, dueDate: m.dueDate })),
    [
      { label: 'Spring Installment', amount: 400, dueDate: '2027-03-15' },
      { label: 'Final Balance', amount: 500, dueDate: '2027-05-15' },
    ]
  );

  // Blank and fractional-cent entries stay unresolved. An explicit zero omits the row.
  for (const amount of ['', '0.001', '-1']) {
    assert.equal(applyMultiMilestoneEdits(derived.milestones, [{ amount }])[0].amount, null);
  }

  const missingQuote = makeCleanQuote({
    paymentMilestones: [
      { label: 'Deposit', dueDate: '2027-01-15' },
      { label: 'Midterm', amount: 400, dueDate: '2027-03-15' },
      { label: 'Final', amount: 500, dueDate: '2027-05-15' },
    ],
  });
  const missingDerived = deriveBookingScheduleDefaults(missingQuote, ws.events, [ws.events[0].id], 1000);
  assert.equal(applyMultiMilestoneEdits(missingDerived.milestones, [])[0].amount, null);

  // 2. Confirm booking with $100 pre-existing Paid payment preserves paid history + adds only the 2 remaining installments
  const baseVendor = ws.vendors.find((v) => v.status !== 'Booked' && getVendorBookingEligibility(v, ws.events, ws.currency).canBook)!;
  const wsWithPaidDeposit = {
    ...ws,
    payments: [
      ...ws.payments,
      {
        id: 'pay-prepaid-deposit',
        vendorId: baseVendor.id,
        vendorName: baseVendor.name,
        label: 'Booking Deposit',
        amount: 100,
        dueDate: '2027-01-15',
        paidDate: '2027-01-10',
        status: 'Paid' as const,
        payer: 'Meera & Kabir',
        paidBy: 'Meera & Kabir',
        reminderEnabled: false,
      },
    ],
  };
  const bookedPartial = applyConfirmBooking(wsWithPaidDeposit, {
    vendorId: baseVendor.id,
    contractTotal: 1000,
    milestones: partialPaidMilestones,
    today: '2026-12-03',
    timestamp: 5000,
  });
  assert.equal(bookedPartial.booked, true);
  const partialVendorPayments = bookedPartial.workspace.payments.filter((p) => p.vendorId === baseVendor.id);
  assert.equal(partialVendorPayments.length, 3);
  assert.equal(partialVendorPayments.filter((p) => p.status === 'Paid').reduce((s, p) => s + p.amount, 0), 100);
  assert.equal(partialVendorPayments.filter((p) => p.status !== 'Paid').reduce((s, p) => s + p.amount, 0), 900);

  // Fully paid contracts need no new schedule, even if the original quote had missing amounts.
  const fullyPaidMilestones = buildBookingMilestones({
    contractTotal: 1000,
    existingPaidAmount: 1000,
    depositAmount: 0,
    depositDate: '',
    depositPayer: 'Meera & Kabir',
    coupleNames: ws.coupleNames,
    balanceHasKnownDate: true,
    balanceDueDate: '2027-05-15',
    balanceRelativeLabel: '',
    balancePayer: 'Unassigned',
    explicitMilestones: missingDerived.milestones,
    defaultPayer: 'Meera & Kabir',
  });
  assert.deepEqual(fullyPaidMilestones, []);

  const wsFullyPaid = {
    ...ws,
    payments: [
      ...ws.payments,
      {
        id: 'pay-full-prepaid',
        vendorId: baseVendor.id,
        vendorName: baseVendor.name,
        label: 'Full Prepayment',
        amount: 1000,
        dueDate: '2027-01-15',
        paidDate: '2027-01-10',
        status: 'Paid' as const,
        payer: 'Meera & Kabir',
        paidBy: 'Meera & Kabir',
        reminderEnabled: false,
      },
    ],
  };
  const bookedFull = applyConfirmBooking(wsFullyPaid, {
    vendorId: baseVendor.id,
    contractTotal: 1000,
    milestones: fullyPaidMilestones,
    today: '2026-12-03',
    timestamp: 6000,
  });
  assert.equal(bookedFull.booked, true);
  const fullVendorPayments = bookedFull.workspace.payments.filter((p) => p.vendorId === baseVendor.id);
  assert.equal(fullVendorPayments.length, 1);
  assert.equal(fullVendorPayments[0].status, 'Paid');
  assert.equal(fullVendorPayments[0].amount, 1000);
});

test('payment schedule stabilization: eight installments are preserved, reconcile to outstanding balance, and stay order-independent', () => {
  const ws = createDemoWorkspace();
  const eight = makeCleanQuote({
    paymentMilestones: Array.from({ length: 8 }, (_, i) => ({
      label: `Installment ${i + 1}`,
      amount: 125,
      dueDate: `2027-0${i + 1}-01`,
    })),
  });
  const derived = deriveBookingScheduleDefaults(eight, ws.events, [ws.events[0].id], 1000);
  assert.equal(derived.usesExplicitSchedule, true);
  assert.equal(derived.milestones.length, 8);

  // Contract differs from extracted total (,000 -> ,130): edit last installment, count and deadlines preserved
  const resolved = applyMultiMilestoneEdits(derived.milestones, Array.from({ length: 8 }, (_, idx) =>
    idx === 7 ? { amount: '255' } : {}));
  const built = buildBookingMilestones({
    contractTotal: 1130, depositAmount: 0, depositDate: '', depositPayer: 'A', coupleNames: 'A',
    balanceHasKnownDate: false, balanceDueDate: '', balanceRelativeLabel: '', balancePayer: 'Unassigned',
    explicitMilestones: resolved, defaultPayer: 'A',
  });
  assert.equal(built.length, 8);
  assert.equal(built.reduce((s, m) => s + m.amount, 0), 1130);
  assert.deepEqual(built.map((m) => m.dueDate), derived.milestones.map((m) => m.dueDate));

  // Wrong total leaves the schedule unbookable (explicit reconciliation required, nothing silently collapsed)
  assert.throws(() => buildBookingMilestones({
    contractTotal: 1130, depositAmount: 100, depositDate: '', depositPayer: 'A', coupleNames: 'A',
    balanceHasKnownDate: false, balanceDueDate: '', balanceRelativeLabel: '', balancePayer: 'Unassigned',
    explicitMilestones: derived.milestones,
    defaultPayer: 'A',
  }), /outstanding balance/);

  // Corrected deadline override is carried through
  const overridden = applyMultiMilestoneEdits(derived.milestones, [{
    deadline: { hasKnownDate: false, dueDate: '', relativeLabel: 'Upon signing' },
  }]);
  assert.equal(overridden[0].hasKnownDate, false);
  assert.equal(overridden[0].relativeLabel, 'Upon signing');
});

test('short quoted schedules retain one generic deadline and two unnamed installment amounts', () => {
  const ws = createDemoWorkspace();
  const first = { label: 'Installment 1', amount: 400, dueDate: '2027-02-01' };
  const second = { label: 'Installment 2', amount: 600, dueDate: '2027-04-01' };
  const derive = (paymentMilestones: Quote['paymentMilestones']) => deriveBookingScheduleDefaults(
    makeCleanQuote({ paymentMilestones }), ws.events, [ws.events[0].id], 1000);
  assert.equal(derive([first]).balanceDueDate, first.dueDate);
  assert.equal(derive([{ ...first, dueDate: '2027-02-30' }]).balanceHasKnownDate, false);
  assert.equal(derive([first, second]).usesExplicitSchedule, true);
  assert.deepEqual(derive([first, second]).milestones.map(({ amount, dueDate }) => ({ amount, dueDate })),
    [first, second].map(({ amount, dueDate }) => ({ amount, dueDate })));
  const reversed = derive([second, { ...first, label: 'Deposit' }]);
  assert.equal(reversed.depositDate, first.dueDate);
  assert.equal(reversed.balanceDueDate, second.dueDate);
});

test('F1 regression: date normalization, leap years, DST/timezone independence, ambiguous blockers, and Review resolution', () => {
  // Unambiguous named-month & ISO dates
  assert.equal(normalizeIsoDate('January 15, 2027'), '2027-01-15');
  assert.equal(normalizeIsoDate('March 15, 2027'), '2027-03-15');
  assert.equal(normalizeIsoDate('13th August, 2027'), '2027-08-13');
  assert.equal(normalizeIsoDate('2027-01-15'), '2027-01-15');

  // Leap-year rules (2024 & 2028 valid; 2027, 2100 invalid; 02-30 & 04-31 invalid)
  assert.equal(normalizeIsoDate('2024-02-29'), '2024-02-29');
  assert.equal(normalizeIsoDate('February 29, 2028'), '2028-02-29');
  assert.equal(normalizeIsoDate('2000-02-29'), '2000-02-29');
  assert.equal(normalizeIsoDate('2027-02-29'), null);
  assert.equal(normalizeIsoDate('February 29, 2027'), null);
  assert.equal(normalizeIsoDate('2100-02-29'), null);
  assert.equal(normalizeIsoDate('2027-04-31'), null);

  // Ambiguous numeric & incomplete formats must stay null (never silently guessed)
  assert.equal(normalizeIsoDate('03/04/2027'), null);
  assert.equal(normalizeIsoDate('01/15/2027'), null);
  assert.equal(normalizeIsoDate('January 15'), null);
  assert.equal(normalizeIsoDate('May 2027'), null);
  assert.equal(normalizeIsoDate('Upon signing'), null);

  // DST & UTC date arithmetic invariance
  assert.equal(resolveRelativeDeadlineDate('2027-03-15', 2), '2027-03-13'); // crosses US spring-forward DST
  assert.equal(resolveRelativeDeadlineDate('2027-11-08', 2), '2027-11-06'); // crosses US fall-back DST
  assert.equal(resolveRelativeDeadlineDate('2028-03-01', 1), '2028-02-29'); // leap year Feb 29

  // Ambiguous milestone date blocks quote approval with field-level blocker until fixed
  const ws = createDemoWorkspace();
  const ambiguousQuote = makeCleanQuote({
    paymentMilestones: [
      { label: 'Retainer', amount: 500, dueDate: '03/04/2027' },
      { label: 'Final', amount: 500, relativeDaysBeforeEvent: 30 },
    ],
  });
  assert.equal(findUnresolvedMilestoneDates(ambiguousQuote.paymentMilestones).length, 1);
  const blockedCalc = calculateQuoteFinancials(ambiguousQuote, ws.events, [ws.events[0].id]);
  assert.equal(blockedCalc.canApprove, false);
  assert.ok(blockedCalc.blockingReasons.some((r) => r.includes('Retainer') && r.includes('03/04/2027')));

  const resolvedQuote = {
    ...ambiguousQuote,
    paymentMilestones: [
      { label: 'Retainer', amount: 500, dueDate: '2027-03-04' },
      { label: 'Final', amount: 500, relativeDaysBeforeEvent: 30 },
    ],
  };
  const okCalc = calculateQuoteFinancials(resolvedQuote, ws.events, [ws.events[0].id]);
  assert.equal(okCalc.canApprove, true);
});

test('milestone deadline edits clear stale relativeDaysBeforeEvent across QuoteImportModal and BookingModal', () => {
  const ws = createDemoWorkspace();
  const event = { ...ws.events[0], date: '2027-09-11' };
  const quote = makeCleanQuote();
  const baseMilestone: {
    label: string;
    amount: number;
    dueDate?: string;
    relativeDaysBeforeEvent?: number;
    relativeDeadlineText?: string;
    sourceExcerpt?: string;
  } = {
    label: 'Final balance',
    amount: 1500,
    relativeDaysBeforeEvent: 30,
    relativeDeadlineText: '30 days before event',
    sourceExcerpt: 'Remaining $1,500 due 30 days before event',
  };

  const deriveAndBuild = (milestone: typeof baseMilestone) => {
    const schedule = deriveBookingScheduleDefaults(
      { ...quote, paymentMilestones: [milestone] },
      [event],
      [event.id],
      1500,
    );
    const built = buildBookingMilestones({
      contractTotal: 1500,
      depositAmount: schedule.depositAmount,
      depositHasKnownDate: schedule.depositHasKnownDate,
      depositDate: schedule.depositDate,
      depositRelativeLabel: schedule.depositRelativeLabel,
      depositPayer: 'Alex & Jordan',
      coupleNames: 'Alex & Jordan',
      balanceHasKnownDate: schedule.balanceHasKnownDate,
      balanceDueDate: schedule.balanceDueDate,
      balanceRelativeLabel: schedule.balanceRelativeLabel,
      balancePayer: 'Alex & Jordan',
      explicitMilestones: schedule.milestones,
    });
    return { schedule, built };
  };

  // 1. 30 days changed to 60 days
  const edited60 = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'relative',
    text: '60 days before event',
  });
  assert.equal(edited60.relativeDaysBeforeEvent, 60);
  assert.equal(edited60.relativeDeadlineText, '60 days before event');
  assert.equal(edited60.dueDate, undefined);
  assert.equal(edited60.amount, 1500);
  assert.equal(edited60.sourceExcerpt, 'Remaining $1,500 due 30 days before event');

  const res60 = deriveAndBuild(edited60);
  assert.equal(res60.schedule.milestones[0]?.dueDate, '2027-07-13');
  assert.equal(res60.schedule.milestones[0]?.hasKnownDate, true);
  assert.equal(res60.built[0]?.dueDate, '2027-07-13');

  // 2. 30 days changed to TBD
  const editedTbd = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'relative',
    text: 'TBD',
  });
  assert.equal(editedTbd.relativeDaysBeforeEvent, undefined);
  assert.equal(editedTbd.relativeDeadlineText, 'TBD');
  assert.equal(editedTbd.dueDate, undefined);
  assert.equal(editedTbd.amount, 1500);
  assert.equal(editedTbd.sourceExcerpt, 'Remaining $1,500 due 30 days before event');

  const resTbd = deriveAndBuild(editedTbd);
  assert.equal(resTbd.schedule.milestones[0]?.hasKnownDate, false);
  assert.equal(resTbd.schedule.milestones[0]?.dueDate, '');
  assert.equal(resTbd.schedule.milestones[0]?.relativeLabel, 'TBD');
  assert.equal(resTbd.built[0]?.dueDate, null);
  assert.equal(resTbd.built[0]?.status, 'Date TBD');
  assert.equal(resTbd.built[0]?.relativeDueLabel, 'TBD');

  // 3. Clearing an existing relative deadline
  const cleared = applyMilestoneDeadlineEdit(baseMilestone, { kind: 'clear' });
  assert.equal(cleared.relativeDaysBeforeEvent, undefined);
  assert.equal(cleared.relativeDeadlineText, '');
  assert.equal(cleared.dueDate, undefined);
  assert.equal(cleared.amount, 1500);
  assert.equal(cleared.sourceExcerpt, 'Remaining $1,500 due 30 days before event');

  const resCleared = deriveAndBuild(cleared);
  assert.equal(resCleared.schedule.milestones[0]?.hasKnownDate, false);
  assert.equal(resCleared.schedule.milestones[0]?.dueDate, '');
  assert.equal(resCleared.built[0]?.dueDate, null);
  assert.equal(resCleared.built[0]?.status, 'Date TBD');

  // 4. Switching between absolute and relative deadlines
  const switchedExact = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'exact',
    dueDate: '2027-06-01',
  });
  assert.equal(switchedExact.dueDate, '2027-06-01');
  assert.equal(switchedExact.relativeDaysBeforeEvent, undefined);
  assert.equal(switchedExact.relativeDeadlineText, undefined);

  const resExact = deriveAndBuild(switchedExact);
  assert.equal(resExact.schedule.milestones[0]?.dueDate, '2027-06-01');
  assert.equal(resExact.schedule.milestones[0]?.hasKnownDate, true);
  assert.equal(resExact.built[0]?.dueDate, '2027-06-01');

  const switchedRelative = applyMilestoneDeadlineEdit(switchedExact, {
    kind: 'relative',
    text: '45 days before event',
  });
  assert.equal(switchedRelative.dueDate, undefined);
  assert.equal(switchedRelative.relativeDaysBeforeEvent, 45);
  assert.equal(switchedRelative.relativeDeadlineText, '45 days before event');

  const resRelative = deriveAndBuild(switchedRelative);
  assert.equal(resRelative.schedule.milestones[0]?.dueDate, '2027-07-28');
  assert.equal(resRelative.schedule.milestones[0]?.hasKnownDate, true);
  assert.equal(resRelative.built[0]?.dueDate, '2027-07-28');

  // 5. Existing booked and paid obligations remain unchanged
  const bookedVendor = {
    ...ws.vendors[0],
    id: 'v_deadline_test',
    status: 'Booked' as const,
    contractTotal: 1500,
  };
  const bookedWsBefore = {
    ...ws,
    events: [event],
    vendors: [bookedVendor],
    quotes: [{ ...quote, paymentMilestones: [baseMilestone] }],
    payments: [
      {
        id: 'pay_existing_1',
        vendorId: bookedVendor.id,
        vendorName: bookedVendor.name,
        label: 'Deposit',
        amount: 500,
        currency: 'USD' as const,
        dueDate: '2027-02-01',
        status: 'Paid' as const,
        paidAt: '2027-02-01',
        reminderEnabled: true,
      },
      {
        id: 'pay_existing_2',
        vendorId: bookedVendor.id,
        vendorName: bookedVendor.name,
        label: 'Final balance',
        amount: 1000,
        currency: 'USD' as const,
        dueDate: '2027-08-12',
        status: 'Upcoming' as const,
        reminderEnabled: true,
      },
    ],
  };
  const bookedWsAfter = {
    ...bookedWsBefore,
    quotes: [{ ...quote, paymentMilestones: [edited60] }],
  };
  const finBefore = calculateWorkspaceFinancials(bookedWsBefore);
  const finAfter = calculateWorkspaceFinancials(bookedWsAfter);
  assert.equal(finAfter.paidToDate, 500);
  assert.equal(finAfter.paidToDate, finBefore.paidToDate);
  assert.equal(finAfter.committedSpend, finBefore.committedSpend);
  assert.equal(bookedWsAfter.payments[0]?.amount, 500);
  assert.equal(bookedWsAfter.payments[0]?.status, 'Paid');
  assert.equal(bookedWsAfter.payments[1]?.dueDate, '2027-08-12');
});

test('relative deadline edits only infer relativeDaysBeforeEvent for unambiguous event/wedding anchors and preserve explicit multi-event anchor selection', () => {
  const ws = createDemoWorkspace();
  const eventA = { ...ws.events[0], id: 'evt_a', name: 'Sangeet', date: '2027-09-10' };
  const eventB = { ...ws.events[0], id: 'evt_b', name: 'Wedding Reception', date: '2027-09-11' };
  const quote = makeCleanQuote();
  const baseMilestone: {
    label: string;
    amount: number;
    dueDate?: string;
    relativeDaysBeforeEvent?: number;
    relativeDeadlineText?: string;
    sourceExcerpt?: string;
  } = {
    label: 'Final balance',
    amount: 1500,
    relativeDaysBeforeEvent: 30,
    relativeDeadlineText: '30 days before event',
    sourceExcerpt: 'Remaining $1,500 due prior to milestone',
  };

  // 1. "30 days before event" -> valid event offset
  const eventAnchor = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'relative',
    text: '30 days before event',
  });
  assert.equal(eventAnchor.relativeDaysBeforeEvent, 30);
  assert.equal(eventAnchor.relativeDeadlineText, '30 days before event');
  assert.equal(eventAnchor.dueDate, undefined);
  const schedEvent = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [eventAnchor] },
    [eventB],
    [eventB.id],
    1500,
  );
  assert.equal(schedEvent.milestones[0]?.hasKnownDate, true);
  assert.equal(schedEvent.milestones[0]?.dueDate, '2027-08-12');
  assert.equal(schedEvent.milestones[0]?.usesRelativeDeadline, true);

  // 2. "30 days before the wedding" -> valid event offset
  const weddingAnchor = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'relative',
    text: '30 days before the wedding',
  });
  assert.equal(weddingAnchor.relativeDaysBeforeEvent, 30);
  assert.equal(weddingAnchor.relativeDeadlineText, '30 days before the wedding');
  assert.equal(weddingAnchor.dueDate, undefined);
  const schedWedding = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [weddingAnchor] },
    [eventB],
    [eventB.id],
    1500,
  );
  assert.equal(schedWedding.milestones[0]?.hasKnownDate, true);
  assert.equal(schedWedding.milestones[0]?.dueDate, '2027-08-12');
  assert.equal(schedWedding.milestones[0]?.usesRelativeDeadline, true);

  // 3. "30 days before contract signing" -> unresolved (must not infer event offset or invent date)
  const signingAnchor = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'relative',
    text: '30 days before contract signing',
  });
  assert.equal(signingAnchor.relativeDaysBeforeEvent, undefined);
  assert.equal(signingAnchor.relativeDeadlineText, '30 days before contract signing');
  assert.equal(signingAnchor.dueDate, undefined);
  assert.equal(signingAnchor.sourceExcerpt, 'Remaining $1,500 due prior to milestone');
  const schedSigning = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [signingAnchor] },
    [eventB],
    [eventB.id],
    1500,
  );
  assert.equal(schedSigning.milestones[0]?.hasKnownDate, false);
  assert.equal(schedSigning.milestones[0]?.dueDate, '');
  assert.equal(schedSigning.milestones[0]?.relativeLabel, '30 days before contract signing');
  assert.equal(schedSigning.milestones[0]?.usesRelativeDeadline, false);
  const builtSigning = buildBookingMilestones({
    contractTotal: 1500,
    depositAmount: schedSigning.depositAmount,
    depositHasKnownDate: schedSigning.depositHasKnownDate,
    depositDate: schedSigning.depositDate,
    depositRelativeLabel: schedSigning.depositRelativeLabel,
    depositPayer: 'Alex & Jordan',
    coupleNames: 'Alex & Jordan',
    balanceHasKnownDate: schedSigning.balanceHasKnownDate,
    balanceDueDate: schedSigning.balanceDueDate,
    balanceRelativeLabel: schedSigning.balanceRelativeLabel,
    balancePayer: 'Alex & Jordan',
    explicitMilestones: schedSigning.milestones,
  });
  assert.equal(builtSigning[0]?.dueDate, null);
  assert.equal(builtSigning[0]?.status, 'Date TBD');
  assert.equal(builtSigning[0]?.relativeDueLabel, '30 days before contract signing');

  // 4. "30 days before delivery" -> unresolved
  const deliveryAnchor = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'relative',
    text: '30 days before delivery',
  });
  assert.equal(deliveryAnchor.relativeDaysBeforeEvent, undefined);
  assert.equal(deliveryAnchor.relativeDeadlineText, '30 days before delivery');
  assert.equal(deliveryAnchor.dueDate, undefined);
  const schedDelivery = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [deliveryAnchor] },
    [eventB],
    [eventB.id],
    1500,
  );
  assert.equal(schedDelivery.milestones[0]?.hasKnownDate, false);
  assert.equal(schedDelivery.milestones[0]?.dueDate, '');
  assert.equal(schedDelivery.milestones[0]?.relativeLabel, '30 days before delivery');
  assert.equal(schedDelivery.milestones[0]?.usesRelativeDeadline, false);

  // 5. "TBD" -> unresolved
  const tbdAnchor = applyMilestoneDeadlineEdit(baseMilestone, {
    kind: 'relative',
    text: 'TBD',
  });
  assert.equal(tbdAnchor.relativeDaysBeforeEvent, undefined);
  assert.equal(tbdAnchor.relativeDeadlineText, 'TBD');
  assert.equal(tbdAnchor.dueDate, undefined);
  const schedTbd = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [tbdAnchor] },
    [eventB],
    [eventB.id],
    1500,
  );
  assert.equal(schedTbd.milestones[0]?.hasKnownDate, false);
  assert.equal(schedTbd.milestones[0]?.dueDate, '');
  assert.equal(schedTbd.milestones[0]?.relativeLabel, 'TBD');
  assert.equal(schedTbd.milestones[0]?.usesRelativeDeadline, false);

  // 6. Explicit multi-event anchor selection is preserved for valid event/wedding offsets
  const multiUnselected = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [weddingAnchor] },
    [eventA, eventB],
    [eventA.id, eventB.id],
    1500,
  );
  assert.equal(multiUnselected.requiresEventAnchorSelection, true);
  assert.equal(multiUnselected.milestones[0]?.hasKnownDate, false);
  assert.equal(multiUnselected.milestones[0]?.dueDate, '');

  const multiSelected = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [weddingAnchor] },
    [eventA, eventB],
    [eventA.id, eventB.id],
    1500,
    eventB.id,
  );
  assert.equal(multiSelected.requiresEventAnchorSelection, false);
  assert.equal(multiSelected.selectedAnchorEventId, eventB.id);
  assert.equal(multiSelected.milestones[0]?.hasKnownDate, true);
  assert.equal(multiSelected.milestones[0]?.dueDate, '2027-08-12');

  // Non-event anchors remain unresolved even when an explicit event anchor is selected
  const multiSigning = deriveBookingScheduleDefaults(
    { ...quote, paymentMilestones: [signingAnchor] },
    [eventA, eventB],
    [eventA.id, eventB.id],
    1500,
    eventB.id,
  );
  assert.equal(multiSigning.requiresEventAnchorSelection, false);
  assert.equal(multiSigning.milestones[0]?.hasKnownDate, false);
  assert.equal(multiSigning.milestones[0]?.dueDate, '');
  assert.equal(multiSigning.milestones[0]?.relativeLabel, '30 days before contract signing');
  assert.equal(multiSigning.milestones[0]?.usesRelativeDeadline, false);
});

test('an explicit deadline clear survives a partial revision without changing the installment', () => {
  const previous = makeCleanQuote({ paymentMilestones: [{
    label: 'Deposit', amount: 250, dueDate: '2027-01-15', sourceExcerpt: 'Deposit $250',
  }] });
  const incoming = makeCleanQuote({ paymentMilestones: [
    applyMilestoneDeadlineEdit({ label: 'Deposit', dueDate: '03/04/2027' }, { kind: 'clear' }),
  ] });
  const { quote } = reconcileQuoteRevision(previous, JSON.parse(JSON.stringify(incoming)));
  const payment = quote.paymentMilestones?.[0];
  assert.equal(payment?.dueDate, undefined);
  assert.equal(payment?.relativeDaysBeforeEvent, undefined);
  assert.equal(payment?.relativeDeadlineText, '');
  assert.equal(payment?.amount, 250);
  assert.equal(payment?.sourceExcerpt, 'Deposit $250');
});

test('an invalid legacy deadline blocks booking while an inactive quote-level deadline does not', () => {
  const ws = createDemoWorkspace();
  const ambiguous = makeCleanQuote({ paymentMilestones: [{ label: 'Balance', dueDate: '03/04/2027' }] });
  const vendor = { ...ws.vendors[0], quotes: [ambiguous], activeQuoteId: ambiguous.id };
  assert.match(getVendorBookingEligibility(vendor, ws.events).blockingReasons.join(' '), /due date for "Balance"/);
  const withPackage = { ...ambiguous, packages: [{
    id: 'only', name: 'Only package', pricingModel: 'flat' as const, unitPrice: 1000, inclusions: [],
    paymentMilestones: [{ label: 'Balance', dueDate: '2027-04-03', amount: 1000 }],
  }] };
  assert.equal(calculateQuoteFinancials(withPackage, ws.events, vendor.eventIds).blockingReasons.some((reason) => /valid due date/.test(reason)), false);
});
