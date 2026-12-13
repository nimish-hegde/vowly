import { uniqueQuoteEventId } from './financialCalculator.ts';
import { isVendorEligibleForComparison } from './vendorComparison.ts';
import type { Vendor, VendorCategory, WeddingEvent } from '../types/vowly.ts';

const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}'’-]+/gu, ' ').trim();

// Instructions can steer a draft to an existing event. They are never vendor facts.
export function requestedQuoteEvent(events: Pick<WeddingEvent, 'id' | 'name'>[], request: string) {
  const text = words(request);
  if (!text || /\b(not|except|exclude|instead|don't|don’t|without)\b/.test(text)) return;
  const candidates = events.map(({ id, name }) => ({ id, name: words(name) })).filter(event => event.name);

  // Prefer "Grand Reception" over a nested "Reception", but keep separate mentions.
  const names = candidates.map(event => event.name).sort((a, b) => b.length - a.length);
  const hints: string[] = [];
  let remaining = ` ${text} `;
  for (const name of names) {
    if (!remaining.includes(` ${name} `)) continue;
    hints.push(name);
    remaining = remaining.replaceAll(` ${name} `, ' | ');
  }
  // Also consider short names in "for our reception and ceremony". Skip instructions
  // like "and show me what is missing" that aren't part of any event name.
  for (const part of remaining.split(/\b(?:for|and|or)\b/).slice(1)) {
    const hint = part.trim().replace(/^(?:our|the|my) /, '');
    if (!hint) continue;
    if (names.some(name => ` ${name} `.includes(` ${hint} `))) hints.push(hint);
    // A partial alternative like "ceremony please" must not silently lose to "reception".
    else if (names.some(name => name.split(' ').includes(hint.split(' ')[0]))) return;
  }
  return uniqueQuoteEventId(candidates, hints);
}

export interface MatchedDraft {
  vendorId: string;
  vendorName: string;
  category: VendorCategory;
  eventIds: string[];
  eventNames: string[];
  manualEntry: boolean;
  receivedDate: string;
}

export type DraftMatchOutcome =
  | { kind: 'empty'; drafts: MatchedDraft[] }
  | { kind: 'single'; draft: MatchedDraft; drafts: MatchedDraft[] }
  | { kind: 'multiple'; matches: MatchedDraft[]; drafts: MatchedDraft[] }
  | { kind: 'none'; drafts: MatchedDraft[] };

const CATEGORY_KEYWORDS: Record<VendorCategory, string[]> = {
  venue: ['venue', 'venues', 'hall', 'banquet', 'space', 'reception hall'],
  catering: ['catering', 'caterer', 'caterers', 'food', 'dinner', 'buffet', 'menu'],
  photography: ['photography', 'photographer', 'photographers', 'photo', 'photos'],
  videography: ['videography', 'videographer', 'videographers', 'video', 'film'],
  decor: ['decor', 'floral', 'florals', 'florist', 'florists', 'flowers'],
  dj: ['dj', 'sound', 'audio', 'music'],
  entertainment: ['entertainment', 'band', 'live music', 'performer', 'performers'],
  beauty: ['beauty', 'hair', 'makeup'],
  transportation: ['transportation', 'transport', 'limo', 'shuttle', 'bus'],
  other: ['officiant'],
};

const RESUME_INTENT_WORDS = new Set([
  'resume',
  'finish',
  'continue',
  'reopen',
  'resolve',
  'open',
  'check',
  'review',
  'edit',
  'draft',
  'drafts',
  'quote',
  'quotes',
  'vendor',
  'vendors',
]);

const REQUEST_FILLER_WORDS = new Set([
  ...RESUME_INTENT_WORDS,
  'a',
  'an',
  'the',
  'my',
  'our',
  'their',
  'this',
  'that',
  'for',
  'of',
  'on',
  'to',
  'in',
  'with',
  'and',
  'or',
  'please',
  'help',
  'me',
  'us',
  'need',
  'want',
  'work',
  'saved',
  'pending',
  'incomplete',
  'unresolved',
  'fee',
  'fees',
  'missing',
  'up',
  'back',
  'existing',
  'i',
  'can',
  'you',
  'could',
  'would',
  'from',
  'at',
  'about',
]);

export function getResumableDrafts(
  vendors: Pick<Vendor, 'id' | 'name' | 'category' | 'eventIds' | 'archived' | 'draftQuote' | 'draftVendorMetadata'>[],
  events: Pick<WeddingEvent, 'id' | 'name'>[],
): MatchedDraft[] {
  const eventNameById = new Map(events.map((event) => [event.id, event.name]));
  return vendors
    .filter((vendor) => !vendor.archived && Boolean(vendor.draftQuote))
    .map((vendor) => {
      const staged = vendor.draftVendorMetadata;
      const vendorName = staged?.name?.trim() || vendor.name;
      const category = staged?.category ?? vendor.category;
      const eventIds = staged?.eventIds ?? vendor.eventIds;
      const eventNames = eventIds
        .map((id) => eventNameById.get(id))
        .filter((name): name is string => Boolean(name));
      return {
        vendorId: vendor.id,
        vendorName,
        category,
        eventIds,
        eventNames,
        manualEntry: Boolean(vendor.draftQuote?.manualEntry),
        receivedDate: vendor.draftQuote?.receivedDate ?? '',
      };
    });
}

// Local Overview assistant matching routes saved drafts using only unambiguous exact names, categories, or generic resume intent.
export function matchSavedDrafts(
  vendors: Pick<Vendor, 'id' | 'name' | 'category' | 'eventIds' | 'archived' | 'draftQuote' | 'draftVendorMetadata'>[],
  events: Pick<WeddingEvent, 'id' | 'name'>[],
  request: string,
): DraftMatchOutcome {
  const drafts = getResumableDrafts(vendors, events);
  const text = words(request);
  if (!text) return { kind: 'empty', drafts };
  if (drafts.length === 0) return { kind: 'none', drafts };

  const vendorIdsByName = new Map<string, string[]>();
  for (const draft of drafts) {
    const normalized = words(draft.vendorName);
    if (normalized.length < 2 || REQUEST_FILLER_WORDS.has(normalized)) continue;
    const ids = vendorIdsByName.get(normalized) ?? [];
    ids.push(draft.vendorId);
    vendorIdsByName.set(normalized, ids);
  }

  const eventIdsByName = new Map<string, string[]>();
  for (const event of events) {
    const normalized = words(event.name);
    if (normalized.length < 2 || REQUEST_FILLER_WORDS.has(normalized)) continue;
    const ids = eventIdsByName.get(normalized) ?? [];
    ids.push(event.id);
    eventIdsByName.set(normalized, ids);
  }

  let remaining = ` ${text} `;

  // 1. Exact full vendor and event names (longest first; strip so embedded words like "Dinner" or "Grand" do not trigger categories/events).
  const matchedVendorIds = new Set<string>();
  const matchedEventIds = new Set<string>();
  const fullNames = [...new Set([...vendorIdsByName.keys(), ...eventIdsByName.keys()])].sort(
    (a, b) => b.length - a.length,
  );
  for (const name of fullNames) {
    if (!remaining.includes(` ${name} `)) continue;
    const vIds = vendorIdsByName.get(name);
    const eIds = eventIdsByName.get(name);
    if (vIds && eIds) return { kind: 'none', drafts };
    if (vIds) for (const id of vIds) matchedVendorIds.add(id);
    if (eIds) for (const id of eIds) matchedEventIds.add(id);
    remaining = remaining.replaceAll(` ${name} `, ' | ');
  }

  if (/\b(not|except|exclude|instead|don't|don’t|without)\b/.test(remaining)) {
    return { kind: 'none', drafts };
  }
  if (
    /\b(compare|comparison|book|booking|pay|payment|payments|paid)\b/.test(remaining) &&
    !/\b(resume|finish|continue|reopen|resolve)\b/.test(remaining)
  ) {
    return { kind: 'none', drafts };
  }

  // 2. Exact category keywords (longest phrase first; strip so "live music" does not also trigger "music").
  const matchedCategories = new Set<VendorCategory>();
  const categoryPhrases = (Object.entries(CATEGORY_KEYWORDS) as [VendorCategory, string[]][])
    .flatMap(([category, phrases]) => phrases.map((phrase) => ({ category, phrase })))
    .sort((a, b) => b.phrase.length - a.phrase.length);
  for (const { category, phrase } of categoryPhrases) {
    if (!remaining.includes(` ${phrase} `)) continue;
    matchedCategories.add(category);
    remaining = remaining.replaceAll(` ${phrase} `, ' | ');
  }

  // 3. Reject any partial, unrecognized, or out-of-scope words so manual choice stays in control.
  const leftoverTokens = remaining
    .split(/[\s|]+/)
    .filter((token) => Boolean(token) && !REQUEST_FILLER_WORDS.has(token));
  if (leftoverTokens.length > 0) {
    return { kind: 'none', drafts };
  }

  const hasSignal =
    matchedVendorIds.size > 0 || matchedCategories.size > 0 || matchedEventIds.size > 0;
  const hasOrAlternative = /\bor\b/.test(remaining);

  if (hasSignal) {
    let matches = drafts;
    if (matchedVendorIds.size > 0) {
      matches = matches.filter((draft) => matchedVendorIds.has(draft.vendorId));
    }
    if (matchedCategories.size > 0) {
      matches = matches.filter((draft) => matchedCategories.has(draft.category));
    }
    if (matchedEventIds.size > 0) {
      matches = matches.filter((draft) => draft.eventIds.some((id) => matchedEventIds.has(id)));
    }

    if (matches.length === 0) return { kind: 'none', drafts };
    if (matches.length > 1) return { kind: 'multiple', matches, drafts };

    // Never auto-open a single draft when multiple vendors, events, or categories or an "or" alternative were requested.
    if (
      matchedVendorIds.size > 1 ||
      matchedEventIds.size > 1 ||
      matchedCategories.size > 1 ||
      hasOrAlternative
    ) {
      return { kind: 'none', drafts };
    }
    return { kind: 'single', draft: matches[0], drafts };
  }

  const hasResumeIntent = remaining
    .split(/[\s|]+/)
    .some((token) => RESUME_INTENT_WORDS.has(token));
  if (hasResumeIntent && !hasOrAlternative) {
    return drafts.length === 1
      ? { kind: 'single', draft: drafts[0], drafts }
      : { kind: 'multiple', matches: drafts, drafts };
  }

  return { kind: 'none', drafts };
}

export interface ComparisonGroup {
  eventId: string;
  eventName: string;
  category: VendorCategory;
  eligibleCount: number;
  vendorNames: string[];
}

export type ComparisonMatchOutcome =
  | { kind: 'empty'; groups: ComparisonGroup[] }
  | { kind: 'single'; group: ComparisonGroup; groups: ComparisonGroup[] }
  | { kind: 'multiple'; matches: ComparisonGroup[]; groups: ComparisonGroup[] }
  | {
      kind: 'insufficient';
      eligibleCount: number;
      eventId?: string;
      eventName?: string;
      category?: VendorCategory;
      relevantDrafts: MatchedDraft[];
      groups: ComparisonGroup[];
    }
  | { kind: 'none'; groups: ComparisonGroup[] };

export type OverviewAssistantOutcome =
  | { mode: 'draft'; outcome: DraftMatchOutcome }
  | { mode: 'compare'; outcome: ComparisonMatchOutcome };

const COMPARE_FILLER_WORDS = new Set([
  ...[...REQUEST_FILLER_WORDS].filter((word) => word !== 'draft' && word !== 'drafts' && word !== 'edit'),
  'compare',
  'comparison',
  'option',
  'options',
  'alternative',
  'alternatives',
  'side',
  'by',
  'between',
  'all',
]);

type ComparableVendorInput = Pick<
  Vendor,
  'id' | 'name' | 'category' | 'eventIds' | 'archived' | 'status' | 'quotes' | 'activeQuoteId' | 'bookedContractTotal' | 'draftQuote' | 'draftVendorMetadata'
>;

export function getComparisonGroups(
  vendors: ComparableVendorInput[],
  events: Pick<WeddingEvent, 'id' | 'name'>[],
): ComparisonGroup[] {
  const categories = Object.keys(CATEGORY_KEYWORDS) as VendorCategory[];
  const groups: ComparisonGroup[] = [];
  for (const event of events) {
    for (const category of categories) {
      const eligible = vendors.filter(
        (vendor) =>
          vendor.category === category &&
          vendor.eventIds.includes(event.id) &&
          isVendorEligibleForComparison(vendor),
      );
      if (eligible.length >= 2) {
        groups.push({
          eventId: event.id,
          eventName: event.name,
          category,
          eligibleCount: eligible.length,
          vendorNames: eligible.map((vendor) => vendor.name),
        });
      }
    }
  }
  return groups;
}

// Local Overview assistant comparison matching uses exact event names and exact category keywords only.
export function matchComparisonRequest(
  vendors: ComparableVendorInput[],
  events: Pick<WeddingEvent, 'id' | 'name'>[],
  request: string,
): ComparisonMatchOutcome {
  const groups = getComparisonGroups(vendors, events);
  const text = words(request);
  if (!text) return { kind: 'empty', groups };
  if (!/\b(compare|comparison)\b/.test(text)) {
    return { kind: 'none', groups };
  }

  const eventIdsByName = new Map<string, string[]>();
  for (const event of events) {
    const normalized = words(event.name);
    if (normalized.length < 2 || COMPARE_FILLER_WORDS.has(normalized)) continue;
    const ids = eventIdsByName.get(normalized) ?? [];
    ids.push(event.id);
    eventIdsByName.set(normalized, ids);
  }

  let remaining = ` ${text} `;

  // 1. Exact full event names (longest first, stripped before category matching so "Rehearsal Dinner" doesn't trigger catering).
  const matchedEventIds = new Set<string>();
  for (const eName of [...eventIdsByName.keys()].sort((a, b) => b.length - a.length)) {
    if (!remaining.includes(` ${eName} `)) continue;
    for (const id of eventIdsByName.get(eName) ?? []) matchedEventIds.add(id);
    remaining = remaining.replaceAll(` ${eName} `, ' | ');
  }

  if (/\b(not|except|exclude|instead|don't|don’t|without)\b/.test(remaining)) {
    return { kind: 'none', groups };
  }
  if (/\b(resume|finish|continue|reopen|resolve|book|booking|pay|payment|payments|paid)\b/.test(remaining)) {
    return { kind: 'none', groups };
  }

  // 2. Exact category keywords (longest phrase first).
  const matchedCategories = new Set<VendorCategory>();
  const categoryPhrases = (Object.entries(CATEGORY_KEYWORDS) as [VendorCategory, string[]][])
    .flatMap(([category, phrases]) => phrases.map((phrase) => ({ category, phrase })))
    .sort((a, b) => b.phrase.length - a.phrase.length);
  for (const { category, phrase } of categoryPhrases) {
    if (!remaining.includes(` ${phrase} `)) continue;
    matchedCategories.add(category);
    remaining = remaining.replaceAll(` ${phrase} `, ' | ');
  }

  // 3. Reject any partial, unknown, or unrecognized qualifiers.
  const leftoverTokens = remaining
    .split(/[\s|]+/)
    .filter((token) => Boolean(token) && !COMPARE_FILLER_WORDS.has(token));
  if (leftoverTokens.length > 0) {
    return { kind: 'none', groups };
  }

  const hasOrAlternative = /\bor\b/.test(remaining);
  let matches = groups;
  if (matchedEventIds.size > 0) {
    matches = matches.filter((group) => matchedEventIds.has(group.eventId));
  }
  if (matchedCategories.size > 0) {
    matches = matches.filter((group) => matchedCategories.has(group.category));
  }

  if (matches.length > 1) {
    return { kind: 'multiple', matches, groups };
  }

  if (matches.length === 1) {
    if (matchedEventIds.size > 1 || matchedCategories.size > 1 || hasOrAlternative) {
      return { kind: 'none', groups };
    }
    return { kind: 'single', group: matches[0], groups };
  }

  // Fewer than 2 eligible reviewed quotes for the requested scope.
  if (matchedEventIds.size > 1 || matchedCategories.size > 1 || hasOrAlternative) {
    return { kind: 'none', groups };
  }

  const targetEventId = matchedEventIds.size === 1 ? [...matchedEventIds][0] : undefined;
  const targetEvent = targetEventId ? events.find((event) => event.id === targetEventId) : undefined;
  const targetCategory = matchedCategories.size === 1 ? [...matchedCategories][0] : undefined;

  const resumableDrafts = getResumableDrafts(vendors, events);
  const relevantDrafts = resumableDrafts.filter((draft) => {
    if (targetCategory && draft.category !== targetCategory) return false;
    if (targetEventId && !draft.eventIds.includes(targetEventId)) return false;
    return true;
  });

  let eligibleCount = 0;
  if (targetEventId && targetCategory) {
    eligibleCount = vendors.filter(
      (vendor) =>
        vendor.category === targetCategory &&
        vendor.eventIds.includes(targetEventId) &&
        isVendorEligibleForComparison(vendor),
    ).length;
  } else if (targetEventId) {
    const categories = Object.keys(CATEGORY_KEYWORDS) as VendorCategory[];
    eligibleCount = categories.reduce((max, cat) => {
      const count = vendors.filter(
        (vendor) =>
          vendor.category === cat &&
          vendor.eventIds.includes(targetEventId) &&
          isVendorEligibleForComparison(vendor),
      ).length;
      return Math.max(max, count);
    }, 0);
  } else if (targetCategory) {
    eligibleCount = events.reduce((max, event) => {
      const count = vendors.filter(
        (vendor) =>
          vendor.category === targetCategory &&
          vendor.eventIds.includes(event.id) &&
          isVendorEligibleForComparison(vendor),
      ).length;
      return Math.max(max, count);
    }, 0);
  } else {
    eligibleCount = events.reduce((max, event) => {
      const categories = Object.keys(CATEGORY_KEYWORDS) as VendorCategory[];
      return Math.max(
        max,
        ...categories.map(
          (cat) =>
            vendors.filter(
              (vendor) =>
                vendor.category === cat &&
                vendor.eventIds.includes(event.id) &&
                isVendorEligibleForComparison(vendor),
            ).length,
        ),
      );
    }, 0);
  }

  return {
    kind: 'insufficient',
    eligibleCount,
    eventId: targetEvent?.id,
    eventName: targetEvent?.name,
    category: targetCategory,
    relevantDrafts,
    groups,
  };
}

export function matchOverviewRequest(
  vendors: ComparableVendorInput[],
  events: Pick<WeddingEvent, 'id' | 'name'>[],
  request: string,
): OverviewAssistantOutcome {
  const text = words(request);
  if (/\b(compare|comparison)\b/.test(text)) {
    return { mode: 'compare', outcome: matchComparisonRequest(vendors, events, request) };
  }
  return { mode: 'draft', outcome: matchSavedDrafts(vendors, events, request) };
}
