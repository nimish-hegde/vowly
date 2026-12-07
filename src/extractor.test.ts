import { validateExtractedQuote } from './validator.ts';
import {
  buildGeminiGenerationConfig,
  buildPilotGeminiTextRequest,
  DEFAULT_GEMINI_MAX_OUTPUT_TOKENS,
} from './extractor.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateQuoteTotal } from './calculator.ts';
import {
  buildOllamaRequestBody,
  ExtractionError,
  extractQuote,
  normalizeProviderResponse,
  OLLAMA_RESPONSE_SCHEMA,
} from './extractor.ts';
import type { ExtractedQuote } from './types.ts';

test('buildOllamaRequestBody supplies complete output contract and JSON schema', () => {
  const body = buildOllamaRequestBody('qwen2.5:7b', 'Sample venue quote');

  assert.equal(body.model, 'qwen2.5:7b');
  assert.equal(body.stream, false);
  assert.deepEqual(body.format, OLLAMA_RESPONSE_SCHEMA);

  const required = body.format.required;
  for (const field of [
    'vendorName',
    'category',
    'events',
    'quoteKind',
    'currency',
    'taxStatus',
    'gratuityStatus',
    'lineItems',
    'openQuestions',
  ]) {
    assert.ok(required.includes(field as (typeof required)[number]), `missing required field ${field}`);
    assert.ok(body.system.includes(field), `system prompt missing ${field}`);
  }
});

test('extractQuote sends structured schema to Ollama and parses response', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;

  const sampleQuote = {
    vendorName: 'Juniper Hall',
    category: 'venue',
    events: ['Reception'],
    quoteKind: 'initial',
    currency: 'CAD',
    taxStatus: 'unknown',
    gratuityStatus: 'unknown',
    lineItems: [],
    openQuestions: [],
  };

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ response: JSON.stringify(sampleQuote) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const res = await extractQuote('Juniper Hall CAD quote', { provider: 'ollama' });
    assert.equal(res.provider, 'ollama');
    assert.deepEqual(res.rawResponse, sampleQuote);
    assert.deepEqual(capturedBody?.format, OLLAMA_RESPONSE_SCHEMA);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('extractQuote preserves Gemini responseSchema and throws parse_error on malformed HTTP 200 JSON', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  let capturedBody: Record<string, unknown> | undefined;

  process.env.GEMINI_API_KEY = 'test-key';
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{bad json' }] } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => extractQuote('Juniper Hall CAD quote', { provider: 'gemini' }),
      (err: unknown) => {
        assert.ok(err instanceof ExtractionError);
        assert.equal(err.kind, 'parse_error');
        return true;
      },
    );
    const genConfig = capturedBody?.generationConfig as Record<string, unknown> | undefined;
    assert.equal(genConfig?.responseMimeType, 'application/json');
    assert.ok(genConfig?.responseSchema);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});

test('Ollama and Gemini schemas include conflictingOptions, chargeType, and unknown category', () => {
  const categories = OLLAMA_RESPONSE_SCHEMA.properties.category.enum;
  assert.ok(categories.includes('unknown'));
  const lineProps = OLLAMA_RESPONSE_SCHEMA.properties.lineItems.items.properties;
  assert.ok('chargeType' in lineProps);
  assert.ok('conflictingOptions' in lineProps);
});

test('Gemini schema requires nullable taxPercent, gratuityPercent, and gratuityBasis without breaking normalization', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  let capturedSchema: { required?: string[]; properties?: Record<string, { nullable?: boolean }> } | undefined;

  process.env.GEMINI_API_KEY = 'test-key';
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      generationConfig?: { responseSchema?: typeof capturedSchema };
    };
    capturedSchema = body.generationConfig?.responseSchema;
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    vendorName: 'Test Photo',
                    category: 'photographer',
                    events: ['Wedding'],
                    quoteKind: 'initial',
                    currency: 'USD',
                    taxStatus: 'excluded',
                    taxPercent: null,
                    gratuityStatus: 'unknown',
                    gratuityPercent: null,
                    gratuityBasis: null,
                    packages: [],
                    lineItems: [],
                    paymentTerms: { methodRule: 'unknown' },
                    openQuestions: [],
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const res = await extractQuote('Test Photo $2,000 USD plus tax', { provider: 'gemini' });
    assert.ok(capturedSchema?.required?.includes('taxPercent'));
    assert.ok(capturedSchema?.required?.includes('gratuityPercent'));
    assert.ok(capturedSchema?.required?.includes('gratuityBasis'));
    assert.equal(capturedSchema?.properties?.taxPercent?.nullable, true);
    assert.equal(capturedSchema?.properties?.gratuityPercent?.nullable, true);
    assert.equal(capturedSchema?.properties?.gratuityBasis?.nullable, true);

    const parsed = res.rawResponse as Record<string, unknown>;
    assert.equal(parsed.taxPercent, null);
    assert.equal(parsed.gratuityPercent, null);
    assert.equal(parsed.gratuityBasis, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});

test('normalizeProviderResponse preserves multi-package explicit null overrides and folds single-package tax/gratuity safely', () => {
  const multiPkg = normalizeProviderResponse({
    taxStatus: 'excluded',
    taxPercent: 13,
    gratuityStatus: 'excluded',
    gratuityPercent: 15,
    gratuityBasis: 'entire_subtotal',
    packages: [
      {
        id: 'tier-a',
        name: 'Tier A',
        pricingType: 'flat',
        amount: 4000,
        taxStatus: 'included',
        taxPercent: null,
        gratuityStatus: 'excluded',
        gratuityPercent: null,
        gratuityBasis: null,
        sourceExcerpt: 'Tier A $4,000',
      },
      {
        id: 'tier-b',
        name: 'Tier B',
        pricingType: 'flat',
        amount: 5500,
        sourceExcerpt: 'Tier B $5,500',
      },
    ],
    lineItems: [],
  }) as { packages: Array<Record<string, unknown>> };

  // Multi-package explicit null overrides MUST remain untouched
  assert.equal(multiPkg.packages[0]?.taxStatus, 'included');
  assert.equal(multiPkg.packages[0]?.taxPercent, null);
  assert.equal(multiPkg.packages[0]?.gratuityPercent, null);
  assert.equal(multiPkg.packages[0]?.gratuityBasis, undefined);

  // Single-package folding propagates tax/gratuity only when top-level was unset/unknown
  const singlePkg = normalizeProviderResponse({
    taxStatus: 'unknown',
    taxPercent: null,
    gratuityStatus: 'unknown',
    gratuityPercent: null,
    gratuityBasis: null,
    packages: [
      {
        id: 'only-pkg',
        name: 'Solo Banquet',
        pricingType: 'per_person',
        amount: 80,
        taxStatus: 'excluded',
        taxPercent: 13,
        gratuityStatus: 'excluded',
        gratuityPercent: 16,
        gratuityBasis: 'food_subtotal',
        sourceExcerpt: 'Solo Banquet $80/pp',
      },
    ],
    lineItems: [],
  }) as Record<string, unknown>;

  assert.equal(singlePkg.taxStatus, 'excluded');
  assert.equal(singlePkg.taxPercent, 13);
  assert.equal(singlePkg.gratuityStatus, 'excluded');
  assert.equal(singlePkg.gratuityPercent, 16);
  assert.equal(singlePkg.gratuityBasis, 'food_subtotal');

  // Mismatched provisional pricingType on a cross-model price conflict aligns to its matching option
  const conflictFixed = normalizeProviderResponse({
    lineItems: [
      {
        label: 'Reception catering',
        pricingType: 'per_person',
        amount: 2400,
        conflictingOptions: [
          { sourceLabel: 'Text', pricingType: 'flat', amount: 2400, sourceExcerpt: '$2,400 flat' },
          { sourceLabel: 'Email', pricingType: 'per_person', amount: 42, sourceExcerpt: '$42 per person' },
        ],
        sourceExcerpt: '$2,400 flat',
      },
    ],
  }) as { lineItems: Array<Record<string, unknown>> };
  assert.equal(conflictFixed.lineItems[0]?.pricingType, 'flat');
});

test('Codex P1: folding a single package preserves explicit unknown gratuityBasis and blocks completion', () => {
  const folded = normalizeProviderResponse({
    vendorName: 'Solo Hall',
    category: 'venue',
    events: ['Reception'],
    quoteKind: 'initial',
    currency: 'CAD',
    taxStatus: 'unknown',
    taxPercent: null,
    gratuityStatus: 'unknown',
    gratuityPercent: null,
    gratuityBasis: null,
    packages: [
      {
        id: 'solo',
        name: 'Solo Package',
        pricingType: 'flat',
        amount: 1000,
        gratuityStatus: 'excluded',
        gratuityPercent: 15,
        gratuityBasis: 'unknown',
        inclusions: [],
        sourceExcerpt: 'Solo Package $1,000 plus 15% gratuity',
      },
    ],
    lineItems: [],
    paymentTerms: { methodRule: 'unknown' },
    openQuestions: [],
  }) as ExtractedQuote;

  assert.equal(folded.gratuityStatus, 'excluded');
  assert.equal(folded.gratuityPercent, 15);
  assert.equal(folded.gratuityBasis, 'unknown');

  const calc = calculateQuoteTotal(folded);
  assert.equal(calc.knownSubtotal, 1000);
  assert.equal(calc.gratuityAmount, null);
  assert.equal(calc.gratuityUnresolved, true);
  assert.equal(calc.isEstimateComplete, false);
});

test('F1: normalizeProviderResponse normalizes unambiguous milestone dates and preserves relative or ambiguous terms', () => {
  const normalized = normalizeProviderResponse({
    vendorName: 'Studio Lumen',
    category: 'photographer',
    events: ['Ceremony', 'Reception'],
    quoteKind: 'initial',
    currency: 'CAD',
    taxStatus: 'excluded',
    taxPercent: 13,
    gratuityStatus: 'unknown',
    gratuityPercent: null,
    packages: [
      {
        id: 'pkg-1',
        name: 'Tier 1',
        pricingType: 'flat',
        amount: 2100,
        inclusions: [],
        sourceExcerpt: 'Tier 1 CAD $2,100',
        paymentTerms: {
          methodRule: 'etransfer',
          milestones: [
            { label: 'Retainer', amount: 500, dueDate: 'January 15, 2027' },
            { label: 'Ambiguous', amount: 1600, dueDate: '03/04/2027' },
          ],
        },
      },
      {
        id: 'pkg-2',
        name: 'Tier 2',
        pricingType: 'flat',
        amount: 2800,
        inclusions: [],
        sourceExcerpt: 'Tier 2 CAD $2,800',
        paymentTerms: {
          methodRule: 'etransfer',
          milestones: [
            { label: 'Leap retainer', amount: 500, dueDate: 'February 29, 2028' },
            { label: 'Invalid non-leap', amount: 2300, dueDate: 'February 29, 2027' },
          ],
        },
      },
    ],
    lineItems: [],
    paymentTerms: {
      methodRule: 'etransfer',
      milestones: [
        { label: 'Retainer', amount: 500, dueDate: 'January 15, 2027', sourceExcerpt: 'Retainer $500 due January 15, 2027' },
        { label: 'Second payment', amount: 800, dueDate: 'March 15, 2027', sourceExcerpt: 'second payment $800 due March 15, 2027' },
        { label: 'Final payment', amount: 800, relativeDaysBeforeEvent: 30, relativeDeadlineText: '30 days before the wedding' },
      ],
    },
    openQuestions: [],
  }) as ExtractedQuote;

  assert.equal(normalized.paymentTerms?.milestones?.[0]?.dueDate, '2027-01-15');
  assert.equal(normalized.paymentTerms?.milestones?.[0]?.sourceExcerpt, 'Retainer $500 due January 15, 2027');
  assert.equal(normalized.paymentTerms?.milestones?.[1]?.dueDate, '2027-03-15');
  assert.equal(normalized.paymentTerms?.milestones?.[2]?.dueDate, undefined);
  assert.equal(normalized.paymentTerms?.milestones?.[2]?.relativeDaysBeforeEvent, 30);

  assert.equal(normalized.packages?.[0]?.paymentTerms?.milestones?.[0]?.dueDate, '2027-01-15');
  assert.equal(normalized.packages?.[0]?.paymentTerms?.milestones?.[1]?.dueDate, '03/04/2027');
  assert.equal(normalized.packages?.[1]?.paymentTerms?.milestones?.[0]?.dueDate, '2028-02-29');
  assert.equal(normalized.packages?.[1]?.paymentTerms?.milestones?.[1]?.dueDate, 'February 29, 2027');
});

test('F5 preserves and validates staffing quantities and document evidence in package fees', () => {
  assert.equal(buildPilotGeminiTextRequest('Synthetic', 512).generationConfig.responseSchema.properties.lineItems.items.properties.quantity.type, 'NUMBER');
  const sourceExcerpt = '$50/hour per bartender, 2 bartenders, 5 hours';
  const line = { label: 'Bartender', pricingType: 'per_guest_ratio', ratioGuests: 1, amount: 50, sourceExcerpt, pageReference: 'Page 2' };
  const raw = { vendorName: 'Synthetic Staffing', category: 'catering', events: [], quoteKind: 'initial',
    currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', lineItems: [], openQuestions: [],
    packages: [{ id: 'pkg', name: 'Reception', pricingType: 'flat', amount: 1000, sourceExcerpt: 'Reception package', fees: [line] }] };
  const output = validateExtractedQuote(normalizeProviderResponse(raw), '', { hasAttachments: true });
  assert.equal(output.valid, true, JSON.stringify(output));
  assert.deepEqual(output.quote?.packages?.[0]?.fees?.[0], {
    ...line, pricingType: 'per_hour', ratioGuests: undefined, quantity: 10,
  });
});

test('F5 keeps a grounded hourly quote when the original rate is stated first', () => {
  const sourceExcerpt = 'Normally $60/hour each, now $50/hour each for 2 bartenders for 5 hours';
  const line = { label: 'Bartenders', pricingType: 'per_hour', amount: 50, originalAmount: 60,
    quantity: 10, hours: 5, sourceExcerpt, chargeType: 'mandatory', isThirdParty: true };
  const raw = { vendorName: 'Synthetic Staffing', category: 'catering', events: [], quoteKind: 'initial',
    currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', lineItems: [line], openQuestions: [] };
  const validated = validateExtractedQuote(normalizeProviderResponse(raw), sourceExcerpt);
  assert.equal(validated.valid, true);
  assert.deepEqual(JSON.parse(JSON.stringify(validated.quote?.lineItems[0])), line);
  const result = calculateQuoteTotal(validated.quote!);
  assert.equal(result.knownSubtotal, 500);
  assert.equal(result.negotiatedSavings, 100);
});

test('F5 distinguishes additive staffing groups, repeated references, included base, mixed optionality, and conflicting counts', () => {
  const buildQuote = (lineItems: unknown[], rawMessage: string) => {
    const raw = {
      vendorName: 'Synthetic Staffing',
      category: 'catering',
      events: [],
      quoteKind: 'initial',
      currency: 'CAD',
      taxStatus: 'included',
      gratuityStatus: 'included',
      lineItems,
      openQuestions: [],
    };
    return validateExtractedQuote(normalizeProviderResponse(raw), rawMessage);
  };

  // 1. Equal additive counts: 2 + 2 = 4 (both preserved quantity=4 and omitted quantity)
  const equalText = '2 bartenders plus 2 additional bartenders at $250 each, all required';
  for (const qty of [4, undefined]) {
    const res = buildQuote([
      { label: 'Bartenders', pricingType: 'flat', amount: 250, ...(qty ? { quantity: qty } : {}), sourceExcerpt: equalText },
    ], equalText);
    assert.equal(res.valid, true);
    assert.equal(res.quote?.lineItems[0]?.pricingType, 'flat');
    assert.equal(res.quote?.lineItems[0]?.quantity, 4);
    assert.equal(calculateQuoteTotal(res.quote!).knownSubtotal, 1000);
  }
  const equalHourlyText = '2 bartenders plus 2 additional bartenders at $50/hour each for 5 hours, all required';
  const equalHourly = buildQuote([
    { label: 'Bartenders', pricingType: 'per_hour', amount: 50, hours: 5, quantity: 20, sourceExcerpt: equalHourlyText },
  ], equalHourlyText);
  assert.equal(equalHourly.valid, true);
  assert.equal(equalHourly.quote?.lineItems[0]?.quantity, 20);
  assert.equal(calculateQuoteTotal(equalHourly.quote!).knownSubtotal, 1000);

  // 2. Unequal additive counts: 2 + 3 = 5
  const unequalText = '2 bartenders plus 3 additional bartenders at $250 each, all required';
  for (const qty of [5, undefined]) {
    const res = buildQuote([
      { label: 'Bartenders', pricingType: 'flat', amount: 250, ...(qty ? { quantity: qty } : {}), sourceExcerpt: unequalText },
    ], unequalText);
    assert.equal(res.valid, true);
    assert.equal(res.quote?.lineItems[0]?.quantity, 5);
    assert.equal(calculateQuoteTotal(res.quote!).knownSubtotal, 1250);
  }

  // 3. Repeated references to the same staffing group (must stay 2, never 4; contradicting qty=4 blocked)
  const repeatText = '2 bartenders at $250 each (2 bartenders required)';
  for (const qty of [2, undefined]) {
    const res = buildQuote([
      { label: 'Bartenders', pricingType: 'flat', amount: 250, ...(qty ? { quantity: qty } : {}), sourceExcerpt: repeatText },
    ], repeatText);
    assert.equal(res.valid, true);
    assert.equal(res.quote?.lineItems[0]?.quantity, 2);
    assert.equal(calculateQuoteTotal(res.quote!).knownSubtotal, 500);
  }
  const wrongRepeat = buildQuote([
    { label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 4, sourceExcerpt: repeatText },
  ], repeatText);
  assert.equal(wrongRepeat.valid, true);
  assert.equal(wrongRepeat.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(wrongRepeat.quote?.lineItems[0]?.amount, null);

  // 4. Included base staffing with separately charged additional staff
  const includedPlusExtraText = '2 bartenders included in the package; 3 additional bartenders at $250 each';
  const combinedExcerptExtra = buildQuote([
    { label: 'Included bartenders', pricingType: 'included', amount: 0, sourceExcerpt: includedPlusExtraText },
    { label: 'Additional bartenders', pricingType: 'flat', amount: 250, quantity: 3, sourceExcerpt: includedPlusExtraText },
  ], includedPlusExtraText);
  assert.equal(combinedExcerptExtra.valid, true);
  assert.equal(combinedExcerptExtra.quote?.lineItems[0]?.pricingType, 'included');
  assert.equal(combinedExcerptExtra.quote?.lineItems[1]?.quantity, 3);
  assert.equal(calculateQuoteTotal(combinedExcerptExtra.quote!).knownSubtotal, 750);

  const activeIncludeExtraText = 'Package includes 2 bartenders plus 3 additional bartenders at $250 each';
  const activeIncludeExtra = buildQuote([
    { label: 'Additional bartenders', pricingType: 'flat', amount: 250, sourceExcerpt: activeIncludeExtraText },
  ], activeIncludeExtraText);
  assert.equal(activeIncludeExtra.valid, true);
  assert.equal(activeIncludeExtra.quote?.lineItems[0]?.quantity, 3);
  assert.equal(calculateQuoteTotal(activeIncludeExtra.quote!).knownSubtotal, 750);

  const wrongIncludedPlusExtra = buildQuote([
    { label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 5, sourceExcerpt: includedPlusExtraText },
  ], includedPlusExtraText);
  assert.equal(wrongIncludedPlusExtra.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(wrongIncludedPlusExtra.quote?.lineItems[0]?.amount, null);

  // 5. Optional versus required additional staffing
  const mixedOptionalText = '2 bartenders plus 2 optional additional bartenders at $250 each';
  const mixedOptional = buildQuote([
    { label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 4, chargeType: 'optional', optionalAddon: true, sourceExcerpt: mixedOptionalText },
  ], mixedOptionalText);
  assert.equal(mixedOptional.valid, true);
  assert.equal(mixedOptional.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(mixedOptional.quote?.lineItems[0]?.amount, null);
  assert.equal(mixedOptional.quote?.lineItems[0]?.chargeType, 'mandatory');
  assert.equal(mixedOptional.quote?.lineItems[0]?.optionalAddon, false);

  const allOptionalAdditiveText = '2 bartenders plus 2 additional bartenders at $250 each, all optional';
  const allOptionalAdditive = buildQuote([
    { label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 4, sourceExcerpt: allOptionalAdditiveText },
  ], allOptionalAdditiveText);
  assert.equal(allOptionalAdditive.quote?.lineItems[0]?.pricingType, 'flat');
  assert.equal(allOptionalAdditive.quote?.lineItems[0]?.quantity, 4);
  assert.equal(allOptionalAdditive.quote?.lineItems[0]?.optionalAddon, true);
  assert.equal(calculateQuoteTotal(allOptionalAdditive.quote!).knownSubtotal, 0);

  // 6. Conflicting or ambiguous headcounts (valid draft save, unpriced to block approval)
  for (const ambiguousText of [
    '2 bartenders at $250 each; 3 bartenders required',
    '2 bartenders or 3 bartenders at $250 each',
    '2-3 bartenders at $250 each',
    '2 bartenders plus additional bartenders at $250 each',
    '2 bartenders and 2 bartenders at $250 each',
    '2 bartenders plus 2 additional bartenders (3 bartenders total) at $250 each',
  ]) {
    const res = buildQuote([
      { label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 2, sourceExcerpt: ambiguousText },
    ], ambiguousText);
    assert.equal(res.valid, true, ambiguousText);
    assert.equal(res.quote?.lineItems[0]?.pricingType, 'unknown', ambiguousText);
    assert.equal(res.quote?.lineItems[0]?.amount, null, ambiguousText);
    assert.equal(res.quote?.lineItems[0]?.quantity, undefined, ambiguousText);
    assert.deepEqual(calculateQuoteTotal(res.quote!).unknownItems, ['Bartenders']);
    assert.equal(calculateQuoteTotal(res.quote!).isEstimateComplete, false);
  }
});

test('F5 independently classifies active and historical staffing pricing bases across team totals, per-unit, hourly, and ambiguous rates', () => {
  const buildQuote = (lineItems: unknown[], rawMessage: string) => {
    const raw = {
      vendorName: 'Synthetic Bar Co.',
      category: 'catering',
      events: [],
      quoteKind: 'initial',
      currency: 'CAD',
      taxStatus: 'included',
      gratuityStatus: 'included',
      lineItems,
      openQuestions: [],
    };
    return validateExtractedQuote(normalizeProviderResponse(raw), rawMessage);
  };

  // 1. Negotiated team total vs original per-person rate ($250 total, NOT $500)
  for (const text of [
    '$250 total for 2 bartenders, normally $300 each',
    'Normally $300 each, now $250 total for 2 bartenders',
  ]) {
    for (const orig of [undefined, 300]) {
      const res = buildQuote([
        { label: 'Bartenders', pricingType: 'flat', amount: 250, ...(orig ? { originalAmount: orig } : {}), sourceExcerpt: text },
      ], text);
      assert.equal(res.valid, true, text);
      assert.equal(res.quote?.lineItems[0]?.pricingType, 'flat', text);
      assert.equal(res.quote?.lineItems[0]?.quantity, undefined, text);
      assert.equal(res.quote?.lineItems[0]?.originalAmount, undefined, text);
      assert.equal(calculateQuoteTotal(res.quote!).knownSubtotal, 250, text);
    }
  }
  const discountedCrossText = '$350 total for 2 bartenders, normally $200 each';
  const discountedCross = buildQuote([
    { label: 'Bartenders', pricingType: 'flat', amount: 350, sourceExcerpt: discountedCrossText },
  ], discountedCrossText);
  assert.equal(calculateQuoteTotal(discountedCross.quote!).knownSubtotal, 350);

  // 2. Negotiated per-person rate vs original team total
  for (const text of [
    '2 bartenders at $250 each, normally $600 total',
    '2 bartenders at $250 each, normally $300 total',
    'Normally $600 total for 2 bartenders, now $250 each',
  ]) {
    const res = buildQuote([
      { label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 2, sourceExcerpt: text },
    ], text);
    assert.equal(res.valid, true, text);
    assert.equal(res.quote?.lineItems[0]?.quantity, 2, text);
    assert.equal(res.quote?.lineItems[0]?.originalAmount, undefined, text);
    assert.equal(calculateQuoteTotal(res.quote!).knownSubtotal, 500, text);
    assert.equal(calculateQuoteTotal(res.quote!).negotiatedSavings, 0, text);
  }

  // 3. Team totals with explicit staffing counts
  for (const text of [
    '$500 team rate for 2 bartenders',
    '$500 flat fee for 2 photographers',
    '$500 package price for 3 servers',
  ]) {
    const roleLabel = text.includes('photographer') ? 'Photographers' : text.includes('server') ? 'Servers' : 'Bartenders';
    const res = buildQuote([
      { label: roleLabel, pricingType: 'flat', amount: 500, sourceExcerpt: text },
    ], text);
    assert.equal(res.valid, true, text);
    assert.equal(res.quote?.lineItems[0]?.quantity, undefined, text);
    assert.equal(calculateQuoteTotal(res.quote!).knownSubtotal, 500, text);
  }

  // 4. Hourly team rates vs individual hourly rates (and historical before/after active)
  const teamHourlyCrossText = '2 photographers at $100/hour team rate for 5 hours, normally $80/hour each';
  const teamHourlyCross = buildQuote([
    { label: 'Photographers', pricingType: 'per_hour', amount: 100, hours: 5, quantity: 5, sourceExcerpt: teamHourlyCrossText },
  ], teamHourlyCrossText);
  assert.equal(teamHourlyCross.quote?.lineItems[0]?.quantity, 5);
  assert.equal(teamHourlyCross.quote?.lineItems[0]?.originalAmount, undefined);
  assert.equal(calculateQuoteTotal(teamHourlyCross.quote!).knownSubtotal, 500);

  const wrongTeamHourly = buildQuote([
    { label: 'Photographers', pricingType: 'per_hour', amount: 100, hours: 5, quantity: 10, sourceExcerpt: '2 photographers, team rate $100 per hour for 5 hours' },
  ], '2 photographers, team rate $100 per hour for 5 hours');
  assert.equal(wrongTeamHourly.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(wrongTeamHourly.quote?.lineItems[0]?.amount, null);

  const teamHourlyNegotiatedText = 'Normally $120/hour team rate, now $100/hour team rate for 2 photographers for 5 hours';
  const teamHourlyNegotiated = buildQuote([
    { label: 'Photographers', pricingType: 'per_hour', amount: 100, hours: 5, originalAmount: 120, sourceExcerpt: teamHourlyNegotiatedText },
  ], teamHourlyNegotiatedText);
  assert.equal(teamHourlyNegotiated.quote?.lineItems[0]?.quantity, 5);
  assert.equal(teamHourlyNegotiated.quote?.lineItems[0]?.originalAmount, 120);
  assert.equal(calculateQuoteTotal(teamHourlyNegotiated.quote!).knownSubtotal, 500);
  assert.equal(calculateQuoteTotal(teamHourlyNegotiated.quote!).negotiatedSavings, 100);

  const indivHourlyCrossText = 'Normally $100/hour team rate, now $45/hour each for 2 bartenders for 5 hours';
  const indivHourlyCross = buildQuote([
    { label: 'Bartenders', pricingType: 'per_hour', amount: 45, hours: 5, quantity: 10, sourceExcerpt: indivHourlyCrossText },
  ], indivHourlyCrossText);
  assert.equal(indivHourlyCross.quote?.lineItems[0]?.quantity, 10);
  assert.equal(indivHourlyCross.quote?.lineItems[0]?.originalAmount, undefined);
  assert.equal(calculateQuoteTotal(indivHourlyCross.quote!).knownSubtotal, 450);

  // 5. Ambiguous or conflicting pricing bases block approval cleanly
  for (const [text, pricingType, amount, extra] of [
    ['2 bartenders at $250 each, normally $300 per hour each', 'flat', 250, { quantity: 2, originalAmount: 300 }],
    ['2 bartenders at $250 total each', 'flat', 250, {}],
    ['2 bartenders at $100/hour for 5 hours', 'per_hour', 100, { hours: 5 }],
    ['2 bartenders: $250', 'flat', 250, {}],
    ['$250 for 2 bartenders, normally $300 each', 'flat', 250, {}],
  ] as const) {
    const res = buildQuote([
      { label: 'Bartenders', pricingType, amount, ...extra, sourceExcerpt: text },
    ], text);
    assert.equal(res.valid, true, text);
    assert.equal(res.quote?.lineItems[0]?.pricingType, 'unknown', text);
    assert.equal(res.quote?.lineItems[0]?.amount, null, text);
    assert.equal(res.quote?.lineItems[0]?.quantity, undefined, text);
    assert.equal(calculateQuoteTotal(res.quote!).isEstimateComplete, false, text);
  }
});

test('F5 parameterized pricing basis matrix: total/team precedence, guest ratios, historical isolation, and contradictions', () => {
  const buildAndCheck = (
    name: string,
    excerpt: string,
    inputLine: Record<string, unknown>,
    guestCounts: number[],
    expectedByGuest: number[],
    expectedValidType: string,
    expectedComplete: boolean,
  ) => {
    const raw = {
      vendorName: 'Synthetic Bar Co.',
      category: 'catering',
      events: [],
      quoteKind: 'initial',
      currency: 'CAD',
      taxStatus: 'included',
      gratuityStatus: 'included',
      lineItems: [{ label: 'Bartenders', ...inputLine, sourceExcerpt: excerpt }],
      openQuestions: [],
    };
    const validated = validateExtractedQuote(normalizeProviderResponse(raw), excerpt);
    assert.equal(validated.valid, true, name);
    assert.equal(validated.quote?.lineItems[0]?.pricingType, expectedValidType, name);
    guestCounts.forEach((guestCount, i) => {
      const calc = calculateQuoteTotal(validated.quote!, { guestCount });
      assert.equal(calc.knownSubtotal, expectedByGuest[i], `${name} @ ${guestCount} guests`);
      assert.equal(calc.isEstimateComplete, expectedComplete, `${name} completeness @ ${guestCount}`);
    });
  };

  const matrix: Array<{
    name: string;
    excerpt: string;
    line: Record<string, unknown>;
    guestCounts: number[];
    expected: number[];
    type: string;
    complete: boolean;
  }> = [
    {
      name: 'P1 event total with staffing ratio (extracted flat)',
      excerpt: 'Bartenders: $500 total for the event, 1 bartender required per 75 guests',
      line: { pricingType: 'flat', amount: 500 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      type: 'flat',
      complete: true,
    },
    {
      name: 'P1 event total with staffing ratio (extracted per_guest_ratio)',
      excerpt: '$500 total for the event, 1 bartender required per 75 guests',
      line: { pricingType: 'per_guest_ratio', amount: 500, ratioGuests: 75 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      type: 'flat',
      complete: true,
    },
    {
      name: 'fixed_total + guest ratio + historical per-staff rate',
      excerpt: '$500 total for the event, 1 bartender required per 75 guests, normally $250 per bartender',
      line: { pricingType: 'flat', amount: 500, originalAmount: 250 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      type: 'flat',
      complete: true,
    },
    {
      name: 'team_hourly + guest ratio requirement',
      excerpt: '$100/hour team rate for 5 hours, 1 bartender required per 75 guests',
      line: { pricingType: 'per_hour', amount: 100, hours: 5, quantity: 5 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      type: 'per_hour',
      complete: true,
    },
    {
      name: 'guest_ratio pricing scales ceil(guests / 75)',
      excerpt: '$250 per bartender, 1 bartender required per 75 guests',
      line: { pricingType: 'per_guest_ratio', amount: 250, ratioGuests: 75 },
      guestCounts: [50, 150, 200],
      expected: [250, 500, 750],
      type: 'per_guest_ratio',
      complete: true,
    },
    {
      name: 'contradictory fixed_total vs per_staff + ratio blocks approval',
      excerpt: '$500 total per bartender, 1 bartender required per 75 guests',
      line: { pricingType: 'per_guest_ratio', amount: 500, ratioGuests: 75 },
      guestCounts: [50, 150],
      expected: [0, 0],
      type: 'unknown',
      complete: false,
    },
    {
      name: 'individual_hourly + guest ratio blocks approval',
      excerpt: '$50/hour per bartender for 5 hours, 1 bartender required per 75 guests',
      line: { pricingType: 'per_hour', amount: 50, hours: 5 },
      guestCounts: [50, 150],
      expected: [0, 0],
      type: 'unknown',
      complete: false,
    },
  ];

  for (const row of matrix) {
    buildAndCheck(row.name, row.excerpt, row.line, row.guestCounts, row.expected, row.type, row.complete);
  }
});

test('F5 scoped uncertainty regexes preserve descriptive "or"/clock times/dates while preserving and guarding staffing conflicts', async () => {
  const buildQuote = (lineItems: unknown[], rawMessage: string) => {
    const raw = {
      vendorName: 'Synthetic Bar Co.',
      category: 'catering',
      events: [],
      quoteKind: 'initial',
      currency: 'CAD',
      taxStatus: 'included',
      gratuityStatus: 'included',
      lineItems,
      openQuestions: [],
    };
    return validateExtractedQuote(normalizeProviderResponse(raw), rawMessage);
  };

  // 1. Descriptive "or", clock time range, and ISO date remain valid ($500)
  for (const excerpt of [
    '2 bartenders at $250 each for beer or wine',
    '2 bartenders at $250 each from 5-10pm',
    '2 bartenders at $250 each on 2027-08-13',
  ]) {
    const res = buildQuote([{ label: 'Bartenders', pricingType: 'flat', amount: 250, sourceExcerpt: excerpt }], excerpt);
    assert.equal(res.valid, true, excerpt);
    assert.equal(res.quote?.lineItems[0]?.pricingType, 'flat', excerpt);
    assert.equal(res.quote?.lineItems[0]?.quantity, 2, excerpt);
    assert.equal(calculateQuoteTotal(res.quote!).knownSubtotal, 500, excerpt);
  }

  // Genuine ranges & alternatives still block approval
  for (const [excerpt, extra] of [
    ['2-3 bartenders at $250 each', { pricingType: 'flat', amount: 250 }],
    ['2 or 3 bartenders at $250 each', { pricingType: 'flat', amount: 250 }],
    ['$200-$300 per bartender, 2 bartenders', { pricingType: 'flat', amount: 200 }],
    ['2 bartenders at $50/hr each for 4-5 hours', { pricingType: 'per_hour', amount: 50, hours: 4 }],
  ] as const) {
    const res = buildQuote([{ label: 'Bartenders', ...extra, sourceExcerpt: excerpt }], excerpt);
    assert.equal(res.quote?.lineItems[0]?.pricingType, 'unknown', excerpt);
    assert.equal(res.quote?.lineItems[0]?.amount, null, excerpt);
    assert.equal(calculateQuoteTotal(res.quote!).isEstimateComplete, false, excerpt);
  }

  // 2. Single-alternative conflictingOptions on staffing item is preserved with grounded multiplier
  const conflictText = '2 bartenders at $250 each (DM) or $300 each (Contract)';
  for (const qty of [2, undefined]) {
    const res = buildQuote([
      {
        label: 'Bartenders',
        pricingType: 'flat',
        amount: 250,
        ...(qty ? { quantity: qty } : {}),
        conflictingOptions: [{ sourceLabel: 'Contract', pricingType: 'flat', amount: 300, sourceExcerpt: '$300 each (Contract)' }],
        sourceExcerpt: conflictText,
      },
    ], conflictText);
    assert.equal(res.valid, true);
    assert.equal(res.quote?.lineItems[0]?.pricingType, 'flat');
    assert.equal(res.quote?.lineItems[0]?.quantity, 2);
    const calc = calculateQuoteTotal(res.quote!);
    assert.equal(calc.priceConflicts.length, 1);
    assert.equal(calc.priceConflicts[0]?.discrepancy, 100);
    assert.equal(calc.isEstimateComplete, false);
  }

  // 3. Conflict safety guards: degenerate duplicate, optional conflict, missing-count, or cross-basis conflict cannot bypass gates
  const degenerate = buildQuote([
    {
      label: 'Bartenders',
      pricingType: 'flat',
      amount: 250,
      conflictingOptions: [{ sourceLabel: 'Copy', pricingType: 'flat', amount: 250, sourceExcerpt: '2-3 bartenders at $250 each' }],
      sourceExcerpt: '2-3 bartenders at $250 each',
    },
  ], '2-3 bartenders at $250 each');
  assert.equal(degenerate.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(degenerate.quote?.lineItems[0]?.conflictingOptions, undefined);

  const optionalConflict = buildQuote([
    {
      label: 'Bartenders',
      pricingType: 'flat',
      amount: 250,
      quantity: 2,
      optionalAddon: true,
      chargeType: 'optional',
      conflictingOptions: [{ sourceLabel: 'Contract', pricingType: 'flat', amount: 300, sourceExcerpt: '$300 each (Contract)' }],
      sourceExcerpt: conflictText,
    },
  ], conflictText);
  assert.equal(optionalConflict.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(optionalConflict.quote?.lineItems[0]?.chargeType, 'mandatory');
  assert.equal(optionalConflict.quote?.lineItems[0]?.optionalAddon, false);

  const crossBasisText = '2 bartenders at $250 each (DM) or $300 total (Contract)';
  const crossBasisConflict = buildQuote([
    {
      label: 'Bartenders',
      pricingType: 'flat',
      amount: 250,
      quantity: 2,
      conflictingOptions: [{ sourceLabel: 'Contract', pricingType: 'flat', amount: 300, sourceExcerpt: '$300 total (Contract)' }],
      sourceExcerpt: crossBasisText,
    },
  ], crossBasisText);
  assert.equal(crossBasisConflict.quote?.lineItems[0]?.pricingType, 'unknown');
  assert.equal(crossBasisConflict.quote?.lineItems[0]?.amount, null);

  // 4. Pilot and evaluation generationConfig alignment + model-gated thinkingConfig
  const pilotReq = buildPilotGeminiTextRequest('Synthetic', DEFAULT_GEMINI_MAX_OUTPUT_TOKENS);
  assert.equal(pilotReq.generationConfig.temperature, 0);
  assert.equal(pilotReq.generationConfig.candidateCount, 1);
  assert.equal(pilotReq.generationConfig.maxOutputTokens, 4096);
  assert.deepEqual(pilotReq.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL', includeThoughts: false });

  const cfg25 = buildGeminiGenerationConfig('gemini-2.5-flash-lite');
  assert.equal(cfg25.temperature, 0);
  assert.equal(cfg25.maxOutputTokens, 4096);
  assert.equal('thinkingConfig' in cfg25, false);

  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  let capturedBody: { generationConfig?: Record<string, unknown> } | undefined;
  process.env.GEMINI_API_KEY = 'test-key';
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body)) as { generationConfig?: Record<string, unknown> };
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              vendorName: 'Synthetic Hall',
              category: 'venue',
              events: [],
              quoteKind: 'initial',
              currency: 'CAD',
              taxStatus: 'included',
              gratuityStatus: 'included',
              lineItems: [{ label: 'Room', pricingType: 'flat', amount: 1000, sourceExcerpt: 'Room $1000' }],
              openQuestions: [],
            }),
          }],
        },
      }],
    }), { status: 200 });
  }) as typeof fetch;

  try {
    await extractQuote('Room $1000', { provider: 'gemini', model: 'gemini-3.5-flash-lite' });
    assert.equal(capturedBody?.generationConfig?.temperature, 0);
    assert.equal(capturedBody?.generationConfig?.candidateCount, 1);
    assert.equal(capturedBody?.generationConfig?.maxOutputTokens, 4096);
    assert.deepEqual(capturedBody?.generationConfig?.thinkingConfig, { thinkingLevel: 'MINIMAL', includeThoughts: false });

    await extractQuote('Room $1000', { provider: 'gemini', model: 'gemini-flash-lite-latest' });
    assert.equal(capturedBody?.generationConfig?.temperature, 0);
    assert.equal(capturedBody?.generationConfig?.maxOutputTokens, 4096);
    assert.equal('thinkingConfig' in (capturedBody?.generationConfig ?? {}), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});
