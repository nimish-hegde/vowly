import { randomUUID } from 'node:crypto';
import { EXTRA_GUEST_TREATMENTS, GUEST_PRICING_GROUP_PATTERN } from '../shared/finance/calculator.ts';
import { findUnresolvedMilestoneDates, normalizeIsoDate, normalizeQuoteMilestone } from '../shared/finance/dates.ts';
import { getVendorActiveQuote } from '../frontend/src/engine/financialCalculator.ts';
import {
  applyApproveQuote,
  applyConfirmBooking,
  applySaveDraftQuote,
  applySetPreferredVendor,
  applySetVendorArchived,
  applyToggleVendorAddOn,
  getActivePlanningTasks,
} from '../frontend/src/store/workspaceTransitions.ts';
import type {
  ActivityItem,
  FollowUpTask,
  ManualExpense,
  PaymentMilestone,
  Quote,
  Vendor,
  WeddingEvent,
  WeddingWorkspace,
} from '../frontend/src/types/vowly.ts';

export class WorkspaceActionError extends Error {}

type Check = (value: unknown) => boolean;
type Shape = Record<string, Check>;
type VendorDetails = Omit<Vendor, 'id' | 'quotes'>;

const invalid = (message = 'Check the workspace details and try saving again.'): never => {
  throw new WorkspaceActionError(message);
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const object = (shape: Shape): Check => (value) =>
  record(value) &&
  Object.keys(value).every((key) => Object.hasOwn(shape, key)) &&
  Object.entries(shape).every(([key, check]) => check(value[key]));
const oneOf = (...values: readonly unknown[]): Check => (value) => values.includes(value);
const optional = (check: Check): Check => (value) => value === undefined || check(value);
const nullable = (check: Check): Check => (value) => value === null || check(value);
const list = (check: Check): Check => (value) =>
  Array.isArray(value) && value.length <= 200 && value.every(check);
const text = (size = 4000): Check => (value) => typeof value === 'string' && value.length <= size;
const title: Check = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 300;
const id: Check = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,199}$/i.test(value) &&
  !Object.hasOwn(Object.prototype, value);
const flag: Check = (value) => typeof value === 'boolean';
const number = (min = 0, max = 100_000_000): Check => (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const date: Check = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  normalizeIsoDate(value) === value;
const dateOrEmpty: Check = (value) => value === '' || date(value);
const count: Check = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2000;
const amount = number();
const money: Check = (value) => typeof value === 'number' && amount(value) &&
  Math.abs(value * 100 - Math.round(value * 100)) < 0.0001;
const percent = number(0, 100);
const signedAmount = number(-100_000_000);
const category = oneOf('venue', 'catering', 'photography', 'videography', 'decor', 'dj',
  'entertainment', 'beauty', 'transportation', 'other');
const vendorStatus = oneOf('Researching', 'Shortlisted', 'Quoted', 'Revision pending', 'Declined');
const pricing = oneOf('flat', 'per_person', 'per_extra_guest', 'hourly', 'guest_ratio', 'percentage');
const tax = oneOf('included', 'excluded_plus_hst', 'unspecified_ontario_assumed', 'unspecified', 'tax_exempt');
const basis = oneOf('specific_line_items', 'food_subtotal', 'entire_subtotal', 'custom_amount', 'unknown');
const taxAndGratuity: Shape = {
  taxPercent: optional(nullable(percent)), gratuityStatus: optional(oneOf('included', 'excluded', 'unknown')),
  gratuityPercent: optional(nullable(percent)), gratuityBasis: optional(basis),
};
const scope: Shape = {
  eventId: optional(id), packageId: optional(id), evidenceId: optional(id),
};
const percentage: Shape = {
  percentageBasis: optional(basis), percentageTargetLabels: optional(list(text())),
  customBasisAmount: optional(amount),
};
const guestPricing = {
  guestPricingGroup: optional((value) => typeof value === 'string' && GUEST_PRICING_GROUP_PATTERN.test(value)),
  extraGuestTreatment: optional(oneOf(...EXTRA_GUEST_TREATMENTS)),
};
const line = object({
  ...scope, ...percentage, id, label: text(), pricingModel: pricing, unitPrice: signedAmount,
  manualAmountPending: optional(oneOf(true)), quantity: optional(amount), extractedHours: optional(amount),
  chargeType: optional(oneOf('mandatory', 'conditional', 'optional')), sourceExcerpt: optional(text()),
  isConditionalOvertime: optional(flag), includedPackageHours: optional(amount),
  ratioDivisor: optional(number(0.0001)), unitLabel: optional(text()), originalUnitPrice: optional(amount),
  isThirdParty: optional(flag), thirdPartyProvider: optional(text()), isFoodItem: optional(flag),
  minGuests: optional(amount), guestThreshold: optional(amount), ...guestPricing, pageReference: optional(text()), note: optional(text()),
});
const inclusion = object({
  category: optional(text()), name: text(), quantity: optional(amount), unit: optional(text()),
  durationHours: optional(amount), packageId: optional(id), sourceExcerpt: optional(text()),
});
const includedPrice = object({
  label: text(), extractedHours: optional(amount), sourceExcerpt: text(), packageId: optional(id),
});
const quoteMilestone = object({
  label: text(), amount: optional(amount), percent: optional(percent), dueDate: optional(text(200)),
  relativeDaysBeforeEvent: optional(amount), relativeDeadlineText: optional(text()), sourceExcerpt: optional(text()),
});
const quotePackage = object({
  ...taxAndGratuity, id, name: text(), pricingModel: oneOf('flat', 'per_person', 'unknown'),
  unitPrice: nullable(amount), minGuests: optional(amount), includedGuests: optional(amount),
  extraGuestRate: optional(amount), maxCapacity: optional(amount), hours: optional(amount),
  isFoodItem: optional(flag), fees: optional(list(line)), includedPricingItems: optional(list(includedPrice)),
  taxHandling: optional(tax), inclusions: list(text()), structuredInclusions: optional(list(inclusion)),
  deliveryTerms: optional(list(text())), paymentTermsSummary: optional(text()),
  paymentMilestones: optional(list(quoteMilestone)), depositAmount: optional(amount),
  depositPercent: optional(percent), evidenceId: optional(id), pageReference: optional(text()),
});
const revisionDecision: Check = (value) =>
  object({ action: oneOf('retain', 'accept', 'remove') })(value) ||
  object({ action: oneOf('replace'), targetId: id })(value) ||
  object({ action: oneOf('manual'), value: text() })(value);
const decisions: Check = (value) => record(value) && Object.keys(value).length <= 200 &&
  Object.entries(value).every(([key, decision]) => key.length <= 500 &&
    !Object.hasOwn(Object.prototype, key) && revisionDecision(decision));
const uuid: Check = (value) => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
const attachmentRefShape = object({
  attachmentId: uuid,
  fileName: (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200,
  mimeType: oneOf('application/pdf', 'image/png', 'image/jpeg'),
  sizeBytes: (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10 * 1024 * 1024,
});
const quoteShape = object({
  ...taxAndGratuity, id, title: text(), approvalState: oneOf('draft', 'approved'),
  quoteKind: oneOf('personalized', 'published_brochure'), receivedDate: text(80),
  sourceType: oneOf('pasted_message', 'pdf', 'screenshot'), sourceChannel: text(), sourceText: text(65_536),
  attachmentRef: optional(attachmentRefShape),
  manualEntry: optional(oneOf(true)), currency: oneOf('CAD', 'USD', 'UNKNOWN'),
  currencySource: oneOf('explicit_quote', 'inferred_canada', 'user_confirmed', 'unknown'),
  locationContext: optional(text()), taxHandling: tax, serviceDurationHours: optional(amount),
  extraHourRate: optional(amount), includedPricingItems: optional(list(includedPrice)),
  minGuests: optional(amount), maxCapacity: optional(amount), packages: optional(list(quotePackage)),
  selectedPackageId: optional(nullable(id)), lineItems: list(line),
  addOns: list(object({
    ...scope, ...percentage, id, label: text(), description: text(), pricePreTax: signedAmount,
    pricingModel: optional(pricing), quantity: optional(amount), ratioDivisor: optional(number(0.0001)),
    unitLabel: optional(text()), minGuests: optional(amount), guestThreshold: optional(amount), ...guestPricing,
    selected: flag, selectionConfirmed: optional(flag),
  })),
  unconfirmedFees: list(object({
    id, label: text(), description: text(), mandatory: flag, packageId: optional(id), evidenceId: optional(id),
    status: oneOf('unconfirmed', 'confirmed_amount', 'waived_or_included'), confirmedAmount: optional(amount),
  })),
  conflicts: list(object({
    id, fieldLabel: text(), description: text(), targetLineItemId: optional(id), resolvedOptionId: optional(id),
    options: list(object({ id, label: text(), sourceLabel: text(), amount: signedAmount,
      pricingModel: optional(pricing), evidenceId: optional(id) })),
  })),
  paymentOptions: optional(list(object({
    id, label: text(), method: oneOf('regular', 'cash'), adjustmentDelta: signedAmount,
    taxHandling: tax, note: text(), evidenceId: optional(id),
  }))),
  selectedPaymentOptionId: optional(id), inclusions: list(text()), structuredInclusions: optional(list(inclusion)),
  deliveryTerms: optional(list(text())), exclusions: optional(list(text())), restrictions: optional(list(text())),
  cateringAndBarSummary: optional(text()), avAndStaffingSummary: optional(text()), paymentTermsSummary: text(),
  paymentMilestones: optional(list(quoteMilestone)), depositAmount: optional(amount),
  depositPercent: optional(percent), clarificationQuestions: list(text()),
  evidenceSpans: list(object({ id, excerpt: text(), sourceLabel: text() })),
  sourceWarnings: optional(list(text())), sourceWarningsAcknowledged: optional(flag),
  vendorContact: optional(object({ name: optional(text()), email: optional(text()), phone: optional(text()) })),
  brochureReference: optional(object({
    packageName: text(), publishedPricePreTax: amount, isComparable: flag,
    comparabilityNote: text(), inclusionsSummary: text(),
  })),
  revisionDraft: optional(object({
    baselineQuoteId: id, mode: oneOf('partial', 'manual'), decisions: optional(decisions), note: optional(text()),
  })),
});

const vendorDetails: Shape = {
  name: title, category, eventIds: list(id), location: text(), contactName: text(),
  contactEmail: text(), contactPhone: text(), status: vendorStatus, isPreferred: flag,
  isDemoVenue: optional(oneOf(false)), notes: text(),
};
const eventShape = object({
  id, name: title, date: dateOrEmpty, dateDisplay: text(), time: text(), location: text(),
  guestCount: nullable(count), status: oneOf('Confirmed', 'In progress', 'Shortlisting', 'Early planning'),
  budgetAllowance: nullable(amount), tone: oneOf('sage', 'lavender', 'blush', 'peach', 'blue'),
  notes: optional(text()),
});
const expenseShape = object({
  id, name: title, eventIds: list(id), category, budgetAllowance: nullable(amount),
  estimatedAmount: nullable(amount), committedAmount: amount, paidAmount: amount,
  priceSource: oneOf('User-entered allowance', 'Vendor quote', 'Unpriced / TBD', 'Confirmed booking'),
  status: oneOf('Planned', 'Estimated', 'Unpriced', 'Booked'), notes: optional(text()),
});
const taskShape = object({
  title, description: text(), vendorId: optional(id), eventId: optional(id), assigneePartnerId: id,
  priority: oneOf('high', 'medium'), kind: oneOf('unresolved_fee', 'draft_quote', 'missing_quote', 'payment', 'decision'),
  status: oneOf('Open', 'Done'), dueLabel: optional(text()),
});
const bookingShape = object({
  vendorId: id, contractTotal: money, milestones: list(object({
    label: title, amount: money, dueDate: nullable(date), relativeDueLabel: optional(text()), payer: optional(text()),
    status: optional(oneOf('Upcoming', 'Due soon', 'Date TBD')), reminderEnabled: optional(flag),
  })),
});

function read<T>(check: Check, value: unknown, message?: string): T {
  if (!check(value)) invalid(message);
  return value as T;
}

function find<T extends { id: string }>(records: T[], value: unknown, label: string): T {
  const key = read<string>(id, value);
  return records.find((item) => item.id === key) ?? invalid(`${label} not found.`);
}

function update<T extends { id: string }>(items: T[], key: string, replace: (item: T) => T): T[] {
  return items.map((item) => item.id === key ? replace(item) : item);
}

function validateEventIds(workspace: WeddingWorkspace, values: string[]) {
  if (new Set(values).size !== values.length) invalid('Select each event only once.');
  for (const value of values) find(workspace.events, value, 'Event');
}

function activity(workspace: WeddingWorkspace, summary: string, category: ActivityItem['category']): WeddingWorkspace {
  const item: ActivityItem = {
    id: randomUUID(), timestampLabel: 'Just now', actorName: workspace.partners[0]?.name ?? 'Couple',
    summary, category,
  };
  return { ...workspace, activities: [item, ...workspace.activities].slice(0, 18) };
}

function clearQuoteClientHistory(value: unknown): Quote {
  if (!record(value)) return invalid();
  if (value.attachmentPreview !== undefined) {
    invalid('Embedded file previews cannot be saved in pilot mode. Upload the file as a private attachment.');
  }
  const input = { ...value };
  delete input.revisions;
  delete input.legacyReviewAcknowledged;
  delete input.attachmentPreview;
  const quote = read<Quote>(quoteShape, input);
  return {
    ...quote,
    paymentMilestones: quote.paymentMilestones?.map((m) => normalizeQuoteMilestone(m)),
    packages: quote.packages?.map((pkg) =>
      pkg.paymentMilestones
        ? { ...pkg, paymentMilestones: pkg.paymentMilestones.map((m) => normalizeQuoteMilestone(m)) }
        : pkg
    ),
    manualEntry: true,
  };
}

function validateQuoteReferences(workspace: WeddingWorkspace, quote: Quote) {
  const packages = quote.packages ?? [];
  const scoped = [...quote.lineItems, ...quote.addOns, ...packages.flatMap((option) => option.fees ?? [])];
  for (const item of scoped) {
    if (item.eventId) find(workspace.events, item.eventId, 'Event');
    if (item.packageId) find(packages, item.packageId, 'Package');
  }
  for (const fee of quote.unconfirmedFees) {
    if (fee.packageId) find(packages, fee.packageId, 'Package');
    if (fee.status === 'confirmed_amount' && fee.confirmedAmount === undefined) {
      invalid('Enter the confirmed fee amount or leave the fee unresolved.');
    }
  }
  for (const conflict of quote.conflicts) {
    if (conflict.resolvedOptionId) find(conflict.options, conflict.resolvedOptionId, 'Price option');
  }
  if (quote.selectedPackageId) find(packages, quote.selectedPackageId, 'Package');
  if (quote.selectedPaymentOptionId) find(quote.paymentOptions ?? [], quote.selectedPaymentOptionId, 'Payment option');
}

function applyQuoteAction(workspace: WeddingWorkspace, args: unknown[], asDraft: boolean): WeddingWorkspace {
  const [vendorId, details, candidate] = args;
  const vendor = vendorId === null ? undefined : find(workspace.vendors, vendorId, 'Vendor');
  const metadata = details === null ? null : read<VendorDetails>(object(vendorDetails), details);
  if (metadata) validateEventIds(workspace, metadata.eventIds);
  if (!vendor && !metadata) invalid('Enter vendor details for the new quote.');
  const quote = clearQuoteClientHistory(candidate);
  validateQuoteReferences(workspace, quote);
  if (quote.revisionDraft && !vendor) invalid('Link this revision to its existing vendor.');
  if (vendor && getVendorActiveQuote(vendor)?.approvalState === 'approved' && !quote.revisionDraft) {
    invalid('Edit the existing approved quote as a revision to preserve its history.');
  }
  if (vendor?.draftQuote && vendor.draftQuote.id !== quote.id && asDraft) {
    invalid('Resume the existing draft before saving a different quote for this vendor.');
  }
  const prior = vendor?.draftQuote?.id === quote.id ? vendor.draftQuote : undefined;
  if (!prior && !quote.revisionDraft && (quote.sourceType === 'pdf' || quote.sourceType === 'screenshot') && !quote.attachmentRef) {
    invalid('Upload a PDF, PNG, or JPEG file before saving this quote.');
  }
  if (
    prior &&
    (prior.sourceType !== quote.sourceType ||
      prior.sourceText !== quote.sourceText ||
      prior.attachmentRef?.attachmentId !== quote.attachmentRef?.attachmentId)
  ) {
    invalid('The saved draft’s original source cannot be replaced.');
  }
  if (prior?.sourceWarnings?.length) quote.sourceWarnings = [...new Set([...prior.sourceWarnings, ...(quote.sourceWarnings ?? [])])];
  const targetValue = args[asDraft ? 3 : 4];
  const targetId = vendor?.id ?? (targetValue === undefined || targetValue === null
    ? randomUUID() : read<string>(id, targetValue));
  if (!vendor && workspace.vendors.some((item) => item.id === targetId)) invalid('This vendor already exists.');
  if (asDraft) {
    const result = applySaveDraftQuote(workspace, vendor?.id ?? null, metadata, quote, targetId);
    if (result.blockingReason) invalid(result.blockingReason);
    return activity(result.workspace, `Saved draft quote for ${result.vendorName}.`, 'quote');
  }
  const note = args[3] == null ? undefined : read<string>(text(), args[3]);
  const unresolvedTopLevel = findUnresolvedMilestoneDates(quote.paymentMilestones);
  if (unresolvedTopLevel.length > 0 && !quote.packages?.some((p) => p.id === quote.selectedPackageId && p.paymentMilestones?.length)) {
    const first = unresolvedTopLevel[0]!;
    invalid(`Confirm a valid due date (YYYY-MM-DD) or convert "${first.label}" ("${first.rawDueDate}") to relative / TBD before approving.`);
  }
  const result = applyApproveQuote(workspace, vendor?.id ?? null, metadata, quote, targetId, note);
  if (!result.approved) invalid(result.blockingReasons[0]);
  if (result.duplicate) return result.workspace;
  return activity(result.workspace, `Approved quote for ${result.vendorName}.`, quote.revisionDraft ? 'revision' : 'quote');
}

function applyBooking(workspace: WeddingWorkspace, value: unknown): WeddingWorkspace {
  const input = read<{
    vendorId: string;
    contractTotal: number;
    milestones: Pick<PaymentMilestone, 'label' | 'amount' | 'dueDate' | 'relativeDueLabel' | 'payer'>[];
  }>(bookingShape, value, 'Check the booking schedule. Mark any payments as paid after confirming the booking.');
  const milestones = input.milestones.map((item) => ({
    label: item.label, amount: item.amount, dueDate: item.dueDate, relativeDueLabel: item.relativeDueLabel,
    payer: item.payer, status: item.dueDate ? 'Upcoming' as const : 'Date TBD' as const,
    reminderEnabled: Boolean(item.dueDate),
  }));
  const result = applyConfirmBooking(workspace, { ...input, milestones });
  if (!result.booked) invalid(result.blockingReasons[0]);
  return activity(result.workspace, `Confirmed booking with ${result.vendorName}.`, 'booking');
}

export function applyPilotWorkspaceAction(workspace: WeddingWorkspace, input: unknown): WeddingWorkspace {
  const { type, args } = read<{ type: string; args: unknown[] }>(object({
    type: text(40), args: (value) => Array.isArray(value) && value.length <= 5,
  }), input);
  const [first, second, third] = args;
  switch (type) {
    case 'updateWorkspaceMeta': {
      const patch = read<Partial<Pick<WeddingWorkspace, 'name' | 'coupleNames' | 'location' | 'dateRangeLabel' | 'budgetTarget'>>>(
        object({ name: optional(title), coupleNames: optional(title), location: optional(text()),
          dateRangeLabel: optional(text()), budgetTarget: optional(nullable(amount)) }), first);
      return { ...workspace, ...patch };
    }
    case 'upsertEvent': {
      const event = read<WeddingEvent>(eventShape, first);
      const existing = workspace.events.some((item) => item.id === event.id);
      const events = existing ? update(workspace.events, event.id, () => event) : [...workspace.events, event];
      return activity({ ...workspace, events }, `${existing ? 'Updated' : 'Created'} event "${event.name}".`, 'event');
    }
    case 'updateEventGuestCount': {
      const event = find(workspace.events, first, 'Event');
      const guestCount = read<number | null>(nullable(count), second);
      return { ...workspace, events: update(workspace.events, event.id, (item) => ({ ...item, guestCount })) };
    }
    case 'deleteEvent': {
      const event = find(workspace.events, first, 'Event');
      const referencesEvent = (quote: Quote) => [quote.lineItems, quote.addOns, ...(quote.packages ?? []).map((item) => item.fees ?? [])]
        .some((items) => items.some((item) => item.eventId === event.id));
      if (workspace.vendors.some((item) => item.eventIds.includes(event.id) ||
          item.draftVendorMetadata?.eventIds.includes(event.id) || item.quotes.some(referencesEvent) ||
          (item.draftQuote && referencesEvent(item.draftQuote))) ||
          workspace.manualExpenses.some((item) => item.eventIds.includes(event.id)) ||
          workspace.payments.some((item) => item.eventId === event.id) ||
          workspace.tasks.some((item) => item.eventId === event.id)) {
        invalid('Remove linked records before deleting this event so their history stays intact.');
      }
      return activity({ ...workspace, events: workspace.events.filter((item) => item.id !== event.id) },
        `Removed event "${event.name}".`, 'event');
    }
    case 'addVendor': {
      const details = read<Vendor>(object({ ...vendorDetails, id, quotes: (value) => Array.isArray(value) && value.length === 0 }), first);
      if (details.isPreferred || !oneOf('Researching', 'Shortlisted', 'Declined')(details.status) ||
          workspace.vendors.some((item) => item.id === details.id)) invalid('Enter a new vendor without financial commitments.');
      validateEventIds(workspace, details.eventIds);
      return activity({ ...workspace, vendors: [details, ...workspace.vendors] }, `Added "${details.name}".`, 'quote');
    }
    case 'updateVendor': {
      const vendor = find(workspace.vendors, first, 'Vendor');
      const patch = read<Partial<Pick<Vendor, 'status' | 'notes'>>>(object({
        status: optional(vendorStatus), notes: optional(text()),
      }), second);
      if (vendor.archived) invalid('Restore this vendor before making changes.');
      if (patch.status && (vendor.status === 'Booked' || vendor.bookedContractTotal != null ||
          vendor.bookedDate || workspace.payments.some((item) => item.vendorId === vendor.id))) {
        invalid('This vendor has a financial commitment. Its booking status cannot be changed here.');
      }
      if ((patch.status === 'Quoted' && !vendor.quotes.some((item) => item.approvalState === 'approved')) ||
          (patch.status === 'Revision pending' && !vendor.draftQuote)) {
        invalid('Save or review a quote before using this status.');
      }
      return { ...workspace, vendors: update(workspace.vendors, vendor.id, (item) => ({ ...item, ...patch })) };
    }
    case 'setPreferredVendor': {
      const vendor = find(workspace.vendors, first, 'Vendor');
      const result = applySetPreferredVendor(workspace, vendor.id, { requireApprovedQuote: true });
      if (result.blockingReason) invalid(result.blockingReason);
      return activity(result.workspace, `Selected ${vendor.name} as preferred estimate.`, 'quote');
    }
    case 'setVendorArchived': {
      const vendor = find(workspace.vendors, first, 'Vendor');
      const archived = read<boolean>(flag, second);
      const confirmed = third == null ? false : read<boolean>(flag, third);
      const result = applySetVendorArchived(workspace, vendor.id, archived, confirmed);
      if (result.blockingReason) invalid(result.blockingReason);
      return result.workspace;
    }
    case 'toggleVendorAddOn': {
      const result = applyToggleVendorAddOn(workspace, read<string>(id, first), read<string>(id, second), read<string>(id, third));
      if (result.blockingReason) invalid(result.blockingReason);
      return result.workspace;
    }
    case 'saveDraftQuote':
      return applyQuoteAction(workspace, args, true);
    case 'approveQuote':
      return applyQuoteAction(workspace, args, false);
    case 'removeQuoteAttachment': {
      const vendor = find(workspace.vendors, first, 'Vendor');
      const targetQuoteId = read<string>(id, second);
      const targetAttachmentId = read<string>(uuid, third);
      const target = [...vendor.quotes, vendor.draftQuote].find((item) =>
        item?.id === targetQuoteId && item.attachmentRef?.attachmentId === targetAttachmentId);
      if (!target) invalid('Attachment reference not found on this quote.');
      const stripAttachment = (quote: Quote): Quote => {
        if (quote.attachmentRef?.attachmentId !== targetAttachmentId) return quote;
        const { attachmentRef: _removed, ...rest } = quote;
        return rest;
      };
      // A manual revision can carry forward the same file. Storage removal
      // deletes that one file, so unlink every reference without changing terms.
      const vendors = workspace.vendors.map((item) => {
        const quotes = item.quotes.map(stripAttachment);
        const draftQuote = item.draftQuote && stripAttachment(item.draftQuote);
        if (quotes.every((quote, index) => quote === item.quotes[index]) && draftQuote === item.draftQuote) return item;
        return { ...item, quotes, draftQuote };
      });
      return activity({ ...workspace, vendors }, `Removed attached source file from ${vendor.name}.`, 'quote');
    }
    case 'confirmBooking':
      return applyBooking(workspace, first);
    case 'upsertManualExpense': {
      const expense = read<ManualExpense>(expenseShape, first);
      validateEventIds(workspace, expense.eventIds);
      const prior = workspace.manualExpenses.find((item) => item.id === expense.id);
      if (expense.committedAmount !== (prior?.committedAmount ?? 0) || expense.paidAmount !== (prior?.paidAmount ?? 0) ||
          (expense.status === 'Booked' && prior?.status !== 'Booked') ||
          (expense.priceSource === 'Confirmed booking' && prior?.priceSource !== 'Confirmed booking')) {
        invalid('Expense editing cannot establish or change a commitment or payment.');
      }
      const next = prior?.committedAmount || prior?.paidAmount
        ? { ...expense, status: prior.status, priceSource: prior.priceSource } : expense;
      const manualExpenses = prior
        ? update(workspace.manualExpenses, expense.id, () => next)
        : [next, ...workspace.manualExpenses];
      return activity({ ...workspace, manualExpenses }, `Saved budget expense "${expense.name}".`, 'event');
    }
    case 'deleteManualExpense': {
      const expense = find(workspace.manualExpenses, first, 'Expense');
      if (expense.committedAmount || expense.paidAmount || expense.status === 'Booked') {
        invalid('This expense has a commitment or payment and cannot be removed.');
      }
      return { ...workspace, manualExpenses: workspace.manualExpenses.filter((item) => item.id !== expense.id) };
    }
    case 'markPaymentPaid':
    case 'undoPaymentPaid':
    case 'updatePaymentPayer':
    case 'togglePaymentReminder': {
      const payment = find(workspace.payments, first, 'Payment');
      let next: PaymentMilestone = payment;
      if (type === 'markPaymentPaid' && payment.status !== 'Paid') {
        const payer = read<string>(text(300), second).trim() || payment.payer || 'Couple';
        next = { ...payment, status: 'Paid', paidDate: new Date().toISOString().slice(0, 10),
          paidBy: payer, payer, reminderEnabled: false };
      } else if (type === 'undoPaymentPaid' && payment.status === 'Paid') {
        next = { ...payment, status: payment.dueDate ? 'Upcoming' : 'Date TBD', paidDate: undefined,
          paidBy: undefined, reminderEnabled: Boolean(payment.dueDate) };
      } else if (type === 'updatePaymentPayer') {
        next = { ...payment, payer: read<string>(text(300), second).trim() || 'Unassigned' };
      } else if (type === 'togglePaymentReminder' && payment.dueDate && payment.status !== 'Paid') {
        next = { ...payment, reminderEnabled: !payment.reminderEnabled };
      }
      if (next === payment) return workspace;
      const updated = { ...workspace, payments: update(workspace.payments, payment.id, () => next) };
      if (type === 'markPaymentPaid') return activity(updated, `Marked ${payment.label} as paid.`, 'payment');
      if (type === 'undoPaymentPaid') return activity(updated, `Moved ${payment.label} back to unpaid.`, 'payment');
      return updated;
    }
    case 'addTask': {
      const task = read<Omit<FollowUpTask, 'id'>>(taskShape, first);
      if (task.eventId) find(workspace.events, task.eventId, 'Event');
      if (task.vendorId && find(workspace.vendors, task.vendorId, 'Vendor').archived) {
        invalid('Restore this vendor before adding a follow-up.');
      }
      find(workspace.partners, task.assigneePartnerId, 'Assignee');
      return { ...workspace, tasks: [{ ...task, id: randomUUID() }, ...workspace.tasks] };
    }
    case 'reassignTask':
    case 'toggleTaskStatus': {
      const task = find(getActivePlanningTasks(workspace), first, 'Follow-up');
      const next: FollowUpTask = type === 'reassignTask'
        ? { ...task, assigneePartnerId: find(workspace.partners, second, 'Assignee').id }
        : { ...task, status: task.status === 'Open' ? 'Done' : 'Open' };
      return { ...workspace, tasks: update(workspace.tasks, task.id, () => next) };
    }
    default:
      return invalid('This action is unavailable in the pilot.');
  }
}
