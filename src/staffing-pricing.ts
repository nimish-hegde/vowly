import type { LineItem } from './types.ts';

const staffRole = '(?:bartenders?|bar\\s*staff|servers?|waiters?|waitresses|waitstaff|photographers?|videographers?|guards?|coordinators?|officiants?|attendants?|technicians?|assistants?|staff(?: members?)?|crew(?: members?)?)';
const guestUnit = '(?:guests?|persons?|people|attendees?)';
const money = '\\$\\s*([\\d,]+(?:\\.\\d{1,2})?)(?!\\d|\\.\\d)';
const roles = new RegExp('\\b' + staffRole + '\\b', 'gi');
const countToken = '\\d+|one|two|three|four|five|six|seven|eight|nine|ten';
const count = '(?<![\\d.,-])(' + countToken + ')';
const fixedCount = new RegExp(count + '\\s+(?:(?:optional|extra|additional)\\s+)?' + staffRole + '\\b', 'gi');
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
const inclusionTail = /^(?:\s+in\s+(?:(?:the|this|your)\s+)?package)?[.!]?$/i;
const countWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const number = (text: string) => Number(text.replaceAll(',', ''));

function unpriced(item: LineItem): LineItem {
  return { ...item, pricingType: 'unknown', amount: null, quantity: undefined, ratioGuests: undefined };
}

/** Normalize only pricing facts supported by the cited line. Leave unclear obligations for review. */
export function normalizeStaffingPricing(item: LineItem): LineItem {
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
  const inclusion = staff ? source.match(inclusionClause) : null;
  if (inclusion) {
    const [, subject, , qualifier, predicate] = inclusion;
    const appliesToItem = genericStaffLabel || labelRoles.includes(subject!.toLowerCase().replace(/s$/, ''));
    if (appliesToItem) {
      if (distinctRoles.size !== 1 || qualifier || predicate?.toLowerCase() !== 'included' || !inclusionTail.test(source.slice(inclusion[0].length).trimEnd())) {
        return unpriced(item);
      }
      return item.pricingType === 'included' ? item
        : { ...item, pricingType: 'included', amount: 0, quantity: undefined, ratioGuests: undefined };
    }
  }
  if (item.pricingType === 'included') return unitRate ? unpriced(item) : item;
  // Incidental staffing in a dinner, photography package, or other priced item is not its billing basis.
  if (!staff && !unitRate && item.pricingType !== 'per_guest_ratio') {
    return item.pricingType === 'flat' && item.quantity !== undefined && explicitFlatTotal.test(source)
      ? { ...item, quantity: undefined } : item;
  }
  if (perGuestPrice.test(source) && !unitRate && item.pricingType !== 'per_guest_ratio') return item;
  const blocks = [...source.matchAll(guestBlock)];
  const capacityBlocks = [...source.matchAll(guestsPerStaff)];

  const hasStaffRatio = staff && (blocks.length > 0 || capacityBlocks.length > 0);
  if (!unitRate && item.pricingType !== 'per_guest_ratio' && !hasStaffRatio) {
    // A headcount alone does not support an extracted monetary charge.
    const hasStaffCount = staff && [...source.matchAll(fixedCount)].length > 0;
    if (hasStaffCount && item.amount !== null &&
        [...source.matchAll(currencyAmount)].length === 0) {
      return unpriced(item);
    }
    // An explicit single total has no billable multiplier.
    return item.quantity !== undefined && item.pricingType === 'flat' && explicitFlatTotal.test(source)
      ? { ...item, quantity: undefined } : item;
  }

  const required = /\brequired\b/i.test(source) && !/\bnot\s+required\b/i.test(source);
  const optional = /\b(?:optional|if desired|on request)\b/i.test(source) && !/\bnot\s+optional\b/i.test(source);
  const normalized: LineItem = { ...item, ratioGuests: undefined };
  if (required) {
    normalized.chargeType = 'mandatory';
    normalized.optionalAddon = false;
  } else if (optional) {
    normalized.chargeType = 'optional';
    normalized.optionalAddon = true;
  }
  const rateMentions = [...source.matchAll(currencyAmount)];
  const prices = new Set(rateMentions.map((match) => number(match[1]!)));
  const originalMatches = [...source.matchAll(originalRate)];
  const originalAmount = originalMatches.length === 1 ? number(originalMatches[0]![1]!) : undefined;
  const negotiated = prices.size === 2 && originalAmount !== undefined && prices.has(originalAmount) &&
    item.amount !== null && originalAmount > item.amount &&
    (item.originalAmount === undefined || item.originalAmount === originalAmount);
  if ((optional && required) || distinctRoles.size > 1 || item.amount === null ||
      (!negotiated && prices.size !== 1) || !prices.has(item.amount) || item.conflictingOptions?.length ||
      /\b(?:TBD|TBC|at least|or|quantity to be confirmed)\b/i.test(source) || /\d\s*[-–]\s*\d/.test(source)) {
    return unpriced(normalized);
  }
  if (item.originalAmount !== undefined && !negotiated) return unpriced(normalized);
  if (negotiated) {
    const rateBasis = (amount: number) => {
      const index = rateMentions.findIndex((match) => number(match[1]!) === amount);
      const rate = rateMentions[index]!;
      const description = source.slice(rate.index, rateMentions[index + 1]?.index);
      return hourlyRate.test(description) ? 'hourly' : eachRate.test(description) || staffRate.test(description) ? 'per_unit' : undefined;
    };
    const activeBasis = rateBasis(item.amount);
    const originalBasis = rateBasis(originalAmount);
    if (activeBasis && originalBasis && activeBasis !== originalBasis) return unpriced(normalized);
    normalized.originalAmount = originalAmount;
  }
  const withoutRatio = blocks.reduce((text, match) => text.replace(match[0], ''), source);
  const shortCount = withoutRatio.match(new RegExp(staffRate.source + '[,;:]\\s*' + count + '\\s+required\\b', 'i'));
  const quantities = new Set([...withoutRatio.matchAll(fixedCount), ...(shortCount ? [shortCount] : [])].map((match) => {
    const token = match[1]!.toLowerCase();
    return /^\d/.test(token) ? number(token) : countWords.indexOf(token);
  }));
  if (blocks.length > 0 || capacityBlocks.length > 0) {
    const denominators = new Set([...blocks.map((match) => number(match[2]!)),
      ...capacityBlocks.map((match) => number(match[1]!))]);
    const [ratioGuests] = denominators;
    if (hourly || quantities.size || denominators.size !== 1 || !ratioGuests ||
        blocks.some((match) => !match[1] || !['1', 'one'].includes(match[1].toLowerCase()))) return unpriced(normalized);
    return { ...normalized, pricingType: 'per_guest_ratio', ratioGuests, quantity: undefined };
  }
  const [staffCount] = quantities;
  if (!unitRate || quantities.size !== 1 || !staffCount || /\b(?:up to|at most|minimum|maximum)\b/i.test(withoutRatio)) return unpriced(normalized);
  if (!hourly) return { ...normalized, pricingType: 'flat', quantity: staffCount };

  const durations = new Set([...source.matchAll(/(?<![\d.,-])(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/gi)]
    .map((match) => Number(match[1])));
  const [hours] = durations;
  return durations.size === 1 && hours
    ? { ...normalized, pricingType: 'per_hour', quantity: staffCount * hours }
    : unpriced(normalized);
}
