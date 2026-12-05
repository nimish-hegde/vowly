import type { LineItem } from './types.ts';

const staffRole = '(?:bartenders?|bar\\s*staff|servers?|waiters?|waitresses|waitstaff|photographers?|videographers?|guards?|coordinators?|officiants?|attendants?|technicians?|assistants?|staff(?: members?)?|crew(?: members?)?)';
const guestUnit = '(?:guests?|persons?|people|attendees?)';
const money = '\\$\\s*([\\d,]+(?:\\.\\d{1,2})?)(?!\\d|\\.\\d)';
const roles = new RegExp('\\b' + staffRole + '\\b', 'gi');
const countToken = '\\d+|one|two|three|four|five|six|seven|eight|nine|ten';
const count = '(?<![\\d.,-])(' + countToken + ')';
const staffModifier = '(?:optional|required|extra|additional|more|another|further|base|initial)';
const fixedCount = new RegExp(
  `(?:${count}|\\b(an)(?=\\s+(?:additional|extra)\\b))\\s+((?:${staffModifier}\\s+)*)${staffRole}\\b`,
  'gi',
);
const guestBlock = new RegExp('(?<![$\\d.])\\b(?:(\\d+|one)\\s+(?:' + staffRole + '\\s+)?(?:required\\s+)?)?(?:per|for every|/)\\s*([\\d,]+)\\s+' + guestUnit + '\\b', 'gi');
const guestsPerStaff = new RegExp('\\b([\\d,]+)\\s+' + guestUnit + '\\s+per\\s+' + staffRole + '\\b', 'gi');
const staffRate = new RegExp('(?:\\bper\\s+|/)\\s*' + staffRole + '\\b', 'i');
const hourlyRate = /(?:\/\s*|per\s+)(?:hours?|hrs?|hr)\b|\bhourly\b/i;
const eachRate = new RegExp(money + '\\s*(?:(?:CAD|USD)\\s*)?(?:(?:/|per\\s+)\\s*(?:hours?|hrs?|hr)\\b\\s*)?each\\b(?!\\s+(?:event|hour|guest|person|day|shift|package)\\b)', 'i');
const perGuestPrice = new RegExp(money + '\\s*(?:(?:CAD|USD)\\s*)?(?:/\\s*|per\\s+)' + guestUnit + '\\b', 'i');
const explicitFlatTotal = new RegExp('^flat\\s+[^$.;!?\\n]*' + money + '[.!]?$|' + money + '\\s+total\\b', 'i');
const currencyAmount = new RegExp(money, 'g');
const originalRate = new RegExp('\\b(?:normally|regularly|usual(?:ly)?|standard rate(?: of)?)\\s*[:=]?\\s*' + money, 'gi');
// Only an inclusion predicate attached directly to the priced staff role can waive the charge.
const staffSubject = '(?:(?:' + countToken + ')\\s+)?(?:licensed\\s+)?(' + staffRole + ')\\b(?:\\s+service)?';
const staffingValue = '(?:\\s+at\\s+' + money + '\\s*(?:each|per\\s+' + staffRole + '))?';
const inclusionClause = new RegExp('^' + staffSubject + staffingValue +
  '[\\s,]+(?:(?:is|are)\\s+)?(?:(not|may be|might be|could be)\\s+)?(included|excluded)\\b', 'i');
const activeInclusionClause = new RegExp(
  '^(?:(?:the|this|your)\\s+)?(?:base\\s+)?(?:package\\s+)?(does\\s+not\\s+include|doesn\'t\\s+include|excludes?|includes?)\\s+(?:up\\s+to\\s+)?(?:(?:' +
  countToken + ')\\s+)?(?:licensed\\s+)?(' + staffRole + ')\\b(?:\\s+service)?' + staffingValue + '(?:[\\s,]+(?:in\\s+(?:(?:the|this|your)\\s+)?(?:base\\s+)?package))?[.!]?$',
  'i',
);
const inclusionTail = /^(?:\s+in\s+(?:(?:the|this|your)\s+)?(?:base\s+)?package)?[.!]?$/i;
const clauseJoinerLookahead = new RegExp(
  `(?:,\\s*(?=(?:(?:plus|and|with|\\+)\\s+)?(?:(?:an\\s+|(?:${countToken})\\s+)?(?:(?:${staffModifier})\\s+)*${staffRole}\\b|(?:the\\s+|this\\s+|your\\s+)?(?:base\\s+)?package\\s+includes?\\b))|\\s+(?=(?:plus|\\+|and|with)\\s+(?:an\\s+|(?:${countToken})\\s+)?(?:additional|extra|more|another|further)\\s+${staffRole}\\b))`,
  'i',
);
const unquantifiedStaffModifier = new RegExp(`\\b(?:additional|extra|more|another|optional)\\s+${staffRole}\\b`, 'gi');
const trailingPlusBareRole = new RegExp(`(?:\\+|\\bplus\\b|\\bin addition to\\b|\\bon top of\\b)\\s+${staffRole}\\b`, 'gi');
const rangeWords = new RegExp(`\\b(?:${countToken})\\s+to\\s+(?:${countToken})\\b`, 'i');
const countWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const number = (text: string) => Number(text.replaceAll(',', ''));
const normalizeExcerptKey = (text: string | undefined) => (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

function unpriced(item: LineItem): LineItem {
  return { ...item, pricingType: 'unknown', amount: null, quantity: undefined, ratioGuests: undefined };
}

function forceMandatoryUnpriced(item: LineItem): LineItem {
  return {
    ...unpriced(item),
    chargeType: 'mandatory',
    optionalAddon: false,
  };
}

interface StaffMention {
  start: number;
  end: number;
  value: number;
  isAdditive: boolean;
  isOptional: boolean;
  isRequired: boolean;
  isTotalSummary: boolean;
}

function splitInclusionClauses(source: string): string[] {
  const parts: string[] = [];
  for (const major of source.split(/(?:\s*;\s*|\.(?!\d)\s+)/)) {
    for (const sub of major.split(clauseJoinerLookahead)) {
      const trimmed = sub.trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  return parts;
}

function classifyInclusionClause(
  clause: string,
  genericStaffLabel: boolean,
  labelRoles: string[],
): 'included_staff' | 'ambiguous_inclusion' | 'other' {
  const cleaned = clause.replace(/^[\s,;+\-—–]+(?:(?:plus|and|with)\s+)?/i, '').trim();
  const passive = cleaned.match(inclusionClause);
  if (passive) {
    const [, subject, , qualifier, predicate] = passive;
    const subjectRole = subject!.toLowerCase().replace(/s$/, '');
    const appliesToItem = genericStaffLabel || labelRoles.includes(subjectRole) || labelRoles.length > 0;
    if (appliesToItem) {
      if (!qualifier && predicate?.toLowerCase() === 'included' && inclusionTail.test(cleaned.slice(passive[0].length).trimEnd())) {
        return 'included_staff';
      }
      return 'ambiguous_inclusion';
    }
  }
  const active = cleaned.match(activeInclusionClause);
  if (active) {
    const [, verb, subject] = active;
    const subjectRole = subject!.toLowerCase().replace(/s$/, '');
    if (genericStaffLabel || labelRoles.includes(subjectRole)) {
      return /^includes?$/i.test(verb!) ? 'included_staff' : 'ambiguous_inclusion';
    }
  }
  return 'other';
}

function parseTokenValue(token: string | undefined): number {
  if (!token) return 0;
  const lower = token.toLowerCase();
  if (lower === 'an') return 1;
  return /^\d/.test(lower) ? number(lower) : countWords.indexOf(lower);
}

function extractStaffMentions(text: string): StaffMention[] {
  const rawMentions: StaffMention[] = [];
  for (const match of text.matchAll(fixedCount)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const value = parseTokenValue(match[1] ?? match[2]);
    const modifiers = match[3] ?? '';
    const before = text.slice(Math.max(0, start - 20), start);
    const after = text.slice(end, Math.min(text.length, end + 28));
    const isAdditive = /\b(?:additional|extra|more|another|added|further)\b/i.test(modifiers);
    const isOptional = /\boptional\b/i.test(modifiers) ||
      (/^\s*(?:\(\s*optional\s*\)|(?:,\s*)?(?:optional|if\s+desired|on\s+request)\b)/i.test(after) &&
        !/^\s*,?\s*(?:all|both)\s+optional\b/i.test(after));
    const isRequired = /\brequired\b/i.test(modifiers) || /^\s*required\b/i.test(after);
    const isTotalSummary = /^\s*total\b/i.test(after) || /\btotal(?:\s+of)?\s*[:(]?\s*$/i.test(before);
    rawMentions.push({ start, end, value, isAdditive, isOptional, isRequired, isTotalSummary });
  }

  const shortCountPattern = new RegExp(`(?:${staffRate.source})[,;:]\\s*${count}\\s+required\\b`, 'gi');
  for (const match of text.matchAll(shortCountPattern)) {
    const token = match[1]!;
    const matchStart = match.index ?? 0;
    const tokenOffset = match[0].toLowerCase().lastIndexOf(token.toLowerCase());
    const start = matchStart + Math.max(0, tokenOffset);
    const end = matchStart + match[0].length;
    if (rawMentions.some((m) => m.start < end && m.end > start)) continue;
    rawMentions.push({
      start,
      end,
      value: parseTokenValue(token),
      isAdditive: false,
      isOptional: false,
      isRequired: true,
      isTotalSummary: false,
    });
  }

  return rawMentions.sort((a, b) => a.start - b.start);
}

function hasUnquantifiedAdditionalOrOptionalStaff(text: string, mentions: StaffMention[]): boolean {
  for (const match of text.matchAll(unquantifiedStaffModifier)) {
    const pos = match.index ?? 0;
    if (!mentions.some((m) => m.start <= pos && pos < m.end)) return true;
  }
  for (const match of text.matchAll(trailingPlusBareRole)) {
    const roleMatch = match[0].match(new RegExp(`${staffRole}\\b`, 'i'));
    if (!roleMatch || roleMatch.index === undefined) continue;
    const rolePos = (match.index ?? 0) + roleMatch.index;
    if (!mentions.some((m) => m.start <= rolePos && rolePos < m.end)) return true;
  }
  return false;
}

function reduceAdditiveMentions(
  seq: StaffMention[],
  text: string,
): { total: number; sawAdditive: boolean } | null {
  if (seq.length === 0 || !seq[0]!.value) return null;
  let total = seq[0]!.value;
  let sawAdditive = seq[0]!.isAdditive;

  for (let i = 1; i < seq.length; i += 1) {
    const prev = seq[i - 1]!;
    const curr = seq[i]!;
    const between = text.slice(prev.end, curr.start);
    if (/\b(?:or|vs\.?|versus|instead of|rather than)\b|^\s*\/\s*$/i.test(between)) {
      return null;
    }
    const hasPlusOp = /(?:^|[\s,;()\-])\+(?:\s|$)|(?:^|[\s,;()\-])(?:plus|in addition to|on top of)(?:\s|$)/i.test(between);
    const hasAndJoiner = /(?:^|[\s,;()])(?:and|with)(?:\s|$)/i.test(between);
    if (curr.isTotalSummary && !hasPlusOp && !curr.isAdditive) {
      if (curr.value !== total) return null;
      continue;
    }
    if (hasPlusOp || curr.isAdditive) {
      if (!curr.value) return null;
      total += curr.value;
      sawAdditive = true;
      continue;
    }
    if (hasAndJoiner) {
      return null;
    }
    if (curr.value !== total) {
      return null;
    }
  }
  return { total, sawAdditive };
}

function reconcileStaffMentions(
  mentions: StaffMention[],
  withoutRatio: string,
): { ok: true; count: number; groupValues: number[]; hasMixedOptionality: false }
  | { ok: false; hasMixedOptionality: boolean } {
  if (mentions.length === 0) return { ok: false, hasMixedOptionality: false };

  const someOptional = mentions.some((m) => m.isOptional);
  const someNonOptional = mentions.some((m) => !m.isOptional);
  if (someOptional && someNonOptional) {
    return { ok: false, hasMixedOptionality: true };
  }

  const semiParts = withoutRatio.split(';');
  if (semiParts.length > 1) {
    const partFlags = semiParts
      .filter((part) => extractStaffMentions(part).length > 0)
      .map((part) => /\b(?:optional|if desired|on request)\b/i.test(part) && !/\bnot\s+optional\b/i.test(part));
    if (partFlags.some(Boolean) && partFlags.some((flag) => !flag)) {
      return { ok: false, hasMixedOptionality: true };
    }
  }

  if (mentions.length === 1) {
    const single = mentions[0]!.value;
    return single > 0
      ? { ok: true, count: single, groupValues: [single], hasMixedOptionality: false }
      : { ok: false, hasMixedOptionality: false };
  }

  if (mentions[0]!.isTotalSummary && mentions.length >= 3) {
    const rest = reduceAdditiveMentions(mentions.slice(1), withoutRatio);
    if (rest && rest.sawAdditive && rest.total === mentions[0]!.value) {
      return {
        ok: true,
        count: rest.total,
        groupValues: mentions.slice(1).map((m) => m.value),
        hasMixedOptionality: false,
      };
    }
    return { ok: false, hasMixedOptionality: false };
  }

  const reduced = reduceAdditiveMentions(mentions, withoutRatio);
  if (!reduced || reduced.total <= 0) return { ok: false, hasMixedOptionality: false };
  const groupValues = mentions.filter((m) => !m.isTotalSummary).map((m) => m.value);
  return { ok: true, count: reduced.total, groupValues, hasMixedOptionality: false };
}

/** Normalize only pricing facts supported by the cited line. Leave unclear obligations for review. */
export function normalizeStaffingPricing(item: LineItem, siblingLines: readonly LineItem[] = []): LineItem {
  if (typeof item.sourceExcerpt !== 'string') return item.pricingType === 'per_guest_ratio' ? unpriced(item) : item;
  const source = item.sourceExcerpt.trim();
  const roleNames = (text: string) => [...text.matchAll(roles)].map(([role]) => role.toLowerCase().replace(/s$/, ''));
  const labelRoles = roleNames(item.label);
  const distinctRoles = new Set(roleNames(source));
  const genericStaffLabel = /^(?:staff(?:ing)?|crew)(?:\s+(?:fee|charge))?$/i.test(item.label.trim());
  const staff = labelRoles.some((role) => distinctRoles.has(role)) || (genericStaffLabel && distinctRoles.size === 1);
  const hourly = hourlyRate.test(source);
  const unitRate = (staff && staffRate.test(source)) ||
    ((staff || (distinctRoles.size === 0 && labelRoles.length > 0)) && eachRate.test(source));
  let billableSource = source;
  const inclusion = staff ? source.match(inclusionClause) : null;
  if (inclusion) {
    const [, subject, , qualifier, predicate] = inclusion;
    const appliesToItem = genericStaffLabel || labelRoles.includes(subject!.toLowerCase().replace(/s$/, ''));
    if (appliesToItem && inclusionTail.test(source.slice(inclusion[0].length).trimEnd())) {
      if (distinctRoles.size !== 1 || qualifier || predicate?.toLowerCase() !== 'included') {
        return unpriced(item);
      }
      return item.pricingType === 'included' ? item
        : { ...item, pricingType: 'included', amount: 0, quantity: undefined, ratioGuests: undefined };
    }
  }
  if (staff && /\b(?:included?|includes|excluded)\b/i.test(source)) {
    const segments = splitInclusionClauses(source);
    if (segments.length > 1) {
      const classified = segments.map((seg) => ({
        seg,
        kind: classifyInclusionClause(seg, genericStaffLabel, labelRoles),
      }));
      if (classified.some((c) => c.kind === 'ambiguous_inclusion')) {
        return unpriced(item);
      }
      const hasIncluded = classified.some((c) => c.kind === 'included_staff');
      const otherSegments = classified.filter((c) => c.kind === 'other').map((c) => c.seg);
      if (hasIncluded && otherSegments.length === 0) {
        if (distinctRoles.size !== 1) return unpriced(item);
        return item.pricingType === 'included' ? item
          : { ...item, pricingType: 'included', amount: 0, quantity: undefined, ratioGuests: undefined };
      }
      if (hasIncluded && otherSegments.length > 0) {
        if (item.pricingType === 'included') {
          const siblingCoversPaidPart = siblingLines.some((sib) => {
            if (sib.pricingType === 'included' || sib.amount === null || sib.amount <= 0) return false;
            const sibExcerpt = normalizeExcerptKey(sib.sourceExcerpt);
            return sibExcerpt === normalizeExcerptKey(source) ||
              otherSegments.some((seg) => sibExcerpt.includes(normalizeExcerptKey(seg)) || normalizeExcerptKey(seg).includes(sibExcerpt));
          });
          return siblingCoversPaidPart ? item : unpriced(item);
        }
        billableSource = otherSegments.join('; ');
      }
    } else if (inclusion) {
      const [, subject] = inclusion;
      const appliesToItem = genericStaffLabel || labelRoles.includes(subject!.toLowerCase().replace(/s$/, ''));
      if (appliesToItem) return unpriced(item);
    }
  } else if (inclusion) {
    const [, subject] = inclusion;
    const appliesToItem = genericStaffLabel || labelRoles.includes(subject!.toLowerCase().replace(/s$/, ''));
    if (appliesToItem) return unpriced(item);
  }
  if (item.pricingType === 'included') return unitRate ? unpriced(item) : item;
  // Incidental staffing in a dinner, photography package, or other priced item is not its billing basis.
  if (!staff && !unitRate && item.pricingType !== 'per_guest_ratio') {
    return item.pricingType === 'flat' && item.quantity !== undefined && explicitFlatTotal.test(source)
      ? { ...item, quantity: undefined } : item;
  }
  if (perGuestPrice.test(billableSource) && !unitRate && item.pricingType !== 'per_guest_ratio') return item;
  const blocks = [...billableSource.matchAll(guestBlock)];
  const capacityBlocks = [...billableSource.matchAll(guestsPerStaff)];

  const hasStaffRatio = staff && (blocks.length > 0 || capacityBlocks.length > 0);
  if (!unitRate && item.pricingType !== 'per_guest_ratio' && !hasStaffRatio) {
    // A headcount alone does not support an extracted monetary charge.
    const hasStaffCount = staff && [...billableSource.matchAll(fixedCount)].length > 0;
    if (hasStaffCount && item.amount !== null &&
        [...billableSource.matchAll(currencyAmount)].length === 0) {
      return unpriced(item);
    }
    // An explicit single total has no billable multiplier.
    return item.quantity !== undefined && item.pricingType === 'flat' && explicitFlatTotal.test(source)
      ? { ...item, quantity: undefined } : item;
  }

  const required = /\brequired\b/i.test(billableSource) && !/\bnot\s+required\b/i.test(billableSource);
  const optional = /\b(?:optional|if desired|on request)\b/i.test(billableSource) && !/\bnot\s+optional\b/i.test(billableSource);
  const normalized: LineItem = { ...item, ratioGuests: undefined };
  if (required && !optional) {
    normalized.chargeType = 'mandatory';
    normalized.optionalAddon = false;
  } else if (optional && !required) {
    normalized.chargeType = 'optional';
    normalized.optionalAddon = true;
  }
  const rateMentions = [...billableSource.matchAll(currencyAmount)];
  const prices = new Set(rateMentions.map((match) => number(match[1]!)));
  const originalMatches = [...billableSource.matchAll(originalRate)];
  const originalAmount = originalMatches.length === 1 ? number(originalMatches[0]![1]!) : undefined;
  const negotiated = prices.size === 2 && originalAmount !== undefined && prices.has(originalAmount) &&
    item.amount !== null && originalAmount > item.amount &&
    (item.originalAmount === undefined || item.originalAmount === originalAmount);
  if ((optional && required) || distinctRoles.size > 1 || item.amount === null ||
      (!negotiated && prices.size !== 1) || !prices.has(item.amount) || item.conflictingOptions?.length ||
      /\b(?:TBD|TBC|at least|or|quantity to be confirmed|approx(?:imately)?|about|around|roughly|estimated|if needed|as needed)\b/i.test(billableSource) ||
      /\d\s*[-–]\s*\d/.test(billableSource) || rangeWords.test(billableSource)) {
    return optional && required ? forceMandatoryUnpriced(normalized) : unpriced(normalized);
  }
  if (item.originalAmount !== undefined && !negotiated) return unpriced(normalized);
  if (negotiated) {
    const rateBasis = (amount: number) => {
      const index = rateMentions.findIndex((match) => number(match[1]!) === amount);
      const rate = rateMentions[index]!;
      const description = billableSource.slice(rate.index, rateMentions[index + 1]?.index);
      return hourlyRate.test(description) ? 'hourly' : eachRate.test(description) || staffRate.test(description) ? 'per_unit' : undefined;
    };
    const activeBasis = rateBasis(item.amount);
    const originalBasis = rateBasis(originalAmount);
    if (activeBasis && originalBasis && activeBasis !== originalBasis) return unpriced(normalized);
    normalized.originalAmount = originalAmount;
  }

  const withoutRatio = blocks.reduce((text, match) => text.replace(match[0], ''), billableSource);
  const mentions = extractStaffMentions(withoutRatio);
  const hasUnquantified = hasUnquantifiedAdditionalOrOptionalStaff(withoutRatio, mentions);

  if (blocks.length > 0 || capacityBlocks.length > 0) {
    const denominators = new Set([...blocks.map((match) => number(match[2]!)),
      ...capacityBlocks.map((match) => number(match[1]!))]);
    const [ratioGuests] = denominators;
    if (hourly || mentions.length > 0 || hasUnquantified || denominators.size !== 1 || !ratioGuests ||
        blocks.some((match) => !match[1] || !['1', 'one'].includes(match[1].toLowerCase()))) return unpriced(normalized);
    return { ...normalized, pricingType: 'per_guest_ratio', ratioGuests, quantity: undefined };
  }

  const reconciled = reconcileStaffMentions(mentions, withoutRatio);
  if (hasUnquantified || !reconciled.ok || /\b(?:up to|at most|minimum|maximum)\b/i.test(withoutRatio)) {
    return !reconciled.ok && reconciled.hasMixedOptionality
      ? forceMandatoryUnpriced(normalized)
      : unpriced(normalized);
  }
  const staffCount = reconciled.count;
  if (!unitRate || !staffCount) return unpriced(normalized);

  if (!hourly) {
    if (item.quantity === undefined || item.quantity === staffCount) {
      return { ...normalized, pricingType: 'flat', quantity: staffCount };
    }
    const matchingSiblings = siblingLines.filter((sib) =>
      sib.pricingType !== 'included' &&
      sib.amount === item.amount &&
      normalizeExcerptKey(sib.sourceExcerpt) === normalizeExcerptKey(item.sourceExcerpt),
    );
    if (matchingSiblings.length > 0) {
      const cohort = [item, ...matchingSiblings];
      const allQuantitiesPresent = cohort.every((l) => typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0);
      const cohortSum = cohort.reduce((sum, l) => sum + (l.quantity ?? 0), 0);
      if (allQuantitiesPresent && cohort.length === reconciled.groupValues.length && cohortSum === staffCount) {
        return { ...normalized, pricingType: 'flat', quantity: item.quantity };
      }
    }
    return unpriced(normalized);
  }

  const durations = new Set([...billableSource.matchAll(/(?<![\d.,-])(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/gi)]
    .map((match) => Number(match[1])));
  const [hours] = durations;
  if (durations.size !== 1 || !hours) return unpriced(normalized);
  const expectedStaffHours = staffCount * hours;
  if (item.quantity !== undefined && item.quantity !== expectedStaffHours) {
    return unpriced(normalized);
  }
  return { ...normalized, pricingType: 'per_hour', quantity: expectedStaffHours };
}
