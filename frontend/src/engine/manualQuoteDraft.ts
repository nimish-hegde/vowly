import type { PilotQuoteAttachmentRef, Quote, QuoteAttachmentPreview, QuoteLineItem, QuotePackageOption } from '../types/vowly';

function hasInvalidManualLines(items: QuoteLineItem[] | undefined): boolean {
  return Boolean(items?.some((item) => !item.label.trim() || item.manualAmountPending));
}

function resolveSelectedPackage(quote: Quote): QuotePackageOption | undefined {
  const packages = quote.packages ?? [];
  if (packages.length === 1) return packages[0];
  return quote.selectedPackageId ? packages.find((pkg) => pkg.id === quote.selectedPackageId) : undefined;
}

export function hasIncompleteManualPricing(quote: Quote): boolean {
  if (!quote.manualEntry) return false;
  if (hasInvalidManualLines(quote.lineItems)) return true;
  const packages = quote.packages ?? [];
  const selected = resolveSelectedPackage(quote);
  if (hasInvalidManualLines(selected?.fees)) return true;
  if (selected && !selected.name.trim()) return true;
  return quote.lineItems.length === 0 && packages.length === 0;
}

export function createManualQuoteDraft(source: {
  sourceType: Quote['sourceType'];
  sourceChannel: string;
  sourceText: string;
  attachmentPreview?: QuoteAttachmentPreview;
  attachmentRef?: PilotQuoteAttachmentRef;
}): Quote {
  const now = new Date();
  return {
    ...source,
    id: `q-manual-${now.getTime()}`,
    title: 'Manually entered quote',
    approvalState: 'draft',
    quoteKind: 'personalized',
    receivedDate: now.toISOString().slice(0, 10),
    manualEntry: true,
    currency: 'UNKNOWN',
    currencySource: 'unknown',
    taxHandling: 'unspecified',
    lineItems: [],
    addOns: [],
    unconfirmedFees: [],
    conflicts: [],
    inclusions: [],
    paymentTermsSummary: '',
    clarificationQuestions: [],
    evidenceSpans: [],
  };
}
