import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  buildBookingMilestones,
  calculateWorkspaceFinancials,
  deriveBookingScheduleDefaults,
} from '../frontend/src/engine/financialCalculator.ts';
import { createManualQuoteDraft } from '../frontend/src/engine/manualQuoteDraft.ts';
import { mapBackendExtractionToFrontendResult } from '../frontend/src/services/quoteExtractor.ts';
import type { WeddingWorkspace } from '../frontend/src/types/vowly.ts';
import { applyPilotWorkspaceAction, WorkspaceActionError } from './pilot-workspace-actions.ts';

function workspace(): WeddingWorkspace {
  return {
    id: 'workspace-a', name: 'Synthetic wedding', coupleNames: 'Synthetic', location: '',
    dateRangeLabel: '', weddingStyle: '', currency: 'CAD', budgetTarget: null, isDemoWorkspace: false,
    partners: [], events: [], vendors: [], manualExpenses: [], payments: [], tasks: [], activities: [],
  };
}

const details = {
  name: 'Synthetic vendor', category: 'other', eventIds: [], location: '', contactName: '',
  contactEmail: '', contactPhone: '', status: 'Quoted', isPreferred: true, notes: '',
};

function apply(ws: WeddingWorkspace, type: string, ...args: unknown[]) {
  return applyPilotWorkspaceAction(ws, { type, args });
}

function approvedQuote() {
  const draft = createManualQuoteDraft({
    sourceType: 'pasted_message', sourceChannel: 'Email', sourceText: 'Synthetic service CAD 100',
  });
  return {
    ...draft, currency: 'CAD', currencySource: 'user_confirmed', taxHandling: 'included',
    lineItems: [{ id: 'line-a', label: 'Service', pricingModel: 'flat', unitPrice: 100 }],
  };
}

test('pilot blocks arbitrary snapshots, vendor state injection, and embedded attachments', () => {
  const ws = workspace();
  assert.throws(() => apply(ws, 'updateWorkspaceMeta', { budgetTarget: 100, payments: [] }), WorkspaceActionError);
  assert.throws(() => apply(ws, 'addVendor', {
    ...details, id: 'vendor-a', status: 'Shortlisted', isPreferred: false, quotes: [], bookedContractTotal: 100,
  }), WorkspaceActionError);
  assert.throws(() => apply(ws, 'saveDraftQuote', null, details, {
    ...approvedQuote(), attachmentPreview: { dataUrl: 'data:application/pdf;base64,AAAA' },
  }), /Embedded file previews/);
  assert.throws(() => apply(ws, 'saveDraftQuote', null, details, {
    ...approvedQuote(), sourceType: 'pdf',
  }), /Upload a PDF, PNG, or JPEG/);
  assert.throws(() => apply(ws, 'invitePartner', 'Synthetic partner', 'synthetic@example.test'), WorkspaceActionError);
});

test('pilot preserves incomplete draft source and blocks invalid approval', () => {
  const source = 'Synthetic service without a price';
  const draft = createManualQuoteDraft({ sourceType: 'pasted_message', sourceChannel: 'Email', sourceText: source });
  const ws = apply(workspace(), 'saveDraftQuote', null, details, draft, 'vendor-a');
  assert.equal(ws.vendors[0]?.draftQuote?.sourceText, source);
  assert.equal(ws.vendors[0]?.isPreferred, false);
  assert.deepEqual(ws.vendors[0]?.quotes, []);
  assert.throws(() => apply(ws, 'setPreferredVendor', 'vendor-a'), /Approve a quote/);
  assert.throws(() => apply(ws, 'approveQuote', 'vendor-a', details, draft), WorkspaceActionError);
  assert.throws(() => apply(ws, 'saveDraftQuote', 'vendor-a', details, {
    ...draft, sourceText: 'Replacement source',
  }), /original source/);
  assert.throws(() => apply(ws, 'approveQuote', 'vendor-a', details, {
    ...draft, currency: 'JPY',
  }), WorkspaceActionError);
  assert.throws(() => apply(ws, 'approveQuote', 'vendor-a', details, {
    ...draft, currency: 'CAD', manualEntry: undefined,
  }), /Enter and name the quoted charges/);
  assert.throws(() => apply(ws, 'approveQuote', 'vendor-a', details, {
    ...draft, currency: 'CAD', lineItems: [{ id: 'line-a', label: 'Service', pricingModel: 'flat', unitPrice: 100 }],
    unconfirmedFees: [{ id: 'fee-a', label: 'Mandatory fee', description: '', mandatory: true, status: 'confirmed_amount' }],
  }), /confirmed fee amount/);
});

test('pilot applies mixed-currency revision guards and retains the approved quote', () => {
  const baseline = approvedQuote();
  const ws = apply(workspace(), 'approveQuote', null, details, baseline, null, 'vendor-a');
  const revised = {
    ...baseline, id: 'revised-quote', currency: 'USD',
    revisionDraft: { baselineQuoteId: baseline.id, mode: 'partial' },
  };
  assert.throws(() => apply(ws, 'approveQuote', 'vendor-a', details, {
    ...revised, revisionDraft: undefined,
  }), /Edit the existing approved quote as a revision/);
  assert.throws(() => apply(ws, 'approveQuote', 'vendor-a', details, revised), /currenc/i);
  assert.equal(ws.vendors[0]?.quotes[0]?.currency, 'CAD');
});

test('pilot round-trips structured tiers and blocks uncovered approvals, bookings and add-on edits', () => {
  const draft = {
    ...approvedQuote(),
    lineItems: [{ id: 'base', label: 'Dinner', pricingModel: 'per_person', unitPrice: 75,
      guestThreshold: 120, guestPricingGroup: 'dinner' }],
    addOns: [{ id: 'extra', label: 'Added guests', description: '', pricingModel: 'per_extra_guest', pricePreTax: 85,
      guestThreshold: 120, guestPricingGroup: 'dinner', extraGuestTreatment: 'replacement', selected: true }],
  };
  const event = { id: 'event-a', name: 'Reception', guestCount: 150, includedInFinancials: true };
  const testWorkspace = { ...workspace(), events: [event] };
  const scopedDetails = { ...details, eventIds: [event.id] };
  const saved = apply(testWorkspace, 'saveDraftQuote', null, scopedDetails, draft, 'vendor-a');
  const persisted = JSON.parse(JSON.stringify(saved)) as WeddingWorkspace;
  const restored = persisted.vendors[0]!.draftQuote!;
  assert.equal(restored.lineItems[0]?.guestPricingGroup, 'dinner');
  assert.equal(restored.addOns[0]?.extraGuestTreatment, 'replacement');
  const declined = { ...restored, addOns: restored.addOns.map((item) => ({ ...item, selected: false })) };
  assert.throws(() => apply(persisted, 'approveQuote', 'vendor-a', scopedDetails, declined), /guest-tier pricing/);
  const approved = apply(persisted, 'approveQuote', 'vendor-a', scopedDetails, restored);
  assert.throws(() => apply(approved, 'toggleVendorAddOn', 'vendor-a', restored.id, 'extra'), /guest-tier pricing/);
  const increasedGuests = { ...approved, events: [{ ...event, guestCount: 150 }],
    vendors: approved.vendors.map((vendor) => ({ ...vendor,
      quotes: vendor.quotes.map((quote) => ({ ...quote, addOns: declined.addOns })),
    })) };
  const booking = { vendorId: 'vendor-a', contractTotal: 9000, milestones: [] };
  assert.throws(() => apply(increasedGuests, 'confirmBooking', booking), /guest-tier pricing/);
});

test('pilot requires separate paid action and preserves booked commitments', () => {
  const price = approvedQuote();
  let ws = apply(workspace(), 'approveQuote', null, details, { ...price, revisions: [{}] }, null, 'vendor-a');
  assert.equal(ws.vendors[0]?.activeQuoteId, price.id);
  assert.equal(ws.vendors[0]?.quotes[0]?.revisions, undefined);
  const originalBooking = { vendorId: 'vendor-a', contractTotal: 100, milestones: [
    { label: 'Deposit', dueDate: '2027-02-03', amount: 100, payer: 'Synthetic', reminderEnabled: false, status: 'Upcoming' },
  ] };
  assert.throws(() => apply(ws, 'confirmBooking', { ...originalBooking, milestones: [
    { ...originalBooking.milestones[0], status: 'Paid', paidBy: 'Synthetic' },
  ] }), /Mark any payments as paid/);
  assert.throws(() => apply(ws, 'confirmBooking', { ...originalBooking, contractTotal: 200 }), /add up/);
  ws = apply(ws, 'confirmBooking', originalBooking);
  assert.equal(ws.vendors[0]?.bookedContractTotal, 100);
  assert.equal(ws.payments[0]?.status, 'Upcoming');
  assert.equal(ws.payments[0]?.paidBy, undefined);
  assert.throws(() => apply(ws, 'confirmBooking', originalBooking), /already booked/);
  assert.throws(() => apply(ws, 'updateVendor', 'vendor-a', { status: 'Declined' }), /financial commitment/);
  assert.throws(() => apply(ws, 'setVendorArchived', 'vendor-a', true, true), /cannot be archived/);
  assert.ok(ws.payments[0]);
  const paid = apply(ws, 'markPaymentPaid', ws.payments[0].id, 'Synthetic');
  assert.equal(paid.payments[0]?.status, 'Paid');
  assert.equal(paid.payments[0]?.paidBy, 'Synthetic');
  assert.equal(paid.payments.length, 1);
});

test('pilot booking reconciles new installments against paid history and omits zero rows', () => {
  const ws = apply(workspace(), 'approveQuote', null, details, approvedQuote(), null, 'vendor-a');
  const paid = {
    id: 'existing-payment', label: 'Deposit', vendorId: 'vendor-a', vendorName: 'Synthetic vendor',
    amount: 100, dueDate: null, status: 'Paid' as const, paidBy: 'Tester', paidDate: '2026-12-02',
    reminderEnabled: false,
  };
  const withPaid = { ...ws, payments: [paid] };
  const omitted = { label: 'Deposit', amount: 0, dueDate: null };
  const future = { label: 'Spring installment', amount: 400, dueDate: '2027-03-16' };
  const full = apply(withPaid, 'confirmBooking', { vendorId: 'vendor-a', contractTotal: 100, milestones: [omitted] });
  assert.deepEqual(full.payments, [paid]);
  const partial = apply(withPaid, 'confirmBooking', {
    vendorId: 'vendor-a', contractTotal: 500, milestones: [omitted, future],
  });
  assert.deepEqual(partial.payments[0], paid);
  assert.equal(partial.payments.length, 2);
  assert.equal(partial.payments[1]?.status, 'Upcoming');
  assert.equal(partial.payments[1]?.amount, 400);
  assert.equal(partial.payments[1]?.dueDate, '2027-03-16');
  for (const contractTotal of [99, 499, 501]) {
    assert.throws(() => apply(withPaid, 'confirmBooking', {
      vendorId: 'vendor-a', contractTotal, milestones: contractTotal === 99 ? [] : [omitted, future],
    }), /add up/);
  }
  assert.deepEqual(withPaid.payments, [paid]);
});

test('pilot add-on edits leave superseded approved quotes intact', () => {
  const price = approvedQuote();
  const ws = apply(workspace(), 'approveQuote', null, details, price, null, 'vendor-a');
  const vendor = ws.vendors[0]!;
  const old = { ...vendor.quotes[0]!, id: 'old-quote' };
  const withHistory = { ...ws, vendors: [{ ...vendor, quotes: [...vendor.quotes, old] }] };
  assert.throws(() => apply(withHistory, 'toggleVendorAddOn', 'vendor-a', old.id, 'add-on'), /active approved quote/);
});

test('pilot event deletion keeps unrelated expenses and blocks linked record loss', () => {
  const event = {
    id: 'event-a', name: 'Synthetic ceremony', date: '', dateDisplay: 'Date TBD', time: '',
    location: '', guestCount: null, status: 'Early planning', budgetAllowance: null, tone: 'sage',
  };
  const expense = {
    id: 'expense-a', name: 'Synthetic expense', category: 'other', eventIds: [], budgetAllowance: 30,
    estimatedAmount: 30, committedAmount: 0, paidAmount: 0, priceSource: 'User-entered allowance', status: 'Estimated',
  };
  const ws = apply(apply(workspace(), 'upsertEvent', event), 'upsertManualExpense', expense);
  const deleted = apply(ws, 'deleteEvent', event.id);
  assert.deepEqual(deleted.events, []);
  assert.deepEqual(deleted.manualExpenses, [expense]);
  const linked = apply(ws, 'upsertManualExpense', { ...expense, eventIds: [event.id] });
  assert.throws(() => apply(linked, 'deleteEvent', event.id), /linked records/);
  assert.throws(() => apply(ws, 'upsertManualExpense', { ...expense, paidAmount: 30 }), /cannot establish/);
});

test('pilot attachment linking and deletion preserve approved amounts, bookings, and payment history', () => {
  const attachmentId = randomUUID();
  const attachmentRef = {
    attachmentId,
    fileName: 'venue-quote.pdf',
    mimeType: 'application/pdf' as const,
    sizeBytes: 2048,
  };
  const quote = {
    ...approvedQuote(),
    sourceType: 'pdf' as const,
    sourceChannel: 'Uploaded PDF Quote',
    sourceText: '',
    attachmentRef,
  };
  let ws = apply(workspace(), 'approveQuote', null, details, quote, null, 'vendor-a');
  assert.deepEqual(ws.vendors[0]?.quotes[0]?.attachmentRef, attachmentRef);
  ws = apply(ws, 'confirmBooking', {
    vendorId: 'vendor-a',
    contractTotal: 100,
    milestones: [
      { label: 'Deposit', dueDate: '2027-02-03', amount: 40, payer: 'Couple', reminderEnabled: false, status: 'Upcoming' },
      { label: 'Balance', dueDate: '2027-06-03', amount: 60, payer: 'Couple', reminderEnabled: false, status: 'Upcoming' },
    ],
  });
  ws = apply(ws, 'markPaymentPaid', ws.payments[0]!.id, 'Partner A');
  const beforeFinance = calculateWorkspaceFinancials(ws);

  const afterRemove = apply(ws, 'removeQuoteAttachment', 'vendor-a', quote.id, attachmentId);
  const afterFinance = calculateWorkspaceFinancials(afterRemove);
  assert.equal(afterRemove.vendors[0]?.quotes[0]?.attachmentRef, undefined);
  assert.equal(afterRemove.vendors[0]?.quotes[0]?.approvalState, 'approved');
  assert.equal(afterRemove.vendors[0]?.bookedContractTotal, 100);
  assert.equal(afterRemove.payments[0]?.status, 'Paid');
  assert.equal(afterRemove.payments[1]?.status, 'Upcoming');
  assert.equal(afterFinance.projectedSpend, beforeFinance.projectedSpend);
  assert.equal(afterFinance.projectedSpend, 100);
  assert.equal(afterFinance.committedSpend, beforeFinance.committedSpend);
  assert.equal(afterFinance.committedSpend, 100);
  assert.equal(afterFinance.paidToDate, beforeFinance.paidToDate);
  assert.equal(afterFinance.paidToDate, 40);
  assert.throws(() => apply(afterRemove, 'removeQuoteAttachment', 'vendor-a', quote.id, attachmentId), /not found/);
});

test('removing attachment from a saved draft quote preserves entered details and allows saving and approving', () => {
  const attachmentId = randomUUID();
  const attachmentRef = {
    attachmentId,
    fileName: 'draft-quote.pdf',
    mimeType: 'application/pdf' as const,
    sizeBytes: 1500,
  };
  const incompleteDraft = {
    ...createManualQuoteDraft({
      sourceType: 'pdf',
      sourceChannel: 'Uploaded PDF Quote',
      sourceText: '',
      attachmentRef,
    }),
    currency: 'CAD' as const,
    currencySource: 'user_confirmed' as const,
    taxHandling: 'included' as const,
    lineItems: [{ id: 'line-draft', label: 'Band', pricingModel: 'flat' as const, unitPrice: 950 }],
  };
  const draftDetails = { ...details, status: 'Revision pending' as const, isPreferred: false };
  let ws = apply(workspace(), 'saveDraftQuote', null, draftDetails, incompleteDraft, 'vendor-draft');
  assert.deepEqual(ws.vendors[0]?.draftQuote?.attachmentRef, attachmentRef);

  ws = apply(ws, 'removeQuoteAttachment', 'vendor-draft', incompleteDraft.id, attachmentId);
  const updatedDraft = ws.vendors[0]?.draftQuote;
  assert.ok(updatedDraft);
  assert.equal(updatedDraft.attachmentRef, undefined);
  assert.equal(updatedDraft.lineItems[0]?.unitPrice, 950);

  // Subsequent re-save and approval of the unlinked draft succeed cleanly with intact pricing
  const reSaved = apply(ws, 'saveDraftQuote', 'vendor-draft', draftDetails, updatedDraft);
  assert.equal(reSaved.vendors[0]?.draftQuote?.attachmentRef, undefined);
  const approved = apply(reSaved, 'approveQuote', 'vendor-draft', { ...draftDetails, status: 'Quoted', isPreferred: true }, updatedDraft);
  assert.equal(approved.vendors[0]?.quotes[0]?.approvalState, 'approved');
  assert.equal(approved.vendors[0]?.quotes[0]?.lineItems[0]?.unitPrice, 950);
  const preferred = apply(approved, 'setPreferredVendor', 'vendor-draft');
  assert.equal(calculateWorkspaceFinancials(preferred).projectedSpend, 950);
});

test('older and shared attachment references can be removed on active and archived vendors', () => {
  const oldId = randomUUID();
  const currentId = randomUUID();
  const attachment = (attachmentId: string) => ({
    attachmentId, fileName: 'quote.pdf', mimeType: 'application/pdf' as const, sizeBytes: 2048,
  });
  const previous = { ...approvedQuote(), sourceType: 'pdf' as const, attachmentRef: attachment(oldId) };
  const ws = apply(workspace(), 'approveQuote', null, details, previous, null, 'vendor-a');
  const revision = {
    ...previous, id: 'revised-quote', attachmentRef: attachment(currentId),
    revisionDraft: { baselineQuoteId: previous.id, mode: 'manual' },
    lineItems: previous.lineItems.map((item) => ({ ...item, unitPrice: 120 })),
  };
  const revised = apply(ws, 'approveQuote', 'vendor-a', details, revision);
  const vendor = revised.vendors[0]!;
  assert.equal(vendor.quotes.length, 2);
  assert.equal(vendor.quotes[0]?.attachmentRef?.attachmentId, oldId);
  for (const archived of [false, true]) {
    const input = { ...revised, vendors: [{ ...vendor, archived, draftQuote: { ...previous, id: 'draft-shared', attachmentRef: attachment(oldId) } }] };
    const output = apply(input, 'removeQuoteAttachment', 'vendor-a', previous.id, oldId);
    assert.equal(output.vendors[0]?.quotes[0]?.attachmentRef, undefined);
    assert.equal(output.vendors[0]?.quotes[1]?.attachmentRef?.attachmentId, currentId);
    assert.equal(output.vendors[0]?.draftQuote?.attachmentRef, undefined);
    assert.equal(output.vendors[0]?.archived, archived);
    assert.deepEqual(calculateWorkspaceFinancials(output), calculateWorkspaceFinancials(input));
    assert.deepEqual(output.payments, input.payments);
  }
});

test('pilot confirmBooking blocks per-guest quotes until event guest attendance is set and permits flat-only quotes', () => {
  const evt = {
    id: 'evt-tbd', name: 'Reception', date: '', dateDisplay: 'Date TBD', time: '',
    location: '', guestCount: null, status: 'Early planning', budgetAllowance: null, tone: 'sage',
  };
  const scoped = { ...details, eventIds: [evt.id] };
  const perGuest = {
    ...approvedQuote(),
    taxHandling: 'included',
    lineItems: [
      { id: 'li-pg', label: 'Dinner', pricingModel: 'per_person', unitPrice: 80 },
      { id: 'li-room', label: 'Room fee', pricingModel: 'flat', unitPrice: 300 },
    ],
  };
  const ws = apply(apply(workspace(), 'upsertEvent', evt), 'approveQuote', null, scoped, perGuest, null, 'ven-pg');
  assert.throws(() => apply(ws, 'confirmBooking', { vendorId: 'ven-pg', contractTotal: 300, milestones: [] }), /guest count/i);

  const ws10 = apply(ws, 'upsertEvent', { ...evt, guestCount: 10 });
  const booked10 = apply(ws10, 'confirmBooking', {
    vendorId: 'ven-pg', contractTotal: 1100, milestones: [{ label: 'Full', amount: 1100, dueDate: null }],
  });
  assert.equal(booked10.vendors[0]?.bookedContractTotal, 1100);

  const flatOnly = { ...perGuest, id: 'q-flat', lineItems: [perGuest.lineItems[1]!] };
  const wsFlat = apply(apply(workspace(), 'upsertEvent', evt), 'approveQuote', null, scoped, flatOnly, null, 'ven-flat');
  const bookedFlat = apply(wsFlat, 'confirmBooking', {
    vendorId: 'ven-flat', contractTotal: 300, milestones: [{ label: 'Full', amount: 300, dueDate: null }],
  });
  assert.equal(bookedFlat.vendors[0]?.bookedContractTotal, 300);
});

test('pilot workspace actions block foreign-currency preference and booking while preserving matching currency flows', () => {
  for (const [wsCurrency, quoteCurrency] of [['CAD', 'USD'], ['USD', 'CAD']] as const) {
    const base = { ...workspace(), currency: wsCurrency };
    const foreignQuote = {
      ...approvedQuote(), id: `q-${quoteCurrency.toLowerCase()}`, currency: quoteCurrency,
      taxHandling: 'included', lineItems: [{ id: 'li-1', label: 'Flat', pricingModel: 'flat', unitPrice: 100 }],
    };
    const saved = apply(base, 'approveQuote', null, { ...details, isPreferred: true }, foreignQuote, null, 'ven-fx');
    assert.equal(saved.vendors[0]?.quotes[0]?.currency, quoteCurrency);
    assert.equal(saved.vendors[0]?.isPreferred, false);
    assert.throws(() => apply(saved, 'setPreferredVendor', 'ven-fx'), new RegExp(`${quoteCurrency}.*${wsCurrency}.*convert`, 'i'));
    assert.throws(() => apply(saved, 'confirmBooking', {
      vendorId: 'ven-fx', contractTotal: 100, milestones: [{ label: 'Full', amount: 100, dueDate: null }],
    }), new RegExp(`${quoteCurrency}.*${wsCurrency}.*convert`, 'i'));
  }

  const usdWs = { ...workspace(), currency: 'USD' as const };
  const usdQuote = {
    ...approvedQuote(), id: 'q-usd-match', currency: 'USD', taxHandling: 'included',
    lineItems: [{ id: 'li-1', label: 'Flat', pricingModel: 'flat', unitPrice: 100 }],
  };
  const savedUsd = apply(usdWs, 'approveQuote', null, { ...details, isPreferred: false }, usdQuote, null, 'ven-usd');
  const preferredUsd = apply(savedUsd, 'setPreferredVendor', 'ven-usd');
  assert.equal(preferredUsd.vendors[0]?.isPreferred, true);
  const bookedUsd = apply(preferredUsd, 'confirmBooking', {
    vendorId: 'ven-usd', contractTotal: 100, milestones: [{ label: 'Full', amount: 100, dueDate: null }],
  });
  assert.equal(bookedUsd.vendors[0]?.bookedContractTotal, 100);

  // Existing booked CAD vendor ($100 contract, $30 paid) cannot accept USD quote via hosted actions
  const cadQuote = {
    ...approvedQuote(), id: 'q-cad-booked', currency: 'CAD', taxHandling: 'included',
    lineItems: [{ id: 'li-cad', label: 'Flat', pricingModel: 'flat', unitPrice: 100 }],
  };
  const bookedCadBase = apply(
    apply(workspace(), 'approveQuote', null, { ...details, isPreferred: true }, cadQuote, null, 'ven-cad-booked'),
    'confirmBooking',
    { vendorId: 'ven-cad-booked', contractTotal: 100, milestones: [{ label: 'Deposit', amount: 30, dueDate: null }, { label: 'Balance', amount: 70, dueDate: null }] }
  );
  const bookedCadPaid = apply(bookedCadBase, 'markPaymentPaid', bookedCadBase.payments[0]!.id, 'Alex');
  const usdIncoming = {
    ...cadQuote, id: 'q-usd-bad', currency: 'USD',
    revisionDraft: { baselineQuoteId: 'q-cad-booked', mode: 'manual' },
  };
  assert.throws(() => apply(bookedCadPaid, 'approveQuote', 'ven-cad-booked', null, usdIncoming, null), /booked contract currency/i);
  assert.throws(() => apply(bookedCadPaid, 'approveQuote', 'ven-cad-booked', null, { ...cadQuote, id: 'q-usd-raw', currency: 'USD' }, null), /revision|currency/i);
  const bookedNoQuote = {
    ...bookedCadPaid,
    vendors: bookedCadPaid.vendors.map((v) => v.id === 'ven-cad-booked' ? { ...v, quotes: [], activeQuoteId: undefined } : v),
  };
  assert.throws(() => apply(bookedNoQuote, 'approveQuote', 'ven-cad-booked', null, { ...cadQuote, id: 'q-usd-nq', currency: 'USD' }, null), /booked in CAD.*USD quote/i);
  const unknownIncoming = { ...cadQuote, id: 'q-unknown-bad', currency: 'UNKNOWN', currencySource: 'unknown' };
  assert.throws(() => apply(bookedCadPaid, 'approveQuote', 'ven-cad-booked', null, {
    ...unknownIncoming, revisionDraft: { baselineQuoteId: 'q-cad-booked', mode: 'manual' },
  }, null), /confirm currency|booked contract currency/i);
  assert.throws(() => apply(bookedCadPaid, 'approveQuote', 'ven-cad-booked', null, unknownIncoming, null), /revision|confirm currency/i);
  assert.throws(() => apply(bookedNoQuote, 'approveQuote', 'ven-cad-booked', null, unknownIncoming, null), /confirm currency/i);
  const hostedTotals = calculateWorkspaceFinancials(bookedCadPaid);
  assert.deepEqual([hostedTotals.committedSpend, hostedTotals.paidToDate], [100, 30]);
  assert.equal(bookedCadPaid.vendors[0]?.activeQuoteId, 'q-cad-booked');
});

test('hosted setPreferredVendor blocks competing alternatives when an overlapping booking exists and allows disjoint/unbooked switches', () => {
  const evt1 = { id: 'evt-1', name: 'Reception', date: '', dateDisplay: 'TBD', time: '', location: '', guestCount: null, status: 'Early planning', budgetAllowance: null, tone: 'sage' };
  const evt2 = { ...evt1, id: 'evt-2', name: 'Ceremony' };
  const quote = (id: string, amount = 100) => ({
    ...approvedQuote(), id, taxHandling: 'included',
    lineItems: [{ id: `li-${id}`, label: 'Package', pricingModel: 'flat', unitPrice: amount }],
  });
  let ws = apply(apply(workspace(), 'upsertEvent', evt1), 'upsertEvent', evt2);
  ws = apply(ws, 'approveQuote', null, { ...details, name: 'Booked Photo', category: 'photography', eventIds: ['evt-1'], isPreferred: true }, quote('q-a', 100), null, 'ven-a');
  ws = apply(ws, 'confirmBooking', { vendorId: 'ven-a', contractTotal: 100, milestones: [{ label: 'Deposit', amount: 30, dueDate: null }, { label: 'Final', amount: 70, dueDate: null }] });
  ws = apply(ws, 'markPaymentPaid', ws.payments[0]!.id, 'Alex');
  ws = apply(ws, 'approveQuote', null, { ...details, name: 'Competing Photo', category: 'photography', eventIds: ['evt-1'], isPreferred: true }, quote('q-b', 100), null, 'ven-b');

  assert.throws(() => apply(ws, 'setPreferredVendor', 'ven-b'), /Booked Photo.*already booked/i);
  const totals = calculateWorkspaceFinancials(ws);
  assert.deepEqual([totals.projectedSpend, totals.committedSpend, totals.paidToDate], [100, 100, 30]);

  const disjoint = apply(ws, 'approveQuote', null, { ...details, name: 'Ceremony Photo', category: 'photography', eventIds: ['evt-2'], isPreferred: false }, quote('q-c', 100), null, 'ven-c');
  const preferredDisjoint = apply(disjoint, 'setPreferredVendor', 'ven-c');
  assert.equal(preferredDisjoint.vendors.find((v) => v.id === 'ven-c')?.isPreferred, true);
  const disjointTotals = calculateWorkspaceFinancials(preferredDisjoint);
  assert.deepEqual([disjointTotals.projectedSpend, disjointTotals.committedSpend, disjointTotals.paidToDate], [200, 100, 30]);

  const legacyUsdPayment = {
    id: 'pay-usd-ov', vendorId: 'ven-usd-ov', vendorName: 'Legacy US Photo', eventId: 'evt-1',
    label: 'USD Deposit', amount: 40, dueDate: '2026-10-01', status: 'Paid' as const, paidDate: '2026-10-01', reminderEnabled: false,
  };
  const wsLegacyUsd = {
    ...apply(apply(workspace(), 'upsertEvent', evt1), 'approveQuote', null, { ...details, name: 'CAD Photo', category: 'photography', eventIds: ['evt-1'], isPreferred: false }, quote('q-cad-ov', 250), null, 'ven-cad-ov'),
    vendors: [
      {
        ...details, id: 'ven-usd-ov', name: 'Legacy US Photo', category: 'photography' as const, eventIds: ['evt-1'],
        status: 'Booked' as const, isPreferred: true, bookedContractTotal: 100, bookedDate: '2026-10-01',
        quotes: [{ ...quote('q-usd-ov', 100), currency: 'USD' as const }], activeQuoteId: 'q-usd-ov',
      },
      ...apply(apply(workspace(), 'upsertEvent', evt1), 'approveQuote', null, { ...details, name: 'CAD Photo', category: 'photography', eventIds: ['evt-1'], isPreferred: false }, quote('q-cad-ov', 250), null, 'ven-cad-ov').vendors,
    ],
    payments: [legacyUsdPayment],
  };
  const preferredCad = apply(wsLegacyUsd, 'setPreferredVendor', 'ven-cad-ov');
  assert.equal(preferredCad.vendors.find((v) => v.id === 'ven-cad-ov')?.isPreferred, true);
  assert.equal(preferredCad.vendors.find((v) => v.id === 'ven-usd-ov')?.bookedContractTotal, 100);
  assert.deepEqual(preferredCad.payments, [legacyUsdPayment]);
  const legacyHostedTotals = calculateWorkspaceFinancials(preferredCad);
  assert.deepEqual([legacyHostedTotals.projectedSpend, legacyHostedTotals.committedSpend, legacyHostedTotals.paidToDate], [250, 0, 0]);
});

test('hosted serialized actions save, resume, and approve valid package-only quotes while blocking incomplete ones', () => {
  const send = (ws: WeddingWorkspace, type: string, ...args: unknown[]) =>
    applyPilotWorkspaceAction(ws, JSON.parse(JSON.stringify({ type, args })));
  const evidence = [
    { id: 'ev-1', excerpt: 'Starter package CAD $500 tax included', sourceLabel: 'Email' },
    { id: 'ev-2', excerpt: 'Deluxe package CAD $900 tax included', sourceLabel: 'Email' },
  ];
  const pkgDraft = {
    ...createManualQuoteDraft({
      sourceType: 'pasted_message', sourceChannel: 'Email',
      sourceText: 'Starter package CAD $500 tax included\nDeluxe package CAD $900 tax included',
    }),
    id: 'q-pkg-only',
    title: 'Package Only Quote',
    currency: 'CAD',
    currencySource: 'explicit_quote',
    taxHandling: 'included',
    gratuityStatus: 'included',
    selectedPackageId: null,
    packages: [
      { id: 'pkg-500', name: 'Starter', pricingModel: 'flat', unitPrice: 500, inclusions: ['4h coverage'], evidenceId: 'ev-1' },
      { id: 'pkg-900', name: 'Deluxe', pricingModel: 'flat', unitPrice: 900, inclusions: ['8h coverage'], evidenceId: 'ev-2' },
    ],
    evidenceSpans: evidence,
  };

  // 1. Save as draft with unselected packages, reject approval while unselected
  const withDraft = send(workspace(), 'saveDraftQuote', null, { ...details, name: 'Pkg Vendor', isPreferred: false }, pkgDraft, 'ven-pkg');
  const resumed = JSON.parse(JSON.stringify(withDraft.vendors[0]!.draftQuote!));
  assert.throws(() => send(withDraft, 'approveQuote', 'ven-pkg', null, resumed), /Select one package/);

  // 2. Select CAD $500 package, approve via serialized hosted action, verify total, evidence, and persistence
  const withSelected = { ...resumed, selectedPackageId: 'pkg-500' };
  const approved = send(withDraft, 'approveQuote', 'ven-pkg', { ...details, name: 'Pkg Vendor', isPreferred: true }, withSelected);
  const reloaded = JSON.parse(JSON.stringify(approved)) as WeddingWorkspace;
  const savedQuote = reloaded.vendors[0]!.quotes[0]!;
  assert.equal(savedQuote.selectedPackageId, 'pkg-500');
  assert.deepEqual(savedQuote.evidenceSpans, evidence);
  assert.equal(calculateWorkspaceFinancials(reloaded).projectedSpend, 500);

  // 3. Incomplete packages, unnamed/pending manual lines blocked; ordinary & mixed line-item quotes still succeed
  assert.throws(() => send(withDraft, 'approveQuote', 'ven-pkg', null, {
    ...withSelected, packages: [{ ...pkgDraft.packages[0]!, unitPrice: null, pricingModel: 'unknown' }, pkgDraft.packages[1]!],
  }), /Confirm the base price/);
  assert.throws(() => send(withDraft, 'approveQuote', 'ven-pkg', null, {
    ...withSelected, packages: [{ ...pkgDraft.packages[0]!, name: ' ' }, pkgDraft.packages[1]!],
  }), /Enter and name/);
  assert.throws(() => send(withDraft, 'approveQuote', 'ven-pkg', null, {
    ...withSelected, selectedPackageId: null, packages: undefined,
    lineItems: [{ id: 'li-p', label: 'Flat', pricingModel: 'flat', unitPrice: 0, manualAmountPending: true }],
  }), /Enter and name/);
  const mixed = send(workspace(), 'approveQuote', null, { ...details, isPreferred: true }, {
    ...withSelected, id: 'q-mixed', lineItems: [{ id: 'li-add', label: 'Rush fee', pricingModel: 'flat', unitPrice: 50 }],
  }, null, 'ven-mixed');
  assert.equal(calculateWorkspaceFinancials(mixed).projectedSpend, 550);
  const lineOnly = send(workspace(), 'approveQuote', null, { ...details, isPreferred: true }, approvedQuote(), null, 'ven-line');
  assert.equal(calculateWorkspaceFinancials(lineOnly).projectedSpend, 100);
});

test('F1: normalizes January/March 2027 milestones on hosted draft/approve, rejects unresolved dates cleanly, and preserves booked/paid history', () => {
  const send = (ws: WeddingWorkspace, type: string, ...args: unknown[]) =>
    apply(ws, type, ...JSON.parse(JSON.stringify(args)));

  const evtCeremony = {
    id: 'evt-ceremony', name: 'Ceremony', date: '2027-09-11', dateDisplay: 'Sep 11, 2027',
    time: '10:00 AM', location: 'Toronto', guestCount: 80, status: 'Early planning' as const,
    budgetAllowance: 4000, tone: 'sage' as const,
  };
  const evtReception = {
    ...evtCeremony, id: 'evt-reception', name: 'Reception', budgetAllowance: 18000,
  };
  let baseWs: WeddingWorkspace = { ...workspace(), events: [evtCeremony, evtReception] };

  // Existing booked vendor + paid payment must stay intact throughout
  const existingQuote = { ...approvedQuote(), id: 'q-booked' };
  baseWs = send(baseWs, 'approveQuote', null, { ...details, name: 'Booked Florist', category: 'decor', eventIds: ['evt-ceremony'] }, existingQuote, null, 'ven-florist');
  baseWs = send(baseWs, 'confirmBooking', {
    vendorId: 'ven-florist',
    contractTotal: 100,
    milestones: [{ label: 'Deposit', amount: 100, dueDate: '2027-01-01', payer: 'Synthetic', status: 'Upcoming', reminderEnabled: true }],
  });
  const depositPaymentId = baseWs.payments[0]!.id;
  baseWs = send(baseWs, 'markPaymentPaid', depositPaymentId, 'Synthetic', '2026-12-01');
  assert.equal(calculateWorkspaceFinancials(baseWs).paidToDate, 100);

  // 1. Reproduce UAT Q3 Studio Lumen payload with "January 15, 2027" & "March 15, 2027"
  const rawMessage = 'Studio Lumen CAD $2,100 excl 13% HST. Retainer $500 due January 15, 2027; second payment $800 due March 15, 2027; final payment $800 due 30 days before the wedding.';
  const mapped = mapBackendExtractionToFrontendResult({
    session: {
      id: 'sess-lumen',
      draftQuote: {
        vendorName: 'Studio Lumen',
        category: 'photographer',
        events: ['Ceremony', 'Reception'],
        quoteKind: 'initial',
        currency: 'CAD',
        taxStatus: 'excluded',
        taxPercent: 13,
        gratuityStatus: 'unknown',
        gratuityPercent: null,
        lineItems: [
          {
            label: '8-hour wedding package',
            pricingType: 'flat',
            amount: 2100,
            originalAmount: 2400,
            chargeType: 'mandatory',
            sourceExcerpt: 'CAD $2,100',
          },
        ],
        paymentTerms: {
          depositAmount: 500,
          methodRule: 'etransfer',
          milestones: [
            { label: 'Retainer', amount: 500, dueDate: 'January 15, 2027', sourceExcerpt: 'Retainer $500 due January 15, 2027' },
            { label: 'Second payment', amount: 800, dueDate: 'March 15, 2027', sourceExcerpt: 'second payment $800 due March 15, 2027' },
            { label: 'Final payment', amount: 800, relativeDaysBeforeEvent: 30, relativeDeadlineText: '30 days before the wedding' },
          ],
        },
        openQuestions: [],
      },
    },
  }, { sourceType: 'pasted_message', sourceChannel: 'Email', rawText: rawMessage });

  assert.equal(mapped.quote.paymentMilestones?.[0]?.dueDate, '2027-01-15');
  assert.equal(mapped.quote.paymentMilestones?.[1]?.dueDate, '2027-03-15');
  assert.equal(mapped.quote.paymentMilestones?.[2]?.dueDate, undefined);
  assert.equal(mapped.quote.paymentMilestones?.[2]?.relativeDaysBeforeEvent, 30);

  const lumenMeta = {
    ...details, name: 'UAT Studio Lumen', category: 'photography' as const,
    eventIds: ['evt-ceremony', 'evt-reception'], isPreferred: false,
  };

  // Save as Draft works and leaves financials untouched
  const withDraft = send(baseWs, 'saveDraftQuote', null, lumenMeta, mapped.quote, 'ven-lumen');
  assert.equal(calculateWorkspaceFinancials(withDraft).projectedSpend, 100);
  assert.equal(calculateWorkspaceFinancials(withDraft).paidToDate, 100);
  const savedDraft = withDraft.vendors.find((v) => v.id === 'ven-lumen')!.draftQuote!;
  assert.equal(savedDraft.paymentMilestones?.[0]?.dueDate, '2027-01-15');
  assert.equal(savedDraft.paymentMilestones?.[0]?.sourceExcerpt, 'Retainer $500 due January 15, 2027');
  assert.equal(savedDraft.paymentMilestones?.[1]?.dueDate, '2027-03-15');
  assert.ok(savedDraft.evidenceSpans.some((e) => e.excerpt === 'CAD $2,100'));

  // Approve Quote succeeds (including direct raw date payload bypassing mapper) and calculates 2,373
  const approved = send(withDraft, 'approveQuote', 'ven-lumen', { ...lumenMeta, isPreferred: true }, {
    ...savedDraft,
    paymentMilestones: [
      { label: 'Retainer', amount: 500, dueDate: 'January 15, 2027', sourceExcerpt: 'Retainer $500 due January 15, 2027' },
      { label: 'Second payment', amount: 800, dueDate: 'March 15, 2027', sourceExcerpt: 'second payment $800 due March 15, 2027' },
      { label: 'Final payment', amount: 800, relativeDaysBeforeEvent: 30, relativeDeadlineText: '30 days before the wedding' },
    ],
  });
  assert.equal(calculateWorkspaceFinancials(approved).projectedSpend, 2473); // $100 Florist + $2,373 Studio Lumen
  assert.equal(calculateWorkspaceFinancials(approved).paidToDate, 100);
  const approvedQuoteSaved = approved.vendors.find((v) => v.id === 'ven-lumen')!.quotes[0]!;
  assert.equal(approvedQuoteSaved.paymentMilestones?.[0]?.dueDate, '2027-01-15');
  assert.equal(approvedQuoteSaved.paymentMilestones?.[1]?.dueDate, '2027-03-15');

  // 2. Verify multi-event anchor + 3-installment PR #50 reconciliation from saved quote
  const scheduleUnresolved = deriveBookingScheduleDefaults(approvedQuoteSaved, approved.events, ['evt-ceremony', 'evt-reception'], 2373);
  assert.equal(scheduleUnresolved.requiresEventAnchorSelection, true);
  const scheduleResolved = deriveBookingScheduleDefaults(approvedQuoteSaved, approved.events, ['evt-ceremony', 'evt-reception'], 2373, 'evt-reception');
  assert.equal(scheduleResolved.requiresEventAnchorSelection, false);
  assert.equal(scheduleResolved.milestones[0]?.dueDate, '2027-01-15');
  assert.equal(scheduleResolved.milestones[1]?.dueDate, '2027-03-15');
  assert.equal(scheduleResolved.milestones[2]?.dueDate, '2027-08-12'); // 30 days before 2027-09-11
  const bookingRows = buildBookingMilestones({
    contractTotal: 2373, depositAmount: 500, depositDate: '2027-01-15', depositPayer: 'Synthetic',
    coupleNames: 'Synthetic', balanceHasKnownDate: true, balanceDueDate: '2027-08-12',
    balanceRelativeLabel: '', balancePayer: 'Unassigned',
    explicitMilestones: scheduleResolved.milestones.map((m, idx) => (idx === 2 ? { ...m, amount: 1073 } : m)),
    defaultPayer: 'Synthetic',
  });
  const afterBooking = send(approved, 'confirmBooking', { vendorId: 'ven-lumen', contractTotal: 2373, milestones: bookingRows });
  assert.equal(calculateWorkspaceFinancials(afterBooking).committedSpend, 2473);
  assert.equal(calculateWorkspaceFinancials(afterBooking).paidToDate, 100);

  // 3. Ambiguous / invalid dates ("03/04/2027", "February 29, 2027") save as draft without changing financials,
  //    but fail approveQuote with field-level actionable error until corrected in Review.
  for (const [idx, badDate] of ['03/04/2027', 'February 29, 2027', '2100-02-29', 'January 15'].entries()) {
    const ambiguousDraft = {
      ...approvedQuote(),
      id: `q-bad-${idx}`,
      paymentMilestones: [{ label: 'Installment 1', amount: 100, dueDate: badDate }],
    };
    const vId = `ven-ambig-${idx}`;
    const draftWs = send(baseWs, 'saveDraftQuote', null, { ...details, name: 'Ambiguous Dates', isPreferred: false }, ambiguousDraft, vId);
    assert.equal(draftWs.vendors.find((v) => v.id === vId)?.draftQuote?.paymentMilestones?.[0]?.dueDate, badDate);
    assert.equal(calculateWorkspaceFinancials(draftWs).projectedSpend, 100); // unchanged
    assert.throws(
      () => send(draftWs, 'approveQuote', vId, { ...details, name: 'Ambiguous Dates', isPreferred: true }, ambiguousDraft),
      new RegExp(`Installment 1.*${badDate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );
    const corrected = { ...ambiguousDraft, paymentMilestones: [{ label: 'Installment 1', amount: 100, dueDate: '2027-03-04' }] };
    const resolvedWs = send(draftWs, 'approveQuote', vId, { ...details, name: 'Ambiguous Dates', isPreferred: true }, corrected);
    assert.equal(resolvedWs.vendors.find((v) => v.id === vId)?.quotes[0]?.paymentMilestones?.[0]?.dueDate, '2027-03-04');
  }
});
