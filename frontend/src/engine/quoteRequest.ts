import { uniqueQuoteEventId } from './financialCalculator.ts';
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

// Local Overview assistant matching routes saved drafts for explicit review without calling an LLM.
export function matchSavedDrafts(
  vendors: Pick<Vendor, 'id' | 'name' | 'category' | 'eventIds' | 'archived' | 'draftQuote' | 'draftVendorMetadata'>[],
  events: Pick<WeddingEvent, 'id' | 'name'>[],
  request: string,
): DraftMatchOutcome {
  const drafts = getResumableDrafts(vendors, events);
  const text = words(request);
  if (!text) return { kind: 'empty', drafts };
  if (drafts.length === 0) return { kind: 'none', drafts };
  if (/\b(not|except|exclude|instead|don't|don’t|without)\b/.test(text)) {
    return { kind: 'none', drafts };
  }
  if (
    /\b(compare|comparison|book|booking|pay|payment|payments|paid)\b/.test(text) &&
    !/\b(resume|finish|continue|reopen|resolve)\b/.test(text)
  ) {
    return { kind: 'none', drafts };
  }

  let remaining = ` ${text} `;
  let rawWithoutMatchedNames = request.toLowerCase();

  // 1. Exact normalized vendor name matches (longest first, stripped so vendor words don't trigger event hints).
  const matchedVendorIds = new Set<string>();
  let matchedFullVendorCount = 0;
  const draftsByVendorName = new Map<string, string[]>();
  const rawVendorNames = new Map<string, Set<string>>();
  for (const draft of drafts) {
    const normalized = words(draft.vendorName);
    if (normalized.length < 2 || REQUEST_FILLER_WORDS.has(normalized)) continue;
    const ids = draftsByVendorName.get(normalized) ?? [];
    ids.push(draft.vendorId);
    draftsByVendorName.set(normalized, ids);
    const rawSet = rawVendorNames.get(normalized) ?? new Set<string>();
    rawSet.add(draft.vendorName.toLowerCase().trim());
    rawVendorNames.set(normalized, rawSet);
  }
  for (const vName of [...draftsByVendorName.keys()].sort((a, b) => b.length - a.length)) {
    if (!remaining.includes(` ${vName} `)) continue;
    matchedFullVendorCount += 1;
    for (const id of draftsByVendorName.get(vName) ?? []) matchedVendorIds.add(id);
    for (const rawName of [...(rawVendorNames.get(vName) ?? [])].sort((a, b) => b.length - a.length)) {
      rawWithoutMatchedNames = rawWithoutMatchedNames.replaceAll(rawName, ' ');
    }
    remaining = remaining.replaceAll(` ${vName} `, ' | ');
  }

  // 2. Exact normalized full event names (longest first, stripped before category matching so "Rehearsal Dinner" doesn't trigger catering).
  const matchedEventIds = new Set<string>();
  const matchedEventWords = new Set<string>();
  const eventCandidates = events
    .map((event) => ({ id: event.id, name: words(event.name), raw: event.name.toLowerCase().trim() }))
    .filter((event) => event.name.length >= 2 && !REQUEST_FILLER_WORDS.has(event.name));
  const eventIdsByName = new Map<string, string[]>();
  const rawEventNames = new Map<string, Set<string>>();
  for (const event of eventCandidates) {
    const ids = eventIdsByName.get(event.name) ?? [];
    ids.push(event.id);
    eventIdsByName.set(event.name, ids);
    const rawSet = rawEventNames.get(event.name) ?? new Set<string>();
    rawSet.add(event.raw);
    rawEventNames.set(event.name, rawSet);
  }

  for (const eName of [...eventIdsByName.keys()].sort((a, b) => b.length - a.length)) {
    if (!remaining.includes(` ${eName} `)) continue;
    for (const id of eventIdsByName.get(eName) ?? []) matchedEventIds.add(id);
    for (const token of eName.split(' ')) matchedEventWords.add(token);
    for (const rawName of [...(rawEventNames.get(eName) ?? [])].sort((a, b) => b.length - a.length)) {
      rawWithoutMatchedNames = rawWithoutMatchedNames.replaceAll(rawName, ' ');
    }
    remaining = remaining.replaceAll(` ${eName} `, ' | ');
  }

  // 3. Category keyword matches on remaining text (longest phrases first and stripped so "live music" doesn't also match "music").
  const matchedCategories = new Set<VendorCategory>();
  const matchedCategoryWords = new Set<string>();
  const categoryPhrases = (Object.entries(CATEGORY_KEYWORDS) as [VendorCategory, string[]][])
    .flatMap(([category, phrases]) => phrases.map((phrase) => ({ category, phrase })))
    .sort((a, b) => b.phrase.length - a.phrase.length);
  let categoryRemaining = remaining;
  for (const { category, phrase } of categoryPhrases) {
    if (!categoryRemaining.includes(` ${phrase} `)) continue;
    matchedCategories.add(category);
    for (const token of phrase.split(' ')) matchedCategoryWords.add(token);
    categoryRemaining = categoryRemaining.replaceAll(` ${phrase} `, ' | ');
  }

  // 4. Distinctive partial event-word fallback on remaining text.
  const eventTokensRemaining = remaining
    .split(/[\s|]+/)
    .filter((token) => token.length >= 3 && !REQUEST_FILLER_WORDS.has(token) && !matchedCategoryWords.has(token));
  for (const token of eventTokensRemaining) {
    for (const event of eventCandidates) {
      if (event.name.split(' ').includes(token)) {
        matchedEventIds.add(event.id);
        matchedEventWords.add(token);
      }
    }
  }

  // 5. Distinctive vendor-name token fallback if no full vendor name matched.
  const matchedVendorTokens = new Set<string>();
  if (matchedVendorIds.size === 0) {
    const vendorTokens = remaining
      .split(/[\s|]+/)
      .filter(
        (token) =>
          token.length >= 3 &&
          !REQUEST_FILLER_WORDS.has(token) &&
          !matchedCategoryWords.has(token) &&
          !matchedEventWords.has(token),
      );
    for (const token of vendorTokens) {
      for (const draft of drafts) {
        const draftTokens = words(draft.vendorName).split(' ');
        if (draftTokens.includes(token)) {
          matchedVendorIds.add(draft.vendorId);
          matchedVendorTokens.add(token);
        }
      }
    }
  }

  // Reject unmatched explicit vendor/event qualifiers (e.g. "Rose" in "Resume Rose Catering" or "brunch" in "catering quote for brunch").
  const leftoverTokens = remaining
    .split(/[\s|]+/)
    .filter(
      (token) =>
        Boolean(token) &&
        !REQUEST_FILLER_WORDS.has(token) &&
        !matchedCategoryWords.has(token) &&
        !matchedEventWords.has(token) &&
        !matchedVendorTokens.has(token),
    );
  if (leftoverTokens.length > 0) {
    return { kind: 'none', drafts };
  }

  const hasSignal =
    matchedVendorIds.size > 0 || matchedCategories.size > 0 || matchedEventIds.size > 0;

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
    const hasAlternativeSeparator = /\bor\b/.test(text) || /[/|]/.test(rawWithoutMatchedNames);
    const singleMatchVendorTokens =
      matches.length === 1 ? new Set(words(matches[0].vendorName).split(' ')) : null;
    const hasAmbiguousSingleMatch =
      matches.length === 1 &&
      (matchedCategories.size > 1 ||
        (matchedEventIds.size > 1 &&
          (hasAlternativeSeparator ||
            ![...matchedEventIds].every((id) => matches[0].eventIds.includes(id)))) ||
        matchedFullVendorCount > 1 ||
        (matchedVendorIds.size > 1 &&
          (hasAlternativeSeparator ||
            /\band\b/.test(text) ||
            ![...matchedVendorTokens].every((token) => singleMatchVendorTokens?.has(token)))));
    if (hasAmbiguousSingleMatch) {
      return { kind: 'none', drafts };
    }
    return matches.length === 1
      ? { kind: 'single', draft: matches[0], drafts }
      : { kind: 'multiple', matches, drafts };
  }

  // Generic request without a specific entity (e.g. "Resume my quote") only succeeds when no unrecognized topic words remain.
  const hasResumeIntent = text.split(' ').some((token) => RESUME_INTENT_WORDS.has(token));
  if (hasResumeIntent) {
    return drafts.length === 1
      ? { kind: 'single', draft: drafts[0], drafts }
      : { kind: 'multiple', matches: drafts, drafts };
  }

  return { kind: 'none', drafts };
}
