import { normalizeProviderResponse } from '../src/extractor.ts';
import { validateExtractedQuote } from '../src/validator.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { calculateQuoteTotal } from '../src/calculator.ts';
import { calculateQuoteFinancials } from '../frontend/src/engine/financialCalculator.ts';
import { mapBackendExtractionToFrontendResult } from '../frontend/src/services/quoteExtractor.ts';
import type { BenchmarkCase } from './generate-multimodal-holdout.ts';

const cases: BenchmarkCase[] = JSON.parse(
  readFileSync(new URL('../eval-data/held-out-v3-multimodal/cases.json', import.meta.url), 'utf8'),
);

// Replay the pre-refactor mismatch deliberately only when characterizing b76c67c.
const characterizeBaseline = process.env.VOWLY_FINANCE_BASELINE === '1';

// Frozen financial outputs observed on b76c67c. This catches changes shared by both adapters.
const baselineAllInTotals: Record<string, number> = {
  T01: 18517.88, T02: 12891.04, T03: 17006.50, T04: 3200.00, T05: 1073.50,
  T06: 3800.00, T07: 2034.00, T08: 5198.00, T09: 1400.00, T10: 11865.00,
  I01: 15848.25, I02: 12209.65, I03: 900.00, I04: 3503.00, I05: 10375.66,
  I06: 3400.00, I07: 2090.50, I08: 1600.00, I09: 17600.88, I10: 3616.00,
  P01: 21181.85, P02: 12995.00, P03: 23895.00, P04: 3955.00, P05: 8678.40,
  P06: 6893.00, P07: 2100.00, P08: 3164.00, P09: 19167.63, P10: 3200.00,
};

function importQuote(fixture: BenchmarkCase) {
  const sourceType = fixture.modality === 'image' ? 'screenshot'
    : fixture.modality === 'pdf' ? 'pdf'
    : 'pasted_message';
  return mapBackendExtractionToFrontendResult(
    { session: { draftQuote: fixture.mockExtraction, sourceWarnings: [] } },
    {
      sourceType,
      sourceChannel: 'Offline evaluation fixture',
      rawText: fixture.rawMessage,
      guestCount: fixture.calcContext.guestCount ?? 150,
    },
  ).quote;
}

function backendSummary(calc: ReturnType<typeof calculateQuoteTotal>) {
  return {
    subtotal: calc.knownSubtotal,
    gratuity: calc.gratuityAmount ?? 0,
    tax: calc.taxAmount ?? 0,
    allIn: calc.knownAllInTotal,
    complete: calc.isEstimateComplete,
    packageUnresolved: calc.unresolvedPackageSelection,
    gratuityUnresolved: calc.gratuityUnresolved,
    taxNotStated: calc.taxNotStated,
    negotiatedSavings: calc.negotiatedSavings,
  };
}

function frontendSummary(calc: ReturnType<typeof calculateQuoteFinancials>) {
  return {
    subtotal: calc.preTaxTotal,
    gratuity: calc.gratuityAmount,
    tax: calc.taxAmount,
    allIn: calc.estimatedAllInTotal,
    complete: calc.isEstimateComplete,
    packageUnresolved: calc.unresolvedPackageSelection,
    gratuityUnresolved: calc.gratuityUnresolved,
    taxNotStated: calc.taxNotStated,
    negotiatedSavings: calc.negotiatedSavings,
  };
}

test('replays the complete 30-case frozen multimodal split', () => {
  assert.equal(cases.length, 30);
  assert.deepEqual(cases.map(({ id }) => id).sort(), Object.keys(baselineAllInTotals).sort());
});

for (const fixture of cases) {
  test(`multimodal calculation parity: ${fixture.id}`, () => {
    const { guestCount, hours, selectedPackageName } = fixture.calcContext;
    const selectedPackageId = selectedPackageName
      ? fixture.mockExtraction.packages?.find((pkg) =>
        pkg.name.toLowerCase().includes(selectedPackageName.toLowerCase()),
      )?.id
      : undefined;
    if (selectedPackageName) {
      assert.ok(selectedPackageId, `Missing fixture package: ${selectedPackageName}`);
    }

    const backend = backendSummary(calculateQuoteTotal(fixture.mockExtraction, {
      guestCount, hours, selectedPackageId,
    }));
    const frontend = frontendSummary(calculateQuoteFinancials(
      { ...importQuote(fixture), selectedPackageId },
      [], [], guestCount, hours,
    ));

    assert.equal(backend.subtotal, fixture.expected.expectedSelectedPackageSubtotal ?? fixture.expected.knownSubtotal);
    assert.equal(backend.allIn, baselineAllInTotals[fixture.id]);

    if (characterizeBaseline && fixture.id === 'I04') {
      assert.deepEqual(frontend, { ...backend, subtotal: 3375, tax: 438.75, allIn: 3813.75 });
    } else {
      assert.deepEqual(frontend, backend);
    }
  });
}

test('I04 recalculates quote-wide overtime from the selected tier and requested hours', () => {
  const fixture = cases.find(({ id }) => id === 'I04');
  assert.ok(fixture);
  const quote = importQuote(fixture);

  const scenarios = [
    { tier: 'Full', hours: undefined, subtotal: 3100, tax: 403, allIn: 3503, baselineFrontendSubtotal: 3375 },
    { tier: 'Full', hours: 8, subtotal: 3100, tax: 403, allIn: 3503, baselineFrontendSubtotal: 3375 },
    { tier: 'Full', hours: 9, subtotal: 3375, tax: 438.75, allIn: 3813.75, baselineFrontendSubtotal: 3375 },
    { tier: 'Luxury', hours: 9, subtotal: 4600, tax: 598, allIn: 5198, baselineFrontendSubtotal: 4875 },
    { tier: 'Mini', hours: 5, subtotal: 1775, tax: 230.75, allIn: 2005.75, baselineFrontendSubtotal: 1775 },
  ];

  for (const scenario of scenarios) {
    const selectedPackageId = quote.packages?.find((pkg) => pkg.name.startsWith(scenario.tier))?.id;
    assert.ok(selectedPackageId);
    const backend = backendSummary(calculateQuoteTotal(fixture.mockExtraction, {
      selectedPackageId, hours: scenario.hours,
    }));
    const frontend = frontendSummary(calculateQuoteFinancials(
      { ...quote, selectedPackageId }, [], [], undefined, scenario.hours,
    ));

    assert.equal(backend.subtotal, scenario.subtotal);
    assert.equal(backend.tax, scenario.tax);
    assert.equal(backend.allIn, scenario.allIn);
    assert.equal(backend.complete, true);
    if (characterizeBaseline) {
      assert.equal(frontend.subtotal, scenario.baselineFrontendSubtotal);
    } else {
      assert.deepEqual(frontend, backend);
    }
  }

  const unselectedBackend = backendSummary(calculateQuoteTotal(fixture.mockExtraction, {}));
  const unselectedFrontend = frontendSummary(calculateQuoteFinancials(quote, [], []));
  assert.equal(unselectedBackend.subtotal, 0);
  assert.equal(unselectedFrontend.subtotal, characterizeBaseline ? 275 : 0);
  assert.equal(unselectedFrontend.packageUnresolved, true);
  assert.equal(unselectedFrontend.complete, false);
});

test('guest minimum, incremental overage, staffing ratio, food gratuity and tax compose at a boundary', () => {
  const fixture = cases.find(({ id }) => id === 'T03');
  assert.ok(fixture);
  const quoteWithGuestMinimum: BenchmarkCase = {
    ...fixture,
    mockExtraction: {
      ...fixture.mockExtraction,
      lineItems: [
        ...fixture.mockExtraction.lineItems,
        {
          label: 'Dessert',
          pricingType: 'per_person',
          amount: 5,
          minGuests: 150,
          isFoodItem: true,
          chargeType: 'mandatory',
          sourceExcerpt: 'Dessert: $5 per person, 150 guests minimum.',
        },
      ],
    },
  };
  const quote = importQuote(quoteWithGuestMinimum);
  const scenarios = [
    { guests: 149, subtotal: 12200, gratuity: 1762.50, tax: 1815.13, allIn: 15777.63 },
    { guests: 150, subtotal: 12200, gratuity: 1762.50, tax: 1815.13, allIn: 15777.63 },
    { guests: 151, subtotal: 12490, gratuity: 1772.25, tax: 1854.09, allIn: 16116.34 },
  ];

  for (const { guests, ...expected } of scenarios) {
    const backend = backendSummary(calculateQuoteTotal(quoteWithGuestMinimum.mockExtraction, { guestCount: guests }));
    const frontend = frontendSummary(calculateQuoteFinancials(quote, [], [], guests));
    assert.deepEqual(backend, {
      ...expected, complete: true, packageUnresolved: false, gratuityUnresolved: false,
      taxNotStated: false, negotiatedSavings: 0,
    });
    assert.deepEqual(frontend, backend);
  }
});

const staffingCases: BenchmarkCase[] = JSON.parse(
  readFileSync(new URL('../eval-data/dev/cases.json', import.meta.url), 'utf8'),
).filter(({ id }: BenchmarkCase) => id.startsWith('f5-staffing-'));

for (const fixture of staffingCases) {
  test('staffing validation, financial parity and review: ' + fixture.id, () => {
    const providerOutput = normalizeProviderResponse(structuredClone(fixture.mockExtraction));
    const validated = validateExtractedQuote(providerOutput, fixture.rawMessage);
    assert.equal(validated.valid, true, JSON.stringify(validated));
    const quote = validated.quote!;
    const imported = importQuote({ ...fixture, mockExtraction: quote });
    const guests = fixture.calcContext.guestCount;
    const backend = calculateQuoteTotal(quote, { guestCount: guests });
    const frontend = calculateQuoteFinancials(imported, [], [], guests);
    assert.equal(backend.knownSubtotal, fixture.expected.knownSubtotal);
    assert.equal(frontend.preTaxTotal, fixture.expected.knownSubtotal);
    const needsReview = fixture.expected.unknownItemLabels.length > 0;
    assert.equal(frontend.canApprove, !needsReview);
    assert.equal(frontend.isEstimateComplete, !needsReview);
    assert.deepEqual(imported.evidenceSpans.map((span) => span.excerpt),
      [...new Set(fixture.mockExtraction.lineItems.map((item) => item.sourceExcerpt))]);
    if (fixture.id.includes('negotiated')) {
      assert.equal(backend.negotiatedSavings, 100);
      assert.equal(frontend.negotiatedSavings, 100);
      assert.equal(imported.lineItems[0]?.originalUnitPrice, fixture.mockExtraction.lineItems[0]?.originalAmount);
    }
    if (['hourly-each', 'hourly-per-staff', 'included-value', 'negotiated-unit', 'negotiated-hour', 'team-hourly',
      'inclusion-dinner', 'inclusion-uniforms', 'inclusion-photography', 'inclusion-weighted-photography', 'inclusion-equipment']
      .some((suffix) => fixture.id === 'f5-staffing-' + suffix)) {
      assert.deepEqual(JSON.parse(JSON.stringify(quote.lineItems[0])), fixture.mockExtraction.lineItems[0]);
    }
    if (needsReview) {
      assert.equal(quote.lineItems[0]?.amount, null);
      assert.equal(imported.unconfirmedFees[0]?.status, 'unconfirmed');
    }
    if (fixture.id === 'f5-staffing-fixed') {
      assert.equal(imported.lineItems[0]?.quantity, 2);
      assert.equal(quote.lineItems[0]?.ratioGuests, undefined);
    }
    if (fixture.id === 'f5-staffing-optional') {
      assert.equal(imported.addOns[0]?.selected, false);
      const selected = { ...imported, addOns: imported.addOns.map((addOn) => ({ ...addOn, selected: true })) };
      assert.equal(calculateQuoteFinancials(selected, [], [], guests).preTaxTotal, 500);
    }
  });
}

test('F5 staffing additive groups, repeated references, included+extra, mixed optionality, and conflicts preserve parity and approval gates', () => {
  const runScenario = (rawMessage: string, lineItems: unknown[]) => {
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
    const validated = validateExtractedQuote(normalizeProviderResponse(raw), rawMessage);
    assert.equal(validated.valid, true, JSON.stringify(validated));
    const quote = validated.quote!;
    const imported = importQuote({
      id: 'parity-staffing',
      modality: 'text',
      rawMessage,
      mockExtraction: quote as BenchmarkCase['mockExtraction'],
      calcContext: { guestCount: 150 },
      expected: { category: 'catering', currency: 'CAD', quoteKind: 'initial', knownSubtotal: 0, unknownItemLabels: [] },
    });
    const backend = calculateQuoteTotal(quote, { guestCount: 150 });
    const frontend = calculateQuoteFinancials(imported, [], [], 150);
    assert.equal(frontend.preTaxTotal, backend.knownSubtotal);
    return { quote, imported, backend, frontend };
  };

  // Equal additive counts (2 + 2 = 4) -> $1,000 and approvable
  const equal = runScenario(
    '2 bartenders plus 2 additional bartenders at $250 each, all required',
    [{ label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 4, sourceExcerpt: '2 bartenders plus 2 additional bartenders at $250 each, all required' }],
  );
  assert.equal(equal.backend.knownSubtotal, 1000);
  assert.equal(equal.frontend.canApprove, true);
  assert.equal(equal.frontend.isEstimateComplete, true);

  // Unequal additive counts (2 + 3 = 5) -> $1,250 and approvable
  const unequal = runScenario(
    '2 bartenders plus 3 additional bartenders at $250 each, all required',
    [{ label: 'Bartenders', pricingType: 'flat', amount: 250, sourceExcerpt: '2 bartenders plus 3 additional bartenders at $250 each, all required' }],
  );
  assert.equal(unequal.backend.knownSubtotal, 1250);
  assert.equal(unequal.frontend.canApprove, true);
  assert.equal(unequal.frontend.isEstimateComplete, true);

  // Repeated references to the same group -> $500 and approvable
  const repeat = runScenario(
    '2 bartenders at $250 each (2 bartenders required)',
    [{ label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 2, sourceExcerpt: '2 bartenders at $250 each (2 bartenders required)' }],
  );
  assert.equal(repeat.backend.knownSubtotal, 500);
  assert.equal(repeat.frontend.canApprove, true);

  // Included base staffing + separately charged extra -> $750 and approvable
  const includedPlusExtra = runScenario(
    '2 bartenders included in the package; 3 additional bartenders at $250 each',
    [
      { label: 'Included bartenders', pricingType: 'included', amount: 0, sourceExcerpt: '2 bartenders included in the package; 3 additional bartenders at $250 each' },
      { label: 'Additional bartenders', pricingType: 'flat', amount: 250, quantity: 3, sourceExcerpt: '2 bartenders included in the package; 3 additional bartenders at $250 each' },
    ],
  );
  assert.equal(includedPlusExtra.backend.knownSubtotal, 750);
  assert.equal(includedPlusExtra.frontend.canApprove, true);

  // Optional vs required split -> $500 base required, +$500 optional when selected
  const splitOptional = runScenario(
    '2 bartenders required at $250 each; 2 optional additional bartenders at $250 each',
    [
      { label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 2, sourceExcerpt: '2 bartenders required at $250 each' },
      { label: 'Optional bartenders', pricingType: 'flat', amount: 250, quantity: 2, chargeType: 'optional', optionalAddon: true, sourceExcerpt: '2 optional additional bartenders at $250 each' },
    ],
  );
  assert.equal(splitOptional.backend.knownSubtotal, 500);
  assert.equal(splitOptional.frontend.canApprove, true);
  const selectedSplit = { ...splitOptional.imported, addOns: splitOptional.imported.addOns.map((a) => ({ ...a, selected: true })) };
  assert.equal(calculateQuoteFinancials(selectedSplit, [], [], 150).preTaxTotal, 1000);

  // Mixed optional + mandatory on one ambiguous line or conflicting headcount -> draft ok, blocks approval
  for (const blockedExcerpt of [
    '2 bartenders plus 2 optional additional bartenders at $250 each',
    '2 bartenders at $250 each; 3 bartenders required',
    '2 bartenders at $250 each (2 bartenders required)', // with wrong qty=4 below
  ]) {
    const badQty = blockedExcerpt.includes('2 bartenders required') ? 4 : 2;
    const blocked = runScenario(
      blockedExcerpt,
      [{ label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: badQty, chargeType: 'optional', optionalAddon: true, sourceExcerpt: blockedExcerpt }],
    );
    assert.equal(blocked.backend.knownSubtotal, 0);
    assert.equal(blocked.frontend.canApprove, false, blockedExcerpt);
    assert.equal(blocked.frontend.isEstimateComplete, false, blockedExcerpt);
    assert.equal(blocked.imported.unconfirmedFees[0]?.mandatory, true, blockedExcerpt);
  }
});

test('F5 negotiated team-total vs per-unit and hourly team vs individual bases preserve frontend/backend parity', () => {
  const runCase = (rawMessage: string, lineItems: unknown[]) => {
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
    const validated = validateExtractedQuote(normalizeProviderResponse(raw), rawMessage);
    assert.equal(validated.valid, true, JSON.stringify(validated));
    const quote = validated.quote!;
    const imported = importQuote({
      id: 'parity-staffing-basis',
      modality: 'text',
      rawMessage,
      mockExtraction: quote as BenchmarkCase['mockExtraction'],
      calcContext: { guestCount: 150 },
      expected: { category: 'catering', currency: 'CAD', quoteKind: 'initial', knownSubtotal: 0, unknownItemLabels: [] },
    });
    const backend = calculateQuoteTotal(quote, { guestCount: 150 });
    const frontend = calculateQuoteFinancials(imported, [], [], 150);
    assert.equal(frontend.preTaxTotal, backend.knownSubtotal, rawMessage);
    assert.equal(frontend.negotiatedSavings, backend.negotiatedSavings, rawMessage);
    return { quote, imported, backend, frontend };
  };

  // Exact reproduction: $250 total for 2 bartenders, normally $300 each -> $250, NOT $500
  const repro = runCase(
    '$250 total for 2 bartenders, normally $300 each',
    [{ label: 'Bartenders', pricingType: 'flat', amount: 250, sourceExcerpt: '$250 total for 2 bartenders, normally $300 each' }],
  );
  assert.equal(repro.backend.knownSubtotal, 250);
  assert.equal(repro.frontend.canApprove, true);
  assert.equal(repro.frontend.isEstimateComplete, true);

  // Historical before active: Normally $300 each, now $250 total for 2 bartenders -> $250
  const reverseOrder = runCase(
    'Normally $300 each, now $250 total for 2 bartenders',
    [{ label: 'Bartenders', pricingType: 'flat', amount: 250, originalAmount: 300, sourceExcerpt: 'Normally $300 each, now $250 total for 2 bartenders' }],
  );
  assert.equal(reverseOrder.backend.knownSubtotal, 250);
  assert.equal(reverseOrder.frontend.canApprove, true);

  // Per-person active vs historical team total -> $500 (no bogus savings from total)
  const perUnitVsHistTotal = runCase(
    '2 bartenders at $250 each, normally $600 total',
    [{ label: 'Bartenders', pricingType: 'flat', amount: 250, quantity: 2, originalAmount: 600, sourceExcerpt: '2 bartenders at $250 each, normally $600 total' }],
  );
  assert.equal(perUnitVsHistTotal.backend.knownSubtotal, 500);
  assert.equal(perUnitVsHistTotal.backend.negotiatedSavings, 0);
  assert.equal(perUnitVsHistTotal.frontend.canApprove, true);

  // Team hourly vs individual hourly
  const hourlyTeam = runCase(
    'Normally $120/hour team rate, now $100/hour team rate for 2 photographers for 5 hours',
    [{ label: 'Photographers', pricingType: 'per_hour', amount: 100, hours: 5, quantity: 5, originalAmount: 120, sourceExcerpt: 'Normally $120/hour team rate, now $100/hour team rate for 2 photographers for 5 hours' }],
  );
  assert.equal(hourlyTeam.backend.knownSubtotal, 500);
  assert.equal(hourlyTeam.backend.negotiatedSavings, 100);
  assert.equal(hourlyTeam.frontend.canApprove, true);

  const hourlyPerUnit = runCase(
    'Normally $100/hour team rate, now $45/hour each for 2 bartenders for 5 hours',
    [{ label: 'Bartenders', pricingType: 'per_hour', amount: 45, hours: 5, quantity: 10, sourceExcerpt: 'Normally $100/hour team rate, now $45/hour each for 2 bartenders for 5 hours' }],
  );
  assert.equal(hourlyPerUnit.backend.knownSubtotal, 450);
  assert.equal(hourlyPerUnit.frontend.canApprove, true);

  // Ambiguous/conflicting pricing bases -> draft valid, approval blocked
  for (const [text, pricingType, amount, extra] of [
    ['2 bartenders at $250 each, normally $300 per hour each', 'flat', 250, { quantity: 2, originalAmount: 300 }],
    ['2 bartenders: $250', 'flat', 250, {}],
    ['2 bartenders at $100/hour for 5 hours', 'per_hour', 100, { hours: 5 }],
  ] as const) {
    const blocked = runCase(text, [{ label: 'Bartenders', pricingType, amount, ...extra, sourceExcerpt: text }]);
    assert.equal(blocked.backend.knownSubtotal, 0, text);
    assert.equal(blocked.frontend.canApprove, false, text);
    assert.equal(blocked.frontend.isEstimateComplete, false, text);
  }
});

test('F5 parameterized basis interaction parity across guest counts and approval gates', () => {
  const scenarios: Array<{
    name: string;
    excerpt: string;
    line: Record<string, unknown>;
    guestCounts: number[];
    expected: number[];
    canApprove: boolean;
  }> = [
    {
      name: 'P1 fixed total with staffing ratio (flat)',
      excerpt: 'Bartenders: $500 total for the event, 1 bartender required per 75 guests',
      line: { pricingType: 'flat', amount: 500 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      canApprove: true,
    },
    {
      name: 'P1 fixed total with staffing ratio (per_guest_ratio)',
      excerpt: '$500 total for the event, 1 bartender required per 75 guests',
      line: { pricingType: 'per_guest_ratio', amount: 500, ratioGuests: 75 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      canApprove: true,
    },
    {
      name: 'fixed_total + ratio + historical per_staff',
      excerpt: '$500 total for the event, 1 bartender required per 75 guests, normally $250 per bartender',
      line: { pricingType: 'flat', amount: 500, originalAmount: 250 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      canApprove: true,
    },
    {
      name: 'team_hourly + ratio requirement',
      excerpt: '$100/hour team rate for 5 hours, 1 bartender required per 75 guests',
      line: { pricingType: 'per_hour', amount: 100, hours: 5, quantity: 5 },
      guestCounts: [50, 150, 300],
      expected: [500, 500, 500],
      canApprove: true,
    },
    {
      name: 'guest_ratio scaling ceil(guests / 75)',
      excerpt: '$250 per bartender, 1 bartender required per 75 guests',
      line: { pricingType: 'per_guest_ratio', amount: 250, ratioGuests: 75 },
      guestCounts: [50, 150, 200],
      expected: [250, 500, 750],
      canApprove: true,
    },
    {
      name: 'contradictory total per bartender + ratio blocks approval',
      excerpt: '$500 total per bartender, 1 bartender required per 75 guests',
      line: { pricingType: 'per_guest_ratio', amount: 500, ratioGuests: 75 },
      guestCounts: [50, 150],
      expected: [0, 0],
      canApprove: false,
    },
    {
      name: 'individual_hourly + ratio blocks approval',
      excerpt: '$50/hour per bartender for 5 hours, 1 bartender required per 75 guests',
      line: { pricingType: 'per_hour', amount: 50, hours: 5 },
      guestCounts: [50, 150],
      expected: [0, 0],
      canApprove: false,
    },
  ];

  for (const s of scenarios) {
    const raw = {
      vendorName: 'Synthetic Bar Co.',
      category: 'catering',
      events: [],
      quoteKind: 'initial',
      currency: 'CAD',
      taxStatus: 'included',
      gratuityStatus: 'included',
      lineItems: [{ label: 'Bartenders', ...s.line, sourceExcerpt: s.excerpt }],
      openQuestions: [],
    };
    const validated = validateExtractedQuote(normalizeProviderResponse(raw), s.excerpt);
    assert.equal(validated.valid, true, s.name);
    const quote = validated.quote!;
    s.guestCounts.forEach((guestCount, idx) => {
      const imported = importQuote({
        id: `matrix-${idx}`,
        modality: 'text',
        rawMessage: s.excerpt,
        mockExtraction: quote as BenchmarkCase['mockExtraction'],
        calcContext: { guestCount },
        expected: { category: 'catering', currency: 'CAD', quoteKind: 'initial', knownSubtotal: s.expected[idx]!, unknownItemLabels: [] },
      });
      const backend = calculateQuoteTotal(quote, { guestCount });
      const frontend = calculateQuoteFinancials(imported, [], [], guestCount);
      assert.equal(backend.knownSubtotal, s.expected[idx], `${s.name} backend @ ${guestCount}`);
      assert.equal(frontend.preTaxTotal, s.expected[idx], `${s.name} frontend @ ${guestCount}`);
      assert.equal(frontend.canApprove, s.canApprove, `${s.name} canApprove @ ${guestCount}`);
      assert.equal(frontend.isEstimateComplete, s.canApprove, `${s.name} complete @ ${guestCount}`);
    });
  }
});

test('conditional staffing overtime preserves the included baseline and only bills requested units', () => {
  const base = { vendorName: 'Synthetic Photo Co.', category: 'photographer', events: [], quoteKind: 'initial',
    currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', openQuestions: [] };
  const coverage = { label: 'Base coverage', pricingType: 'flat', amount: 900, hours: 5, sourceExcerpt: '$900 for 5 hours of base coverage' };
  const overtime = { label: 'Photographer', pricingType: 'per_hour', chargeType: 'conditional', amount: 200 };
  const baseExcerpt = '1 photographer at $200/hour for overtime, base coverage 5 hours';
  const scenarios = [
    { excerpt: baseExcerpt, input: overtime, confirmed: undefined, totals: [900, 900, 1300] },
    { excerpt: baseExcerpt, input: { ...overtime, hours: 5, quantity: 5 }, confirmed: undefined, totals: [900, 900, 1300] },
    { excerpt: baseExcerpt + ', 2 overtime hours requested', input: { ...overtime, hours: 2 }, confirmed: 2, totals: [1300, 1300, 1300] },
    { excerpt: baseExcerpt + ', overtime duration TBD', input: { ...overtime, quantity: 5 }, confirmed: undefined, totals: [900, 900, 1300] },
  ];
  for (const { excerpt, input, confirmed, totals } of scenarios) {
    const source = coverage.sourceExcerpt + '. ' + excerpt;
    const validation = validateExtractedQuote(normalizeProviderResponse({ ...base,
      lineItems: [coverage, { ...input, sourceExcerpt: excerpt }],
    }), source);
    assert.equal(validation.valid, true, JSON.stringify(validation));
    const quote = validation.quote!;
    assert.equal(quote.lineItems[1]?.chargeType, 'conditional');
    assert.equal(quote.lineItems[1]?.quantity, confirmed);
    assert.equal(quote.lineItems[1]?.hours, undefined);
    const imported = mapBackendExtractionToFrontendResult({ session: { draftQuote: quote } },
      { sourceType: 'pasted_message', sourceChannel: 'Offline regression', rawText: source }).quote;
    for (const [index, hours] of [undefined, 5, 7].entries()) {
      const backend = calculateQuoteTotal(quote, { hours });
      const frontend = calculateQuoteFinancials(imported, [], [], undefined, hours);
      assert.equal(backend.knownSubtotal, totals[index], excerpt);
      assert.equal(frontend.preTaxTotal, totals[index], excerpt);
      assert.equal(frontend.lineItemBreakdowns[1]?.amount, totals[index]! - 900);
      assert.equal(frontend.lineItemBreakdowns[1]?.conditionalOvertime, true);
      assert.equal(frontend.canApprove, true);
      assert.equal(frontend.isEstimateComplete, true);
    }
  }
});

test('guest blocks and staffing ratios round up consistently and remain approvable', () => {
  const scenarios = [
    { label: 'Shuttle service', amount: 200, sourceExcerpt: 'Shuttle service: $200 per 50 guests' },
    { label: 'Bartenders', amount: 200, sourceExcerpt: '1 bartender per 50 guests at $200' },
  ];
  for (const line of scenarios) {
    const raw = { vendorName: 'Synthetic Reception Co.', category: 'other', events: [], quoteKind: 'initial',
      currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', openQuestions: [],
      lineItems: [{ ...line, pricingType: 'per_guest_ratio', ratioGuests: 50 }],
    };
    const validation = validateExtractedQuote(normalizeProviderResponse(raw), line.sourceExcerpt);
    assert.equal(validation.valid, true, JSON.stringify(validation));
    const quote = validation.quote!;
    assert.deepEqual(JSON.parse(JSON.stringify(quote.lineItems[0])), raw.lineItems[0]);
    const imported = mapBackendExtractionToFrontendResult({ session: { draftQuote: quote } },
      { sourceType: 'pasted_message', sourceChannel: 'Offline regression', rawText: line.sourceExcerpt }).quote;
    for (const [guestCount, expected] of [[50, 200], [51, 400], [150, 600]] as const) {
      assert.equal(calculateQuoteTotal(quote, { guestCount }).knownSubtotal, expected);
      const frontend = calculateQuoteFinancials(imported, [], [], guestCount);
      assert.equal(frontend.preTaxTotal, expected);
      assert.equal(frontend.canApprove, true);
      assert.equal(frontend.isEstimateComplete, true);
    }
  }
});

test('F5 parity preserves descriptive "or"/time staffing quotes and single-alternative staffing price conflicts', () => {
  const buildAndCompare = (rawMessage: string, lineItems: unknown[]) => {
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
    const validated = validateExtractedQuote(normalizeProviderResponse(raw), rawMessage);
    assert.equal(validated.valid, true);
    const quote = validated.quote!;
    const imported = importQuote({
      id: 'parity-or-conflict',
      modality: 'text',
      rawMessage,
      mockExtraction: quote as BenchmarkCase['mockExtraction'],
      calcContext: { guestCount: 150 },
      expected: { category: 'catering', currency: 'CAD', quoteKind: 'initial', knownSubtotal: 0, unknownItemLabels: [] },
    });
    return {
      quote,
      imported,
      backend: calculateQuoteTotal(quote, { guestCount: 150 }),
      frontend: calculateQuoteFinancials(imported, [], [], 150),
    };
  };

  for (const okText of ['2 bartenders at $250 each for beer or wine', '2 bartenders at $250 each from 5-10pm']) {
    const ok = buildAndCompare(okText, [{ label: 'Bartenders', pricingType: 'flat', amount: 250, sourceExcerpt: okText }]);
    assert.equal(ok.backend.knownSubtotal, 500, okText);
    assert.equal(ok.frontend.preTaxTotal, 500, okText);
    assert.equal(ok.frontend.canApprove, true, okText);
  }

  const conflictText = '2 bartenders at $250 each (DM) or $300 each (Contract)';
  const conflict = buildAndCompare(conflictText, [{
    label: 'Bartenders',
    pricingType: 'flat',
    amount: 250,
    conflictingOptions: [{ sourceLabel: 'Contract', pricingType: 'flat', amount: 300, sourceExcerpt: '$300 each (Contract)' }],
    sourceExcerpt: conflictText,
  }]);
  assert.equal(conflict.backend.priceConflicts.length, 1);
  assert.equal(conflict.frontend.canApprove, false);
  assert.equal(conflict.imported.conflicts.length, 1);
  assert.equal(conflict.imported.conflicts[0]?.options.length, 2);

  // Resolving to the Contract option ($300 each) yields 2 * $300 = $600 identically
  const resolvedFrontend = {
    ...conflict.imported,
    lineItems: conflict.imported.lineItems.map((li) => ({ ...li, unitPrice: 300 })),
    conflicts: conflict.imported.conflicts.map((c) => ({ ...c, resolvedOptionId: c.options[1]?.id })),
  };
  const resolvedCalc = calculateQuoteFinancials(resolvedFrontend, [], [], 150);
  assert.equal(resolvedCalc.preTaxTotal, 600);
  assert.equal(resolvedCalc.canApprove, true);
});
