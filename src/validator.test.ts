import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeLineItemLabel, validateExtractedQuote } from './validator.ts';

const sampleMessage =
  'Maple Event Space (CAD): Deluxe is $60/person. Bartenders are $495 each (up to 150 guests per bartender). Security fee is TBD.';

const validPayload = {
  vendorName: 'Maple Event Space',
  category: 'venue',
  events: ['Reception'],
  quoteKind: 'initial',
  currency: 'CAD',
  taxStatus: 'unknown',
  gratuityStatus: 'unknown',
  lineItems: [
    {
      label: 'Deluxe menu',
      pricingType: 'per_person',
      amount: 60,
      sourceExcerpt: 'Deluxe is $60/person',
    },
    {
      label: 'Bartenders',
      pricingType: 'per_guest_ratio',
      amount: 495,
      ratioGuests: 150,
      sourceExcerpt: 'Bartenders are $495 each (up to 150 guests per bartender)',
    },
    {
      label: 'Security fee',
      pricingType: 'unknown',
      amount: null,
      sourceExcerpt: 'Security fee is TBD',
    },
  ],
  openQuestions: [
    {
      question: 'Confirm security fee',
      reason: 'missing_price',
      sourceExcerpt: 'Security fee is TBD',
    },
  ],
};

test('accepts a valid quote with verbatim source excerpts', () => {
  const res = validateExtractedQuote(validPayload, sampleMessage);
  assert.equal(res.valid, true);
  assert.equal(res.schemaErrors.length, 0);
  assert.equal(res.sourceErrors.length, 0);
});

test('new extraction leaves missing guest pricing intent unresolved without dropping the draft', () => {
  const source = 'Dinner $75 per guest, plus $10 for each guest above 120.';
  const payload = { ...validPayload, lineItems: [
    { label: 'Dinner', pricingType: 'per_person', amount: 75, guestPricingGroup: 'dinner', sourceExcerpt: source },
    { label: 'Extra guests', pricingType: 'per_extra_guest', amount: 10, guestPricingGroup: 'dinner',
      guestThreshold: 120, sourceExcerpt: source },
  ] };
  const incomplete = validateExtractedQuote(payload, source, { requireGuestPricing: true });
  assert.equal(incomplete.quote?.lineItems[1]?.extraGuestTreatment, 'unresolved');
  assert.equal(incomplete.quote?.lineItems[1]?.sourceExcerpt, source);
  const explicit = structuredClone(payload);
  Object.assign(explicit.lineItems[1]!, { extraGuestTreatment: 'additive' });
  const confirmed = validateExtractedQuote(explicit, source, { requireGuestPricing: true });
  assert.equal(confirmed.quote?.lineItems[1]?.extraGuestTreatment, 'additive');
});

test('flags missing required openQuestions array as a schema error', () => {
  const { openQuestions: _dropped, ...missingQuestions } = validPayload;
  const res = validateExtractedQuote(missingQuestions, sampleMessage);
  assert.equal(res.valid, false);
  assert.ok(res.schemaErrors.some((e) => e.includes('openQuestions')));
});

test('flags per_guest_ratio line item without ratioGuests', () => {
  const broken = structuredClone(validPayload);
  delete (broken.lineItems[1] as { ratioGuests?: number }).ratioGuests;
  const res = validateExtractedQuote(broken, sampleMessage);
  assert.equal(res.valid, false);
  assert.ok(res.schemaErrors.some((e) => e.includes('ratioGuests')));
});

test('flags fabricated sourceExcerpt on both lineItems and openQuestions', () => {
  const fabricated = structuredClone(validPayload);
  fabricated.lineItems[0]!.sourceExcerpt = 'Invented line not in email';
  fabricated.openQuestions[0]!.sourceExcerpt = 'Made up question source';
  const res = validateExtractedQuote(fabricated, sampleMessage);
  assert.equal(res.valid, false);
  assert.equal(res.sourceErrors.length, 2);
});

test('normalizes equivalent vendor terminology cleanly', () => {
  assert.equal(normalizeLineItemLabel('Audio-visual packages'), 'av packages');
  assert.equal(normalizeLineItemLabel('Audio visual fee'), 'av fee');
  assert.equal(normalizeLineItemLabel('Bartender staffing fee'), 'bartender fee');
  assert.equal(normalizeLineItemLabel('Bar staff'), 'bartender');
});

test('validates conflictingOptions verbatim excerpts, unknown category, and rejects optionalAddon on conditional charges', () => {
  const conflictMsg =
    'Northstar Studios (CAD): In Instagram DM you agreed to $3,200 flat, but the PDF contract says $3,600.';
  const validConflict = {
    vendorName: 'Northstar Studios',
    category: 'unknown',
    events: ['Wedding'],
    quoteKind: 'revision',
    currency: 'CAD',
    taxStatus: 'unknown',
    gratuityStatus: 'unknown',
    lineItems: [
      {
        label: 'Full-day coverage',
        pricingType: 'flat',
        amount: 3200,
        chargeType: 'mandatory',
        conflictingOptions: [
          {
            sourceLabel: 'Instagram DM',
            pricingType: 'flat',
            amount: 3200,
            sourceExcerpt: 'In Instagram DM you agreed to $3,200 flat',
          },
          {
            sourceLabel: 'PDF contract',
            pricingType: 'flat',
            amount: 3600,
            sourceExcerpt: 'the PDF contract says $3,600',
          },
        ],
        sourceExcerpt: 'In Instagram DM you agreed to $3,200 flat',
      },
    ],
    openQuestions: [],
  };

  const okRes = validateExtractedQuote(validConflict, conflictMsg);
  assert.equal(okRes.valid, true);

  const badExcerpt = structuredClone(validConflict);
  badExcerpt.lineItems[0]!.conflictingOptions[1]!.sourceExcerpt = 'Invented contract line $3,600';
  const badExcerptRes = validateExtractedQuote(badExcerpt, conflictMsg);
  assert.equal(badExcerptRes.valid, false);
  assert.equal(badExcerptRes.sourceErrors.length, 1);

  const badChargeType = structuredClone(validConflict);
  badChargeType.lineItems[0]!.chargeType = 'conditional';
  (badChargeType.lineItems[0] as Record<string, unknown>).optionalAddon = true;
  const badChargeRes = validateExtractedQuote(badChargeType, conflictMsg);
  assert.equal(badChargeRes.valid, false);
  assert.ok(badChargeRes.schemaErrors.some((e) => e.includes('optionalAddon cannot be true')));
});

test('F5: new extractions mark bartender and bar-staff charges unresolved for Quote Review while preserving other services', () => {
  const source =
    'Two bartenders required at CAD $250 each. Bar staff setup $200. Shuttle service: $200 per 50 guests.';
  const extracted = {
    vendorName: 'Synthetic Bar Co.',
    category: 'catering',
    events: ['Reception'],
    quoteKind: 'initial',
    currency: 'CAD',
    taxStatus: 'included',
    gratuityStatus: 'included',
    lineItems: [
      {
        label: 'Bartenders',
        pricingType: 'per_guest_ratio',
        amount: 250,
        ratioGuests: 1,
        unitLabel: 'bartender',
        sourceExcerpt: 'Two bartenders required at CAD $250 each',
      },
      {
        label: 'Bar staff setup',
        pricingType: 'flat',
        amount: 200,
        sourceExcerpt: 'Bar staff setup $200',
      },
      {
        label: 'Shuttle service',
        pricingType: 'per_guest_ratio',
        amount: 200,
        ratioGuests: 50,
        unitLabel: 'shuttle',
        sourceExcerpt: 'Shuttle service: $200 per 50 guests',
      },
    ],
    openQuestions: [],
  };

  const res = validateExtractedQuote(extracted, source, { requireGuestPricing: true });
  assert.equal(res.valid, true);
  assert.equal(res.quote?.lineItems[0]?.label, 'Bartenders');
  assert.equal(res.quote?.lineItems[0]?.sourceExcerpt, 'Two bartenders required at CAD $250 each');
  assert.equal(res.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(res.quote?.lineItems[0]?.amount, null);
  assert.equal(res.quote?.lineItems[0]?.ratioGuests, undefined);
  assert.equal(res.quote?.lineItems[0]?.chargeType, 'mandatory');
  assert.equal(res.quote?.lineItems[0]?.optionalAddon, false);

  assert.equal(res.quote?.lineItems[1]?.label, 'Bar staff setup');
  assert.equal(res.quote?.lineItems[1]?.sourceExcerpt, 'Bar staff setup $200');
  assert.equal(res.quote?.lineItems[1]?.pricingType, 'unknown');
  assert.equal(res.quote?.lineItems[1]?.amount, null);

  // Unrelated services stay untouched
  assert.deepEqual(res.quote?.lineItems[2], extracted.lineItems[2]);
});
