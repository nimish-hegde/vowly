import { getSelectedPackageOption, type QuoteCalculationResult } from '../engine/financialCalculator.ts';
import type { Quote, QuoteLineItem } from '../types/vowly.ts';

export interface PercentageTargetCandidate {
  key: string;
  label: string;
  amount: number | null;
  kind: 'package' | 'line_item' | 'fee' | 'addon';
  statusNote?: string;
}

export interface PercentageTargetSelectionState {
  selectedKeys: Set<string>;
  unmatchedTargets: string[];
  unconfirmedSelectedLabels: string[];
}

const normalizeLabel = (label: string) => label.trim().toLowerCase();

/**
 * Returns the selectable non-percentage target items in the current quote / selected package scope,
 * matching the exact base-item scope evaluated by `shared/finance/calculator.ts`.
 */
export function getPercentageTargetCandidates(
  quote: Quote,
  calc: QuoteCalculationResult,
): PercentageTargetCandidate[] {
  const selectedPackage = getSelectedPackageOption(quote).selectedPackage;
  const percentageLineIds = new Set<string>();
  for (const item of quote.lineItems) {
    if (item.pricingModel === 'percentage') percentageLineIds.add(item.id);
  }
  for (const pkg of quote.packages ?? []) {
    for (const fee of pkg.fees ?? []) {
      if (fee.pricingModel === 'percentage') percentageLineIds.add(fee.id);
    }
  }

  const byKey = new Map<string, PercentageTargetCandidate>();
  const addCandidate = (candidate: Omit<PercentageTargetCandidate, 'key'>) => {
    const trimmed = candidate.label.trim();
    if (!trimmed) return;
    const key = normalizeLabel(trimmed);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...candidate, key, label: trimmed });
      return;
    }
    byKey.set(key, {
      ...existing,
      amount:
        existing.amount === null || candidate.amount === null
          ? null
          : Math.round((existing.amount + candidate.amount) * 100) / 100,
      statusNote: existing.statusNote ?? candidate.statusNote,
    });
  };

  for (const row of calc.lineItemBreakdowns) {
    if (percentageLineIds.has(row.id)) continue;
    addCandidate({
      label: row.label,
      amount: row.amount,
      kind: row.id.startsWith('pkg-') ? 'package' : 'line_item',
    });
  }

  for (const fee of quote.unconfirmedFees) {
    if (fee.packageId && fee.packageId !== selectedPackage?.id) continue;
    const amount =
      fee.status === 'confirmed_amount' && typeof fee.confirmedAmount === 'number'
        ? fee.confirmedAmount
        : fee.status === 'waived_or_included'
          ? 0
          : null;
    const statusNote =
      fee.status === 'confirmed_amount'
        ? 'Confirmed fee'
        : fee.status === 'waived_or_included'
          ? 'Included / waived'
          : 'Unconfirmed — confirm fee to calculate';
    addCandidate({
      label: fee.label,
      amount,
      kind: 'fee',
      statusNote,
    });
  }

  for (const addOn of quote.addOns) {
    if (!addOn.selected) continue;
    if ((addOn.pricingModel ?? 'flat') === 'percentage') continue;
    if (addOn.packageId && addOn.packageId !== selectedPackage?.id) continue;
    const impact = calc.addOnImpacts.find((entry) => entry.id === addOn.id);
    addCandidate({
      label: addOn.label,
      amount: impact?.pricePreTax ?? addOn.pricePreTax,
      kind: 'addon',
      statusNote: 'Selected add-on',
    });
  }

  return [...byKey.values()];
}

export function getPercentageTargetSelectionState(
  targetLabels: string[] | undefined,
  candidates: PercentageTargetCandidate[],
): PercentageTargetSelectionState {
  const rawTargets = (targetLabels ?? []).map((label) => label.trim()).filter(Boolean);
  const selectedKeys = new Set<string>();
  const unconfirmedSelectedLabels: string[] = [];

  for (const candidate of candidates) {
    const matched = rawTargets.some((target) => candidate.key.includes(target.toLowerCase()));
    if (!matched) continue;
    selectedKeys.add(candidate.key);
    if (candidate.amount === null) {
      unconfirmedSelectedLabels.push(candidate.label);
    }
  }

  const unmatchedTargets = rawTargets.filter((target) => {
    const norm = target.toLowerCase();
    return !candidates.some((candidate) => candidate.key.includes(norm));
  });

  return { selectedKeys, unmatchedTargets, unconfirmedSelectedLabels };
}

export function togglePercentageTarget(
  currentTargetLabels: string[] | undefined,
  candidate: PercentageTargetCandidate,
  candidates: PercentageTargetCandidate[],
): string[] | undefined {
  const { selectedKeys } = getPercentageTargetSelectionState(currentTargetLabels, candidates);
  const nextKeys = new Set(selectedKeys);
  if (nextKeys.has(candidate.key)) {
    nextKeys.delete(candidate.key);
    // Drop any shorter selected target that would still substring-match this unchecked candidate.
    for (const other of candidates) {
      if (nextKeys.has(other.key) && candidate.key.includes(other.key)) {
        nextKeys.delete(other.key);
      }
    }
  } else {
    nextKeys.add(candidate.key);
  }
  const nextLabels = candidates
    .filter((entry) => nextKeys.has(entry.key))
    .map((entry) => entry.label);
  return nextLabels.length > 0 ? nextLabels : undefined;
}

export function clearUnmatchedPercentageTargets(
  currentTargetLabels: string[] | undefined,
  candidates: PercentageTargetCandidate[],
): string[] | undefined {
  const { selectedKeys } = getPercentageTargetSelectionState(currentTargetLabels, candidates);
  const nextLabels = candidates
    .filter((entry) => selectedKeys.has(entry.key))
    .map((entry) => entry.label);
  return nextLabels.length > 0 ? nextLabels : undefined;
}

export function isItemScopedToOtherPackage(
  quote: Quote,
  itemPackageId?: string,
): boolean {
  const packages = quote.packages ?? [];
  if (packages.length < 2 || !itemPackageId) return false;
  const normalizedScope = itemPackageId.trim().toLowerCase();
  const matchesPackage = packages.some(
    (pkg) => pkg.id.trim().toLowerCase() === normalizedScope,
  );
  if (!matchesPackage) return false;
  const selectedPackage = getSelectedPackageOption(quote).selectedPackage;
  return selectedPackage?.id.trim().toLowerCase() !== normalizedScope;
}

export function getScopedPercentageItems(
  quote: Quote,
  calc: QuoteCalculationResult,
  candidates: PercentageTargetCandidate[],
): {
  unresolvedLineItems: QuoteLineItem[];
  packagePercentageFees: QuoteLineItem[];
  unresolvedAddOns: Quote['addOns'];
} {
  const selectedPackage = getSelectedPackageOption(quote).selectedPackage;
  const lineItemIds = new Set(quote.lineItems.map((item) => item.id));
  const packagePercentageFees = (selectedPackage?.fees ?? []).filter(
    (fee) => fee.pricingModel === 'percentage' && !lineItemIds.has(fee.id),
  );
  const unresolvedIds = new Set(
    calc.lineItemBreakdowns
      .filter((row) => row.unresolvedBasis)
      .map((row) => row.id),
  );
  const seen = new Set<string>();
  const unresolvedLineItems: QuoteLineItem[] = [];
  for (const item of [...quote.lineItems, ...packagePercentageFees]) {
    if (seen.has(item.id)) continue;
    if (item.pricingModel === 'percentage' && unresolvedIds.has(item.id)) {
      seen.add(item.id);
      unresolvedLineItems.push(item);
    }
  }

  const unresolvedAddOns = quote.addOns.filter((addOn) => {
    if (!addOn.selected || (addOn.pricingModel ?? 'flat') !== 'percentage') return false;
    if (addOn.packageId && addOn.packageId !== selectedPackage?.id) return false;
    const basis = addOn.percentageBasis ?? 'unknown';
    if (basis === 'unknown') return true;
    if (basis === 'custom_amount') {
      return (
        addOn.customBasisAmount === undefined ||
        !Number.isFinite(addOn.customBasisAmount) ||
        addOn.customBasisAmount < 0
      );
    }
    if (basis === 'specific_line_items') {
      const state = getPercentageTargetSelectionState(addOn.percentageTargetLabels, candidates);
      return state.selectedKeys.size === 0 || state.unconfirmedSelectedLabels.length > 0;
    }
    return false;
  });

  return { unresolvedLineItems, packagePercentageFees, unresolvedAddOns };
}
