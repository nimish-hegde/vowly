import { getSelectedPackageOption, type QuoteCalculationResult } from '../engine/financialCalculator.ts';
import type { Quote, QuoteLineItem } from '../types/vowly.ts';

export interface PercentageTargetCandidate {
  key: string;
  label: string;
  normalizedLabel: string;
  amount: number | null;
  kind: 'package' | 'line_item' | 'fee' | 'addon';
  statusNote?: string;
}

export interface PercentageTargetSelectionState {
  selectedKeys: Set<string>;
  unmatchedTargets: string[];
  unconfirmedSelectedLabels: string[];
}

export interface PercentageTargetToggleResult {
  safe: boolean;
  nextTargetLabels: string[] | undefined;
  conflictReason?: string;
  extraMatchedLabels: string[];
}

const normalizeLabel = (label: string) => label.trim().toLowerCase();

/**
 * Returns the selectable non-percentage target rows in the current quote / selected package scope,
 * matching the exact base-item scope evaluated by `shared/finance/calculator.ts`.
 * Each active row keeps its own candidate entry so duplicate labels are never silently merged.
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

  const candidates: PercentageTargetCandidate[] = [];
  const usedKeys = new Set<string>();
  const addCandidate = (
    baseKey: string,
    candidate: Omit<PercentageTargetCandidate, 'key' | 'normalizedLabel'>,
  ) => {
    const trimmed = candidate.label.trim();
    if (!trimmed) return;
    let key = baseKey;
    let suffix = 2;
    while (usedKeys.has(key)) {
      key = `${baseKey}#${suffix}`;
      suffix += 1;
    }
    usedKeys.add(key);
    candidates.push({
      ...candidate,
      key,
      label: trimmed,
      normalizedLabel: normalizeLabel(trimmed),
    });
  };

  for (const row of calc.lineItemBreakdowns) {
    if (percentageLineIds.has(row.id)) continue;
    addCandidate(`line:${row.id}`, {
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
    addCandidate(`fee:${fee.id}`, {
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
    addCandidate(`addon:${addOn.id}`, {
      label: addOn.label,
      amount: impact?.pricePreTax ?? addOn.pricePreTax,
      kind: 'addon',
      statusNote: 'Selected add-on',
    });
  }

  return candidates;
}

export function getPercentageTargetSelectionState(
  targetLabels: string[] | undefined,
  candidates: PercentageTargetCandidate[],
): PercentageTargetSelectionState {
  const rawTargets = (targetLabels ?? []).map((label) => label.trim()).filter(Boolean);
  const selectedKeys = new Set<string>();
  const unconfirmedSelectedLabels: string[] = [];

  for (const candidate of candidates) {
    const matched = rawTargets.some((target) =>
      candidate.normalizedLabel.includes(target.toLowerCase()),
    );
    if (!matched) continue;
    selectedKeys.add(candidate.key);
    if (candidate.amount === null) {
      unconfirmedSelectedLabels.push(candidate.label);
    }
  }

  const unmatchedTargets = rawTargets.filter((target) => {
    const norm = target.toLowerCase();
    return !candidates.some((candidate) => candidate.normalizedLabel.includes(norm));
  });

  return { selectedKeys, unmatchedTargets, unconfirmedSelectedLabels };
}

/**
 * Evaluates an explicit checkbox toggle against the existing calculator's substring matching.
 * Returns `safe: false` and leaves the charge unresolved (`nextTargetLabels: undefined`)
 * whenever storing the intended labels would silently match additional unselected rows
 * (such as overlapping labels like "Flowers" vs "Flowers delivery" or duplicate labels).
 */
export function togglePercentageTarget(
  currentTargetLabels: string[] | undefined,
  candidate: PercentageTargetCandidate,
  candidates: PercentageTargetCandidate[],
): PercentageTargetToggleResult {
  const { selectedKeys } = getPercentageTargetSelectionState(currentTargetLabels, candidates);
  const intendedKeys = new Set(selectedKeys);
  if (intendedKeys.has(candidate.key)) {
    intendedKeys.delete(candidate.key);
  } else {
    intendedKeys.add(candidate.key);
  }

  if (intendedKeys.size === 0) {
    return {
      safe: true,
      nextTargetLabels: undefined,
      extraMatchedLabels: [],
    };
  }

  const intendedCandidates = candidates.filter((entry) => intendedKeys.has(entry.key));
  const intendedLabels = Array.from(new Set(intendedCandidates.map((entry) => entry.label)));
  const normalizedTargets = intendedLabels.map(normalizeLabel).filter(Boolean);

  const extraMatched = candidates.filter(
    (entry) =>
      !intendedKeys.has(entry.key) &&
      normalizedTargets.some((target) => entry.normalizedLabel.includes(target)),
  );

  if (extraMatched.length > 0) {
    const extraMatchedLabels = Array.from(new Set(extraMatched.map((entry) => entry.label)));
    const intendedDesc = intendedLabels.map((label) => `"${label}"`).join(', ');
    const extraDesc = extraMatchedLabels.map((label) => `"${label}"`).join(', ');
    const isDuplicateLabel = extraMatchedLabels.every((label) =>
      intendedLabels.some((intended) => normalizeLabel(intended) === normalizeLabel(label)),
    );
    const conflictReason = isDuplicateLabel
      ? `Cannot select ${intendedDesc} alone because another item also uses the label ${extraDesc}. Rename an item to make it unique, or use Confirmed custom amount.`
      : `Cannot select ${intendedDesc} alone because its label also matches ${extraDesc}. Rename an item to make it unique, or use Confirmed custom amount.`;
    return {
      safe: false,
      nextTargetLabels: undefined,
      conflictReason,
      extraMatchedLabels,
    };
  }

  return {
    safe: true,
    nextTargetLabels: intendedLabels,
    extraMatchedLabels: [],
  };
}

export function clearUnmatchedPercentageTargets(
  currentTargetLabels: string[] | undefined,
  candidates: PercentageTargetCandidate[],
): string[] | undefined {
  const rawTargets = (currentTargetLabels ?? []).map((label) => label.trim()).filter(Boolean);
  const kept = rawTargets.filter((target) => {
    const norm = target.toLowerCase();
    return candidates.some((candidate) => candidate.normalizedLabel.includes(norm));
  });
  return kept.length > 0 ? kept : undefined;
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
