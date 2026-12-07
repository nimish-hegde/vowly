import { normalizeConflictingOptions, OVERTIME_PATTERN } from '../shared/finance/calculator.ts';
import type { LineItem } from './types.ts';

const staffRole = '(?:bartenders?|bar\\s*staff|servers?|waiters?|waitresses|waitstaff|photographers?|videographers?|guards?|coordinators?|officiants?|attendants?|technicians?|assistants?|staff(?: members?)?|crew(?: members?)?)';
const guestUnit = '(?:guests?|persons?|people|attendees?)';
const money = '\\$\\s*([\\d,]+(?:\\.\\d{1,2})?)(?!\\d|\\.\\d)';
const roles = new RegExp(`\\b${staffRole}\\b`, 'gi');
const countToken = '\\d+|one|two|three|four|five|six|seven|eight|nine|ten';
const count = `(?<![\\d.,-])(${countToken})`;
const staffModifier = '(?:optional|required|extra|additional|more|another|further|base|initial)';
const fixedCount = new RegExp(`(?:${count}|\\b(an)(?=\\s+(?:additional|extra)\\b))\\s+((?:${staffModifier}\\s+)*)${staffRole}\\b`, 'gi');
const guestBlock = new RegExp(`(?<![$\\d.])\\b(?:(\\d+|one)\\s+(?:${staffRole}\\s+)?(?:required\\s+)?)?(?:per|for every|/)\\s*([\\d,]+)\\s+${guestUnit}\\b`, 'gi');
const guestsPerStaff = new RegExp(`\\b([\\d,]+)\\s+${guestUnit}\\s+per\\s+${staffRole}\\b`, 'gi');
const staffRate = new RegExp(`(?:\\bper\\s+|/|\\beach\\s+)${staffRole}\\b`, 'i');
const hourlyRate = /(?:\/\s*|per\s+)(?:hours?|hrs?|hr)\b|\bhourly\b/i;
const standaloneEach = /\beach\b(?!\s+(?:event|hour|guest|person|day|shift|package)\b)/i;
const perGuestPrice = new RegExp(`${money}\\s*(?:(?:CAD|USD)\\s*)?(?:/\\s*|per\\s+)${guestUnit}\\b`, 'i');
const explicitTotalCue = /\b(?:total|altogether|combined|team(?:\s+rate)?|group(?:\s+rate)?|package(?:\s+(?:fee|rate|total|price))?)\b/i;
const flatTotalCue = /\bflat(?:\s+(?:fee|rate|price))?\b/i;
const currencyAmount = new RegExp(money, 'g');
const originalRate = new RegExp(
  `\\b(?:normally(?:\\s+charge)?|regularly|usual(?:ly)?|previously|originally|list\\s+price(?:\\s+(?:is|was|of))?|standard(?:\\s+rate)?(?:\\s+of)?|regular\\s+rate(?:\\s+of)?|retails?\\s+(?:at|for)|was)\\s*[:=]?\\s*${money}`,
  'gi',
);
const staffSubject = `(?:(?:${countToken})\\s+)?(?:licensed\\s+)?(${staffRole})\\b(?:\\s+service)?`;
const staffingValue = `(?:\\s+at\\s+${money}\\s*(?:each|per\\s+${staffRole}))?`;
const inclusionClause = new RegExp(`^${staffSubject}${staffingValue}[\\s,]+(?:(?:is|are)\\s+)?(?:(not|may be|might be|could be)\\s+)?(included|excluded)\\b`, 'i');
const activeInclusionClause = new RegExp(
  `^(?:(?:the|this|your)\\s+)?(?:base\\s+)?(?:package\\s+)?(does\\s+not\\s+include|doesn't\\s+include|excludes?|includes?)\\s+(?:up\\s+to\\s+)?(?:(?:${countToken})\\s+)?(?:licensed\\s+)?(${staffRole})\\b(?:\\s+service)?${staffingValue}(?:[\\s,]+(?:in\\s+(?:(?:the|this|your)\\s+)?(?:base\\s+)?package))?[.!]?$`,
  'i',
);
const inclusionTail = /^(?:\s+in\s+(?:(?:the|this|your)\s+)?(?:base\s+)?package)?[.!]?$/i;
const clauseJoinerLookahead = new RegExp(
  `(?:,\\s*(?=(?:(?:plus|and|with|\\+)\\s+)?(?:(?:an\\s+|(?:${countToken})\\s+)?(?:(?:${staffModifier})\\s+)*${staffRole}\\b|(?:the\\s+|this\\s+|your\\s+)?(?:base\\s+)?package\\s+includes?\\b))|\\s+(?=(?:plus|\\+|and|with)\\s+(?:an\\s+|(?:${countToken})\\s+)?(?:additional|extra|more|another|further)\\s+${staffRole}\\b))`,
  'i',
);
const unquantifiedStaffModifier = new RegExp(`\\b(?:additional|extra|more|another|optional)\\s+${staffRole}\\b`, 'gi');
const trailingPlusBareRole = new RegExp(`(?:\\+|\\bplus\\b|\\bin addition to\\b|\\bon top of\\b)\\s+${staffRole}\\b`, 'gi');
const ambiguousOrUncertainty = new RegExp(
  `${money}[^$;\\n]{0,24}\\bor\\b[^$;\\n]{0,24}${money}|` +
  `\\b(?:${countToken})\\s+(?:(?:${staffModifier}\\s+)*${staffRole}\\s+)?or\\s+(?:${countToken})\\s+(?:${staffModifier}\\s+)*${staffRole}\\b|` +
  `\\b\\d+(?:\\.\\d+)?\\s*(?:hours?|hrs?)\\s+or\\s+\\d+(?:\\.\\d+)?\\s*(?:hours?|hrs?)\\b|` +
  `\\b(?:each|per\\s+${staffRole})\\s+or\\s+(?:total|flat|team|per\\s+hour)\\b|` +
  `\\b(?:total|flat|team)\\s+or\\s+(?:each|per\\s+${staffRole})\\b`,
  'i',
);
const ambiguousCountRange = new RegExp(`(?<![\\d.:-])\\d+\\s*[-–]\\s*\\d+\\s+(?:(?:${staffModifier}\\s+)*${staffRole})\\b`, 'i');
const ambiguousPriceRange = /\$\s*[\d,]+(?:\.\d{1,2})?\s*[-–]\s*\$?\s*[\d,]+(?:\.\d{1,2})?/;
const ambiguousDurationRange = /(?<![\d.:-])\d+(?:\.\d+)?\s*[-–]\s*\d+(?:\.\d+)?\s*(?:hours?|hrs?)\b/i;
const uncertaintyKeywords = /\b(?:TBD|TBC|at least|quantity to be confirmed|approx(?:imately)?|about|around|roughly|estimated|if needed|as needed)\b/i;
const rangeWords = new RegExp(`\\b(?:${countToken})\\s+to\\s+(?:${countToken})\\b`, 'i');
const countWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const number = (text: string) => Number(text.replaceAll(',', ''));
const normalizeExcerptKey = (text: string | undefined) => (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const unpriced = (item: LineItem): LineItem => ({ ...item, pricingType: 'unknown', amount: null, quantity: undefined, ratioGuests: undefined });
const forceMandatoryUnpriced = (item: LineItem): LineItem => ({ ...unpriced(item), chargeType: 'mandatory', optionalAddon: false });

type ActiveBasis = 'fixed_total' | 'team_hourly' | 'individual_hourly' | 'guest_ratio' | 'per_staff' | 'ambiguous' | 'unspecified';

interface StaffMention {
  start: number;
  end: number;
  value: number;
  isAdditive: boolean;
  isOptional: boolean;
  isTotalSummary: boolean;
}

function hasPerStaffUnit(text: string, hasStaffRole: boolean, hasLabelRole: boolean): boolean {
  return (hasStaffRole && staffRate.test(text)) || ((hasStaffRole || hasLabelRole) && standaloneEach.test(text));
}

function classifyClauseBasis(text: string, hasStaffRole: boolean, hasLabelRole: boolean, hasRatioBlock = false): ActiveBasis {
  const hourly = hourlyRate.test(text);
  const explicitTeamTotal = explicitTotalCue.test(text);
  const flatTotal = flatTotalCue.test(text);
  const perStaff = hasPerStaffUnit(text, hasStaffRole, hasLabelRole);

  if (hourly) {
    if (perStaff && explicitTeamTotal) return 'ambiguous';
    if (perStaff) return 'individual_hourly';
    return explicitTeamTotal ? 'team_hourly' : 'unspecified';
  }
  if (perStaff && explicitTeamTotal) return 'ambiguous';
  if (explicitTeamTotal || (!perStaff && flatTotal)) return 'fixed_total';
  if (hasRatioBlock) return 'guest_ratio';
  return perStaff ? 'per_staff' : 'unspecified';
}

function resolveStaffInclusion(
  source: string,
  item: LineItem,
  siblingLines: readonly LineItem[],
  genericStaffLabel: boolean,
  labelRoles: string[],
  distinctRoles: Set<string>,
): { done: true; item: LineItem } | { done: false; billableSource: string } {
  const toIncluded = () => (item.pricingType === 'included' ? item
    : { ...item, pricingType: 'included' as const, amount: 0, quantity: undefined, ratioGuests: undefined });

  const inclusion = distinctRoles.size > 0 && (genericStaffLabel || labelRoles.some((r) => distinctRoles.has(r)))
    ? source.match(inclusionClause)
    : null;
  if (inclusion) {
    const [, subject, , qualifier, predicate] = inclusion;
    if ((genericStaffLabel || labelRoles.includes(subject!.toLowerCase().replace(/s$/, ''))) &&
        inclusionTail.test(source.slice(inclusion[0].length).trimEnd())) {
      return { done: true, item: distinctRoles.size === 1 && !qualifier && predicate?.toLowerCase() === 'included' ? toIncluded() : unpriced(item) };
    }
  }

  if (!/\b(?:included?|includes|excluded)\b/i.test(source)) {
    return inclusion ? { done: true, item: unpriced(item) } : { done: false, billableSource: source };
  }

  const segments: string[] = [];
  for (const major of source.split(/(?:\s*;\s*|\.(?!\d)\s+)/)) {
    for (const sub of major.split(clauseJoinerLookahead)) {
      const trimmed = sub.trim();
      if (trimmed) segments.push(trimmed);
    }
  }
  if (segments.length <= 1) {
    return inclusion ? { done: true, item: unpriced(item) } : { done: false, billableSource: source };
  }

  const classified = segments.map((seg) => {
    const cleaned = seg.replace(/^[\s,;+\-—–]+(?:(?:plus|and|with)\s+)?/i, '').trim();
    const passive = cleaned.match(inclusionClause);
    if (passive) {
      const [, subject, , qualifier, predicate] = passive;
      if (genericStaffLabel || labelRoles.includes(subject!.toLowerCase().replace(/s$/, '')) || labelRoles.length > 0) {
        return !qualifier && predicate?.toLowerCase() === 'included' && inclusionTail.test(cleaned.slice(passive[0].length).trimEnd())
          ? { seg, kind: 'included_staff' as const } : { seg, kind: 'ambiguous' as const };
      }
    }
    const active = cleaned.match(activeInclusionClause);
    if (active && (genericStaffLabel || labelRoles.includes(active[2]!.toLowerCase().replace(/s$/, '')))) {
      return { seg, kind: /^includes?$/i.test(active[1]!) ? 'included_staff' as const : 'ambiguous' as const };
    }
    return { seg, kind: 'other' as const };
  });

  if (classified.some((c) => c.kind === 'ambiguous')) return { done: true, item: unpriced(item) };
  const hasIncluded = classified.some((c) => c.kind === 'included_staff');
  const otherSegments = classified.filter((c) => c.kind === 'other').map((c) => c.seg);
  if (hasIncluded && otherSegments.length === 0) {
    return { done: true, item: distinctRoles.size === 1 ? toIncluded() : unpriced(item) };
  }
  if (hasIncluded && otherSegments.length > 0) {
    if (item.pricingType === 'included') {
      const siblingCoversPaid = siblingLines.some((sib) => {
        if (sib.pricingType === 'included' || sib.amount === null || sib.amount <= 0) return false;
        const sibExcerpt = normalizeExcerptKey(sib.sourceExcerpt);
        return sibExcerpt === normalizeExcerptKey(source) ||
          otherSegments.some((s) => sibExcerpt.includes(normalizeExcerptKey(s)) || normalizeExcerptKey(s).includes(sibExcerpt));
      });
      return { done: true, item: siblingCoversPaid ? item : unpriced(item) };
    }
    return { done: false, billableSource: otherSegments.join('; ') };
  }
  return { done: false, billableSource: source };
}

function splitHistoricalAndActive(billableSource: string): {
  activeText: string;
  histText?: string;
  originalAmount?: number;
  multipleHistorical: boolean;
} {
  const matches = [...billableSource.matchAll(originalRate)];
  if (matches.length === 0) return { activeText: billableSource, multipleHistorical: false };
  if (matches.length > 1) return { activeText: billableSource, multipleHistorical: true };

  const match = matches[0]!;
  const kwStart = match.index ?? 0;
  const afterKwEnd = kwStart + match[0].length;
  const beforeKw = billableSource.slice(0, kwStart);
  const openParen = beforeKw.match(/\(\s*$/);
  const tail = billableSource.slice(afterKwEnd);
  const stopPattern = openParen
    ? /\)|\$\s*[\d,]+/
    : /;|(?<!\d)\.\s+|,\s*(?=(?:now|but|however|discounted\b|reduced\b|special\b|for\s+your\b|\$\s*[\d,]|team\b|(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:bartenders?|servers?|photographers?|staff|crew)))|\b(?:but|however|now)\b(?=\s+(?:\$\s*[\d,]|I\b|we\b|you\b|for\b|your\b|rate\b|it\b|total\b|team\b))|\$\s*[\d,]+/i;
  const stopMatch = tail.match(stopPattern);
  const stopOffset = stopMatch && stopMatch.index !== undefined
    ? (stopMatch[0] === ')' ? stopMatch.index + 1 : stopMatch.index)
    : tail.length;
  const histEnd = afterKwEnd + stopOffset;
  const spanStart = openParen ? kwStart - openParen[0].length : kwStart - (beforeKw.match(/,\s*$/)?.[0].length ?? 0);

  return {
    activeText: (billableSource.slice(0, spanStart) + ' ' + billableSource.slice(histEnd)).replace(/\s+/g, ' ').replace(/^[\s,;]+|[\s,;]+$/g, '').trim(),
    histText: billableSource.slice(kwStart, histEnd).replace(/\)\s*$/, '').trim(),
    originalAmount: number(match[1]!),
    multipleHistorical: false,
  };
}

function parseTokenValue(token: string | undefined): number {
  if (!token) return 0;
  const lower = token.toLowerCase();
  return lower === 'an' ? 1 : /^\d/.test(lower) ? number(lower) : countWords.indexOf(lower);
}

function extractStaffMentions(text: string): StaffMention[] {
  const mentions: StaffMention[] = [];
  for (const match of text.matchAll(fixedCount)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = text.slice(Math.max(0, start - 20), start);
    const after = text.slice(end, Math.min(text.length, end + 28));
    mentions.push({
      start,
      end,
      value: parseTokenValue(match[1] ?? match[2]),
      isAdditive: /\b(?:additional|extra|more|another|added|further)\b/i.test(match[3] ?? ''),
      isOptional: /\boptional\b/i.test(match[3] ?? '') ||
        (/^\s*(?:\(\s*optional\s*\)|(?:,\s*)?(?:optional|if\s+desired|on\s+request)\b)/i.test(after) && !/^\s*,?\s*(?:all|both)\s+optional\b/i.test(after)),
      isTotalSummary: /^\s*total\b/i.test(after) || /\btotal(?:\s+of)?\s*[:(]?\s*$/i.test(before),
    });
  }
  for (const match of text.matchAll(new RegExp(`(?:${staffRate.source})[,;:]\\s*${count}\\s+required\\b`, 'gi'))) {
    const token = match[1]!;
    const matchStart = match.index ?? 0;
    const start = matchStart + Math.max(0, match[0].toLowerCase().lastIndexOf(token.toLowerCase()));
    const end = matchStart + match[0].length;
    if (mentions.some((m) => m.start < end && m.end > start)) continue;
    mentions.push({ start, end, value: parseTokenValue(token), isAdditive: false, isOptional: false, isTotalSummary: false });
  }
  return mentions.sort((a, b) => a.start - b.start);
}

function hasUnquantifiedStaff(text: string, mentions: StaffMention[]): boolean {
  for (const match of text.matchAll(unquantifiedStaffModifier)) {
    const pos = match.index ?? 0;
    if (!mentions.some((m) => m.start <= pos && pos < m.end)) return true;
  }
  for (const match of text.matchAll(trailingPlusBareRole)) {
    const rolePos = (match.index ?? 0) + (match[0].match(roles)?.index ?? -1);
    if (!mentions.some((m) => m.start <= rolePos && rolePos < m.end)) return true;
  }
  return false;
}

function reconcileStaffMentions(
  mentions: StaffMention[],
  text: string,
): { ok: true; count: number; hasMixedOptionality: false } | { ok: false; hasMixedOptionality: boolean } {
  if (mentions.length === 0) return { ok: false, hasMixedOptionality: false };
  const semiParts = text.split(';').filter((part) => extractStaffMentions(part).length > 0);
  const semiFlags = semiParts.map((part) => /\b(?:optional|if desired|on request)\b/i.test(part) && !/\bnot\s+optional\b/i.test(part));
  if ((mentions.some((m) => m.isOptional) && mentions.some((m) => !m.isOptional)) ||
      (semiFlags.length > 1 && semiFlags.some(Boolean) && semiFlags.some((f) => !f))) {
    return { ok: false, hasMixedOptionality: true };
  }
  if (!mentions[0]!.value) return { ok: false, hasMixedOptionality: false };

  let total = mentions[0]!.value;
  for (let i = 1; i < mentions.length; i += 1) {
    const curr = mentions[i]!;
    const between = text.slice(mentions[i - 1]!.end, curr.start);
    if (/\b(?:or|vs\.?|versus|instead of|rather than)\b|^\s*\/\s*$/i.test(between)) return { ok: false, hasMixedOptionality: false };
    const hasPlus = /(?:^|[\s,;()\-])\+(?:\s|$)|(?:^|[\s,;()\-])(?:plus|in addition to|on top of)(?:\s|$)/i.test(between);
    const hasAnd = /(?:^|[\s,;()])(?:and|with)(?:\s|$)/i.test(between);
    if (curr.isTotalSummary && !hasPlus && !curr.isAdditive) {
      if (curr.value !== total) return { ok: false, hasMixedOptionality: false };
    } else if (hasPlus || curr.isAdditive) {
      if (!curr.value) return { ok: false, hasMixedOptionality: false };
      total += curr.value;
    } else if (hasAnd || curr.value !== total) {
      return { ok: false, hasMixedOptionality: false };
    }
  }
  return { ok: true, count: total, hasMixedOptionality: false };
}

/** Normalize only pricing facts supported by the cited line. Leave unclear obligations for review. */
export function normalizeStaffingPricing(rawItem: LineItem, siblingLines: readonly LineItem[] = []): LineItem {
  if (typeof rawItem.sourceExcerpt !== 'string') return rawItem.pricingType === 'per_guest_ratio' ? unpriced(rawItem) : rawItem;
  const source = rawItem.sourceExcerpt.trim();
  if (rawItem.pricingType === 'per_hour' && rawItem.chargeType === 'conditional' &&
      (OVERTIME_PATTERN.test(source) || OVERTIME_PATTERN.test(rawItem.label))) {
    if (rawItem.hours === undefined && rawItem.quantity === undefined) return rawItem;
    // Only preserve units explicitly requested as overtime. A coverage duration is a baseline.
    const requests = [...source.matchAll(/(?:^|[,;.]\s*)(\d+(?:\.\d+)?)\s+(?:overtime|extra|additional)\s+(?:hours?|hrs?)\s+(?:requested|confirmed|booked)(?=\s*[,;.]|\s*$)/gi)];
    const requested = requests.length === 1 ? Number(requests[0]![1]) : undefined;
    const quantity = requested === (rawItem.quantity ?? rawItem.hours) ? requested : undefined;
    return { ...rawItem, hours: undefined, quantity };
  }
  const roleNames = (text: string) => [...text.matchAll(roles)].map(([role]) => role.toLowerCase().replace(/s$/, ''));
  const labelRoles = roleNames(rawItem.label);
  const distinctRoles = new Set(roleNames(source));
  const genericStaffLabel = /^(?:staff(?:ing)?|crew)(?:\s+(?:fee|charge))?$/i.test(rawItem.label.trim());
  const staff = labelRoles.some((role) => distinctRoles.has(role)) || (genericStaffLabel && distinctRoles.size === 1);

  const inclusionResult = staff
    ? resolveStaffInclusion(source, rawItem, siblingLines, genericStaffLabel, labelRoles, distinctRoles)
    : { done: false as const, billableSource: source };
  if (inclusionResult.done) return inclusionResult.item;

  let workingItem = rawItem;
  const resolvedConflicts = workingItem.conflictingOptions?.length ? normalizeConflictingOptions(workingItem) : [];
  if (workingItem.conflictingOptions?.length && resolvedConflicts.length < 2) {
    workingItem = { ...workingItem, conflictingOptions: undefined };
  }

  const billableSource = inclusionResult.billableSource;
  const allCurrencyMentions = [...billableSource.matchAll(currencyAmount)];
  const histSplit = allCurrencyMentions.length >= 2 && !workingItem.conflictingOptions?.length
    ? splitHistoricalAndActive(billableSource)
    : { activeText: billableSource, multipleHistorical: false };
  const activeText = histSplit.activeText;
  const activePerStaff = hasPerStaffUnit(activeText, staff, labelRoles.length > 0);

  if (workingItem.pricingType === 'included') return activePerStaff ? unpriced(workingItem) : workingItem;
  // Guest-block services already have a validated denominator and need no staffing numerator.
  if (!staff && !activePerStaff) {
    return workingItem.pricingType === 'flat' && workingItem.quantity !== undefined && (explicitTotalCue.test(source) || flatTotalCue.test(source))
      ? { ...workingItem, quantity: undefined } : workingItem;
  }
  if (perGuestPrice.test(activeText) && !activePerStaff && workingItem.pricingType !== 'per_guest_ratio') return workingItem;
  if (staff && [...billableSource.matchAll(fixedCount)].length > 0 && workingItem.amount !== null && allCurrencyMentions.length === 0) {
    return unpriced(workingItem);
  }

  const required = /\brequired\b/i.test(billableSource) && !/\bnot\s+required\b/i.test(billableSource);
  const optional = /\b(?:optional|if desired|on request)\b/i.test(billableSource) && !/\bnot\s+optional\b/i.test(billableSource);
  const normalized: LineItem = { ...workingItem, ratioGuests: undefined };
  if (required && !optional) {
    normalized.chargeType = 'mandatory';
    normalized.optionalAddon = false;
  } else if (optional && !required) {
    normalized.chargeType = 'optional';
    normalized.optionalAddon = true;
  }

  const hasNonPriceRangeOrUncertainty =
    uncertaintyKeywords.test(billableSource) ||
    ambiguousCountRange.test(billableSource) ||
    ambiguousPriceRange.test(billableSource) ||
    ambiguousDurationRange.test(billableSource) ||
    rangeWords.test(billableSource);

  if (resolvedConflicts.length >= 2) {
    const clearConflict = (target: LineItem) => forceMandatoryUnpriced({ ...target, conflictingOptions: undefined });
    const allPrices = new Set(allCurrencyMentions.map((m) => number(m[1]!)));
    const hasCountOrBasisConflict =
      new RegExp(`\\b(?:each|per\\s+${staffRole})\\s+or\\s+(?:total|flat|team|per\\s+hour)\\b|\\b(?:total|flat|team)\\s+or\\s+(?:each|per\\s+${staffRole})\\b`, 'i').test(billableSource) ||
      new RegExp(`\\b(?:${countToken})\\s+(?:(?:${staffModifier}\\s+)*${staffRole}\\s+)?or\\s+(?:${countToken})\\s+(?:${staffModifier}\\s+)*${staffRole}\\b`, 'i').test(billableSource) ||
      /\b\d+(?:\.\d+)?\s*(?:hours?|hrs?)\s+or\s+\d+(?:\.\d+)?\s*(?:hours?|hrs?)\b/i.test(billableSource);

    if ((optional && required) || distinctRoles.size > 1 || workingItem.optionalAddon === true ||
        workingItem.chargeType === 'optional' || normalized.chargeType === 'optional' ||
        workingItem.amount === null || workingItem.pricingType === 'unknown' ||
        !allPrices.has(workingItem.amount) || hasNonPriceRangeOrUncertainty || hasCountOrBasisConflict) {
      return clearConflict(normalized);
    }

    const expectedType = workingItem.pricingType;
    if (!resolvedConflicts.every((opt) => opt.pricingType === expectedType && Number.isFinite(opt.amount) && opt.amount >= 0)) {
      return clearConflict(normalized);
    }
    const concreteOptBases = resolvedConflicts
      .map((opt) => {
        const excerpt = opt.sourceExcerpt?.trim();
        if (!excerpt) return 'unspecified';
        const hasOptRatio = [...excerpt.matchAll(guestBlock)].length > 0 || [...excerpt.matchAll(guestsPerStaff)].length > 0;
        return classifyClauseBasis(excerpt, staff, labelRoles.length > 0, hasOptRatio);
      })
      .filter((b) => b !== 'unspecified');
    if (concreteOptBases.some((b) => b === 'ambiguous') || new Set(concreteOptBases).size > 1) {
      return clearConflict(normalized);
    }

    const conflictBlocks = [...billableSource.matchAll(guestBlock)];
    const conflictCapBlocks = [...billableSource.matchAll(guestsPerStaff)];
    const stripped = conflictBlocks.reduce((acc, m) => acc.replace(m[0], ''), billableSource);
    const cMentions = extractStaffMentions(stripped);
    const cReconciled = cMentions.length > 0 ? reconcileStaffMentions(cMentions, stripped) : null;
    if (hasUnquantifiedStaff(stripped, cMentions) || (cReconciled && !cReconciled.ok) ||
        (cMentions.length > 0 && /\b(?:up to|at most|minimum|maximum)\b/i.test(stripped))) {
      return clearConflict(normalized);
    }
    const cCount = cReconciled?.ok ? cReconciled.count : undefined;
    const isPkg = /\b(?:package|shoot|coverage|session|photography|videography|bundle)\b/i.test(workingItem.label) ||
      new RegExp(`\\b(?:with|includ(?:ing|es))\\s+(?:${countToken})\\s+(?:${staffModifier}\\s+)*${staffRole}\\b`, 'i').test(billableSource);
    const isPureRole = new RegExp(`^(?:(?:additional|extra|optional|included)\\s+)*(?:${staffRole}|staff(?:ing)?|crew)(?:\\s+(?:fee|charge|service))?$`, 'i').test(workingItem.label.trim());

    if (expectedType === 'flat') {
      if (hasPerStaffUnit(billableSource, staff, labelRoles.length > 0)) {
        if (!cCount || (workingItem.quantity !== undefined && workingItem.quantity !== cCount)) return clearConflict(normalized);
        return { ...normalized, quantity: cCount, ratioGuests: undefined };
      }
      if (explicitTotalCue.test(billableSource) || flatTotalCue.test(billableSource)) {
        if (workingItem.quantity !== undefined && workingItem.quantity !== 1 && (cCount === undefined || workingItem.quantity !== cCount)) {
          return clearConflict(normalized);
        }
        return { ...normalized, quantity: undefined, ratioGuests: undefined };
      }
      if (cCount && cCount > 1 && !(workingItem.quantity === undefined && isPkg && !isPureRole)) {
        return clearConflict(normalized);
      }
      if (cCount === 1) {
        if (workingItem.quantity !== undefined && workingItem.quantity !== 1) return clearConflict(normalized);
        return { ...normalized, quantity: 1, ratioGuests: undefined };
      }
      return { ...normalized, ratioGuests: undefined };
    }

    if (expectedType === 'per_hour') {
      const durations = new Set([...billableSource.matchAll(/(?<![\d.,-])(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/gi)].map((m) => Number(m[1])));
      const [hours] = durations;
      if (durations.size !== 1 || !hours) return clearConflict(normalized);
      if (explicitTotalCue.test(billableSource) && !hasPerStaffUnit(billableSource, staff, labelRoles.length > 0)) {
        return workingItem.quantity !== undefined && workingItem.quantity !== hours
          ? clearConflict(normalized)
          : { ...normalized, quantity: hours, ratioGuests: undefined };
      }
      if (!cCount || conflictBlocks.length > 0 || conflictCapBlocks.length > 0 ||
          (!hasPerStaffUnit(billableSource, staff, labelRoles.length > 0) && cCount > 1)) {
        return clearConflict(normalized);
      }
      const expectedStaffHours = cCount * hours;
      return workingItem.quantity !== undefined && workingItem.quantity !== expectedStaffHours
        ? clearConflict(normalized)
        : { ...normalized, quantity: expectedStaffHours, ratioGuests: undefined };
    }

    if (expectedType === 'per_guest_ratio') {
      if (typeof workingItem.ratioGuests !== 'number' || !Number.isFinite(workingItem.ratioGuests) || workingItem.ratioGuests <= 0) {
        return clearConflict(normalized);
      }
      return { ...normalized, ratioGuests: workingItem.ratioGuests };
    }

    return clearConflict(normalized);
  }

  const activePrices = new Set([...activeText.matchAll(currencyAmount)].map((m) => number(m[1]!)));
  const hasValidOriginal = !histSplit.multipleHistorical && histSplit.histText !== undefined &&
    histSplit.originalAmount !== undefined && activePrices.size === 1 && workingItem.amount !== null &&
    activePrices.has(workingItem.amount) && (workingItem.originalAmount === undefined || workingItem.originalAmount === histSplit.originalAmount);

  if ((optional && required) || distinctRoles.size > 1 || workingItem.amount === null ||
      histSplit.multipleHistorical || activePrices.size !== 1 || !activePrices.has(workingItem.amount) ||
      hasNonPriceRangeOrUncertainty || ambiguousOrUncertainty.test(billableSource)) {
    return optional && required ? forceMandatoryUnpriced(normalized) : unpriced(normalized);
  }
  if (workingItem.originalAmount !== undefined && !hasValidOriginal) return unpriced(normalized);
  const item = workingItem;

  const blocks = [...activeText.matchAll(guestBlock)];
  const capacityBlocks = [...activeText.matchAll(guestsPerStaff)];
  const activeBasis = classifyClauseBasis(activeText, staff, labelRoles.length > 0, blocks.length > 0 || capacityBlocks.length > 0);
  const histBasis = histSplit.histText ? classifyClauseBasis(histSplit.histText, staff, labelRoles.length > 0) : undefined;
  if (activeBasis === 'ambiguous') return unpriced(normalized);

  if (hasValidOriginal && histSplit.originalAmount !== undefined) {
    const isHourly = (b?: ActiveBasis) => b === 'team_hourly' || b === 'individual_hourly' || (b === 'unspecified' && hourlyRate.test(histSplit.histText ?? ''));
    if (histBasis && (activeBasis === 'team_hourly' || activeBasis === 'individual_hourly' || hourlyRate.test(activeText)) !== isHourly(histBasis)) {
      return unpriced(normalized);
    }
    if (histBasis && activeBasis === histBasis) {
      if (histSplit.originalAmount <= item.amount) {
        if (item.originalAmount !== undefined) return unpriced(normalized);
      } else {
        normalized.originalAmount = histSplit.originalAmount;
      }
    } else {
      normalized.originalAmount = undefined;
    }
  }

  const stripRatios = (text: string) => blocks.reduce((acc, m) => acc.replace(m[0], ''), text);
  const activeWithoutRatio = stripRatios(activeText);
  const activeMentions = extractStaffMentions(activeWithoutRatio);
  const useActiveScope = activeMentions.length > 0 || hasUnquantifiedStaff(activeWithoutRatio, activeMentions);
  const countScopeText = useActiveScope ? activeWithoutRatio : stripRatios(billableSource);
  const mentions = useActiveScope ? activeMentions : extractStaffMentions(countScopeText);
  const hasUnquantified = hasUnquantifiedStaff(countScopeText, mentions);
  const reconciled = mentions.length > 0 ? reconcileStaffMentions(mentions, countScopeText) : null;

  if (hasUnquantified || (reconciled && !reconciled.ok) || (mentions.length > 0 && /\b(?:up to|at most|minimum|maximum)\b/i.test(countScopeText))) {
    return reconciled && !reconciled.ok && reconciled.hasMixedOptionality ? forceMandatoryUnpriced(normalized) : unpriced(normalized);
  }
  const staffCount = reconciled?.ok ? reconciled.count : undefined;
  const isPackageContext = /\b(?:package|shoot|coverage|session|photography|videography|bundle)\b/i.test(item.label) ||
    new RegExp(`\\b(?:with|includ(?:ing|es))\\s+(?:${countToken})\\s+(?:${staffModifier}\\s+)*${staffRole}\\b`, 'i').test(activeText);
  const isPureStaffLabel = new RegExp(`^(?:(?:additional|extra|optional|included)\\s+)*(?:${staffRole}|staff(?:ing)?|crew)(?:\\s+(?:fee|charge|service))?$`, 'i').test(item.label.trim());

  // 1. Explicit fixed total or hourly team rate take precedence over descriptive staffing requirements.
  if (activeBasis === 'fixed_total') {
    if (item.quantity !== undefined && item.quantity !== 1 && (staffCount === undefined || item.quantity !== staffCount)) {
      return unpriced(normalized);
    }
    return { ...normalized, pricingType: 'flat', quantity: undefined };
  }

  if (activeBasis === 'team_hourly' || hourlyRate.test(activeText)) {
    const activeDurations = new Set([...activeText.matchAll(/(?<![\d.,-])(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/gi)].map((m) => Number(m[1])));
    const durations = activeDurations.size > 0
      ? activeDurations
      : new Set([...billableSource.matchAll(/(?<![\d.,-])(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/gi)].map((m) => Number(m[1])));
    const [hours] = durations;

    if (activeBasis === 'unspecified' && !activePerStaff && !histSplit.histText && item.pricingType === 'per_hour' && (!isPureStaffLabel || isPackageContext)) {
      return item;
    }
    if (durations.size !== 1 || !hours) return unpriced(normalized);
    if (activeBasis === 'team_hourly') {
      return item.quantity !== undefined && item.quantity !== hours ? unpriced(normalized) : { ...normalized, pricingType: 'per_hour', quantity: hours };
    }
    if (blocks.length > 0 || capacityBlocks.length > 0 || !staffCount || (activeBasis === 'unspecified' && staffCount > 1)) {
      return unpriced(normalized);
    }
    const expectedStaffHours = staffCount * hours;
    return item.quantity !== undefined && item.quantity !== expectedStaffHours ? unpriced(normalized) : { ...normalized, pricingType: 'per_hour', quantity: expectedStaffHours };
  }

  // 2. Guest-ratio pricing
  if (activeBasis === 'guest_ratio') {
    const denominators = new Set([...blocks.map((m) => number(m[2]!)), ...capacityBlocks.map((m) => number(m[1]!))]);
    const [ratioGuests] = denominators;
    if (mentions.length > 0 || denominators.size !== 1 || !ratioGuests || blocks.some((m) => !m[1] || !['1', 'one'].includes(m[1].toLowerCase()))) {
      return unpriced(normalized);
    }
    return { ...normalized, pricingType: 'per_guest_ratio', ratioGuests, quantity: undefined };
  }

  // 3. Per-staff unit pricing
  if (activeBasis === 'per_staff') {
    if (!staffCount || (item.quantity !== undefined && item.quantity !== staffCount)) return unpriced(normalized);
    return { ...normalized, pricingType: 'flat', quantity: staffCount };
  }

  // 4. Unspecified basis: preserve clear package accompaniments or single-staff flat items; block multi-staff ambiguity.

  if (staffCount && staffCount > 1) {
    if (item.pricingType === 'flat' && item.quantity === undefined && !histSplit.histText && isPackageContext && !isPureStaffLabel) {
      return { ...normalized, pricingType: 'flat', quantity: undefined };
    }
    return unpriced(normalized);
  }
  if (staffCount === 1) {
    return histSplit.histText || (item.quantity !== undefined && item.quantity !== 1) ? unpriced(normalized) : { ...normalized, pricingType: 'flat', quantity: 1 };
  }
  return histSplit.histText && histBasis ? unpriced(normalized) : item;
}
