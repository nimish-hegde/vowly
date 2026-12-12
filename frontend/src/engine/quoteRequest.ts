import { uniqueQuoteEventId } from './financialCalculator.ts';
import type { WeddingEvent } from '../types/vowly.ts';

// Instructions can steer a draft to an existing event. They are never vendor facts.
export function requestedQuoteEvent(events: Pick<WeddingEvent, 'id' | 'name'>[], request: string) {
  const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}'’-]+/gu, ' ').trim();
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
