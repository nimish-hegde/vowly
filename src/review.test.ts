import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  acknowledgeSourceWarnings,
  approveQuote,
  correctCurrency,
  correctLineItem,
  createBudgetState,
  createReviewSession,
  dismissQuote,
  getApprovalBlockers,
  getUnresolvedQuestionCount,
  resolveOpenQuestion,
  resolvePriceConflict,
} from './review.ts';
import { TelemetryTracker } from './telemetry.ts';
import type { ExtractedQuote } from './types.ts';
import { validateExtractedQuote } from './validator.ts';

const sampleQuote: ExtractedQuote = {
  vendorName: 'Summit Banquet Hall',
  category: 'venue',
  events: ['Reception'],
  quoteKind: 'initial',
  currency: 'UNKNOWN',
  taxStatus: 'unknown',
  gratuityStatus: 'unknown',
  venueDetails: { minGuests: 180 },
  lineItems: [
    {
      label: 'Catering package',
      pricingType: 'per_person',
      amount: 55,
      minGuests: 180,
      sourceExcerpt: '$55/person with a 180-person minimum',
    },
    {
      label: 'AV fee',
      pricingType: 'flat',
      amount: 600,
      sourceExcerpt: 'AV is $600',
    },
    {
      label: 'Bartender fee',
      pricingType: 'unknown',
      amount: null,
      sourceExcerpt: 'Bartender fee TBD',
    },
  ],
  openQuestions: [
    {
      question: 'Confirm currency (CAD or USD)',
      reason: 'ambiguous_rule',
      sourceExcerpt: '$55/person with a 180-person minimum',
    },
    {
      question: 'Confirm bartender fee',
      reason: 'missing_price',
      sourceExcerpt: 'Bartender fee TBD',
    },
  ],
};

const resolvedSampleQuote: ExtractedQuote = {
  ...sampleQuote,
  currency: 'CAD',
  lineItems: sampleQuote.lineItems.slice(0, 2),
};

test('the correction HTTP API restores a capped base after its pricing group is confirmed', { timeout: 15_000 }, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'vowly-review-api-'));
  t.after(async () => {
    assert.equal(dirname(resolve(temp)), resolve(tmpdir()));
    assert.ok(basename(temp).startsWith('vowly-review-api-'));
    await rm(temp, { recursive: true, force: true });
  });
  const cases = [
    { id: 'per-person', pricingType: 'per_person', amount: 75, subtotal: 11550 },
    { id: 'flat', pricingType: 'flat', amount: 8250, subtotal: 9625 },
  ] as const;
  const samples = cases.map(({ id, pricingType, amount }) => {
    const rate = pricingType === 'flat' ? 55 : 85;
    const rawMessage = `Hall: CAD ${amount} up to 120 guests. Hall extra: CAD ${rate} per extra guest.`;
    const quote = validateExtractedQuote({
      vendorName: 'Synthetic hall', category: 'venue', quoteKind: 'initial', events: [],
      currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', openQuestions: [],
      lineItems: [
        { label: 'Hall', pricingType, amount, guestThreshold: 120, sourceExcerpt: rawMessage },
        { label: 'Hall extra', pricingType: 'per_extra_guest', amount: rate, guestThreshold: 120,
          guestPricingGroup: 'hall', extraGuestTreatment: 'replacement', sourceExcerpt: rawMessage },
      ],
    }, rawMessage, { requireGuestPricing: true }).quote;
    assert.equal(quote?.lineItems[0]?.extraGuestTreatment, 'unresolved');
    return { id, rawMessage, mockExtraction: quote };
  });
  for (const directory of ['ui', 'eval-data/dev', 'eval-data/regression']) {
    await mkdir(join(temp, directory), { recursive: true });
  }
  await Promise.all([
    writeFile(join(temp, 'ui/index.html'), ''),
    writeFile(join(temp, 'eval-data/dev/cases.json'), JSON.stringify(samples)),
    writeFile(join(temp, 'eval-data/regression/cases.json'), '[]'),
  ]);
  const server = spawn(process.execPath, [fileURLToPath(new URL('./server.ts', import.meta.url))], {
    cwd: temp, env: { ...process.env, PORT: '0', EXTRACTOR_PROVIDER: 'mock', GEMINI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  try {
    const origin = await new Promise<string>((accept, reject) => {
      let output = '';
      server.stdout.setEncoding('utf8').on('data', (data) => {
        output += data;
        const port = output.match(/http:\/\/localhost:(\d+)/)?.[1];
        if (port) accept(`http://127.0.0.1:${port}`);
      });
      server.stderr.setEncoding('utf8').on('data', (data) => { output += data; });
      server.once('error', reject);
      server.once('exit', (code) => reject(new Error(`Review server exited with ${code}: ${output}`)));
      const startup = AbortSignal.timeout(5000);
      startup.addEventListener('abort', () => reject(new Error(`Review server did not start: ${output}`)), { once: true });
    });
    const post = (path: string, body: object) => fetch(origin + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    let committed = 0;
    for (const { id, pricingType, subtotal } of cases) {
      const sample = samples.find((item) => item.id === id)!;
      const guestCount = pricingType === 'flat' ? 145 : 150;
      const extraction = await post('/api/extract', { sampleId: id, rawMessage: sample.rawMessage, guestCount });
      assert.equal(extraction.status, 200);
      const { session } = await extraction.json();
      const sessionId = session.id;
      assert.equal(session.calculation.isEstimateComplete, false);
      assert.equal((await post('/api/review/approve', { sessionId })).status, 409);
      const patchBase = (patch: object) => post('/api/review/correct', { sessionId, lineItemIndex: 0, patch });
      const incompletePatch = pricingType === 'flat'
        ? { guestPricingGroup: 'hall', guestThreshold: 0 }
        : { label: 'Reception hall' };
      const incomplete = await (await patchBase(incompletePatch)).json();
      assert.equal(incomplete.session.draftQuote.lineItems[0].extraGuestTreatment, 'unresolved');
      const corrected = await patchBase(pricingType === 'flat' ? { guestThreshold: 120 } : { guestPricingGroup: 'hall' });
      assert.equal(corrected.status, 200);
      const { session: draft, budget } = await corrected.json();
      assert.equal(draft.draftQuote.lineItems[0].extraGuestTreatment, undefined);
      assert.equal(draft.originalQuote.lineItems[0].extraGuestTreatment, 'unresolved');
      assert.equal(draft.calculation.unresolvedPricingRuleCount, 0);
      assert.equal(draft.calculation.isEstimateComplete, true);
      assert.equal(draft.calculation.knownSubtotal, subtotal);
      assert.equal(budget.committedTotals.CAD ?? 0, committed);
      if (pricingType === 'per_person') {
        const patchOverage = (patch: object) => post('/api/review/correct', { sessionId, lineItemIndex: 1, patch });
        await patchOverage({ extraGuestTreatment: 'unresolved' });
        const stillUnresolved = await (await patchOverage({ guestPricingGroup: 'hall' })).json();
        assert.equal(stillUnresolved.session.draftQuote.lineItems[1].extraGuestTreatment, 'unresolved');
        assert.equal(stillUnresolved.session.calculation.isEstimateComplete, false);
        assert.equal((await post('/api/review/approve', { sessionId })).status, 409);
        const fixedOverage = await (await patchOverage({ extraGuestTreatment: 'replacement' })).json();
        assert.equal(fixedOverage.session.calculation.knownSubtotal, subtotal);
      }
      const approved = await post('/api/review/approve', { sessionId });
      assert.equal(approved.status, 200);
      committed += subtotal;
      assert.equal((await approved.json()).budget.committedTotals.CAD, committed);
    }
  } finally {
    if (server.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
  }
});

test('resolving a base price conflict can complete a partially corrected capped base', () => {
  const session = createReviewSession('capped-price', {
    ...resolvedSampleQuote, taxStatus: 'included', gratuityStatus: 'included', openQuestions: [],
    lineItems: [
      { label: 'Hall', pricingType: 'unknown', amount: null, guestThreshold: 150,
        guestPricingGroup: 'hall', extraGuestTreatment: 'unresolved', sourceExcerpt: 'Conflicting hall rates',
        conflictingOptions: [
          { sourceLabel: 'Friday quote', pricingType: 'flat', amount: 8250, sourceExcerpt: 'CAD 8,250' },
          { sourceLabel: 'Saturday quote', pricingType: 'flat', amount: 9000, sourceExcerpt: 'CAD 9,000' },
        ] },
      { label: 'Hall extra', pricingType: 'per_extra_guest', amount: 55, guestThreshold: 150,
        guestPricingGroup: 'hall', extraGuestTreatment: 'replacement', sourceExcerpt: 'CAD 55 per extra guest' },
    ],
  }, { guestCount: 175 });
  assert.equal(session.calculation.isEstimateComplete, false);
  resolvePriceConflict(session, 0, 0);
  assert.equal(session.draftQuote.lineItems[0]?.extraGuestTreatment, undefined);
  assert.equal(session.calculation.knownSubtotal, 9625);
  assert.equal(session.calculation.isEstimateComplete, true);
  assert.deepEqual(getApprovalBlockers(session), []);
});

test('pending edits and resolved questions do not change budget until explicit approval', () => {
  const telemetry = new TelemetryTracker();
  let budget = createBudgetState();
  const session = createReviewSession('q-1', sampleQuote, { guestCount: 180 });

  // Before approval, budget stays empty
  assert.deepEqual(budget.committedTotals, {});
  assert.equal(session.calculation.knownSubtotal, 10500);
  assert.equal(getUnresolvedQuestionCount(session), 2);

  // User corrects AV fee from 600 to 300, confirms currency as CAD, and prices the TBD bartender fee
  correctLineItem(session, 1, { amount: 300 });
  correctCurrency(session, 'CAD');
  resolveOpenQuestion(session, 0, 'Confirmed CAD over email');

  // Still blocked because mandatory Bartender fee is TBD
  assert.throws(() => approveQuote(session, budget, telemetry), /mandatory TBD costs/i);
  assert.equal(session.status, 'pending_review');
  assert.deepEqual(budget.committedTotals, {});

  // Once the bartender fee is priced, approval succeeds
  correctLineItem(session, 2, { pricingType: 'flat', amount: 500 });
  assert.equal(session.calculation.knownSubtotal, 10700);
  assert.equal(session.draftQuote.currency, 'CAD');
  assert.equal(getUnresolvedQuestionCount(session), 1);
  assert.deepEqual(budget.committedTotals, {}); // Still empty before approval!

  // Approve quote -> now budget updates
  budget = approveQuote(session, budget, telemetry);
  assert.equal(session.status, 'approved');
  assert.deepEqual(budget.committedTotals, { CAD: 10700 });
  assert.equal(budget.approvedQuotes.length, 1);

  const summary = telemetry.getSummary();
  assert.deepEqual(summary.correctionsByField, { amount: 2, currency: 1, pricingType: 1 });
  assert.equal(summary.unresolvedQuestions, 1);
  assert.equal(summary.quotesApproved, 1);
  assert.equal(summary.quoteApprovalRate, 1);
});

test('dismissing a quote leaves wedding budget untouched and records telemetry', () => {
  const telemetry = new TelemetryTracker();
  let budget = createBudgetState();
  const session = createReviewSession('q-2', sampleQuote, { guestCount: 180 });

  budget = dismissQuote(session, budget, telemetry);
  assert.equal(session.status, 'dismissed');
  assert.deepEqual(budget.committedTotals, {});
  assert.equal(budget.approvedQuotes.length, 0);

  const summary = telemetry.getSummary();
  assert.equal(summary.quotesReviewed, 1);
  assert.equal(summary.quotesApproved, 0);
  assert.equal(summary.quoteApprovalRate, 0);
});

test('approved quotes in different currencies keep separate totals', () => {
  let budget = createBudgetState();
  const cad = createReviewSession('q-cad', { ...resolvedSampleQuote, currency: 'CAD' }, { guestCount: 180 });
  const usd = createReviewSession('q-usd', { ...resolvedSampleQuote, currency: 'USD' }, { guestCount: 180 });
  budget = approveQuote(cad, budget);
  budget = approveQuote(usd, budget);
  assert.deepEqual(budget.committedTotals, { CAD: 10500, USD: 10500 });
});

test('a quote with UNKNOWN currency cannot be approved into the budget', () => {
  const budget = createBudgetState();
  const session = createReviewSession(
    'q-unknown',
    { ...resolvedSampleQuote, currency: 'UNKNOWN' },
    { guestCount: 180 },
  );
  assert.equal(getApprovalBlockers(session).length, 1);
  assert.throws(() => approveQuote(session, budget), /currency/);
  assert.equal(session.status, 'pending_review');

  correctCurrency(session, 'CAD');
  const updated = approveQuote(session, budget);
  assert.deepEqual(updated.committedTotals, { CAD: 10500 });
});

test('unsupported source excerpts block approval until the couple checks them', () => {
  const budget = createBudgetState();
  const session = createReviewSession(
    'q-src',
    resolvedSampleQuote,
    { guestCount: 180, sourceWarnings: ['lineItems[1].sourceExcerpt not found in raw message'] },
  );
  assert.throws(() => approveQuote(session, budget), /source excerpts/);
  acknowledgeSourceWarnings(session);
  const updated = approveQuote(session, budget);
  assert.equal(session.status, 'approved');
  assert.equal(updated.approvedQuotes.length, 1);
});

test('mandatory TBD costs block approval until priced or marked optional', () => {
  const budget = createBudgetState();
  const session = createReviewSession(
    'q-tbd',
    { ...sampleQuote, currency: 'CAD' },
    { guestCount: 180 },
  );
  assert.deepEqual(session.calculation.unknownItems, ['Bartender fee']);
  assert.equal(getApprovalBlockers(session).length, 1);
  assert.throws(() => approveQuote(session, budget), /Bartender fee/);
  assert.equal(session.status, 'pending_review');

  // Marking the TBD fee as optional removes it from mandatory unknown items
  correctLineItem(session, 2, { optionalAddon: true });
  assert.deepEqual(session.calculation.unknownItems, []);
  const updated = approveQuote(session, budget);
  assert.equal(session.status, 'approved');
  assert.deepEqual(updated.committedTotals, { CAD: 10500 });
});

test('price conflict ($3,200 DM vs $3,600 contract) blocks approval and recalculates budget for either choice', () => {
  const photoConflictQuote: ExtractedQuote = {
    vendorName: 'Northstar Studios',
    category: 'photographer',
    events: ['Wedding'],
    quoteKind: 'revision',
    currency: 'CAD',
    taxStatus: 'unknown',
    gratuityStatus: 'unknown',
    paymentTerms: { depositAmount: 800, methodRule: 'unknown', scheduleNotes: '$800 deposit' },
    lineItems: [
      {
        label: 'Full-day wedding coverage',
        pricingType: 'flat',
        amount: 3200,
        chargeType: 'mandatory',
        conflictingOptions: [
          {
            sourceLabel: 'Instagram DM',
            pricingType: 'flat',
            amount: 3200,
            sourceExcerpt: 'In Instagram DM you agreed to $3,200 flat for full-day wedding coverage',
          },
          {
            sourceLabel: 'PDF contract',
            pricingType: 'flat',
            amount: 3600,
            sourceExcerpt: 'the PDF contract sent today says $3,600',
          },
        ],
        sourceExcerpt: 'In Instagram DM you agreed to $3,200 flat for full-day wedding coverage',
      },
    ],
    openQuestions: [
      {
        question: 'Clarify whether $3,200 DM rate or $3,600 PDF contract applies ($400 difference)',
        reason: 'conflict',
        sourceExcerpt:
          'In Instagram DM you agreed to $3,200 flat for full-day wedding coverage, but the PDF contract sent today says $3,600',
      },
    ],
  };

  // Path A: select the $3,200 Instagram DM rate
  let budgetA = createBudgetState();
  const sessionA = createReviewSession('conflict-a', photoConflictQuote);
  assert.equal(sessionA.calculation.knownSubtotal, 3200);
  assert.equal(sessionA.calculation.priceConflicts.length, 1);
  assert.equal(sessionA.calculation.priceConflicts[0]?.discrepancy, 400);
  assert.throws(() => approveQuote(sessionA, budgetA), /conflicting prices/i);
  assert.equal(sessionA.status, 'pending_review');
  assert.deepEqual(budgetA.committedTotals, {});

  resolvePriceConflict(sessionA, 0, 0);
  assert.equal(sessionA.calculation.priceConflicts.length, 0);
  assert.equal(sessionA.calculation.knownSubtotal, 3200);
  budgetA = approveQuote(sessionA, budgetA);
  assert.equal(sessionA.status, 'approved');
  assert.deepEqual(budgetA.committedTotals, { CAD: 3200 });

  // Path B: select the $3,600 PDF contract rate
  let budgetB = createBudgetState();
  const sessionB = createReviewSession('conflict-b', photoConflictQuote);
  assert.throws(() => approveQuote(sessionB, budgetB), /400 difference/);

  resolvePriceConflict(sessionB, 0, 1);
  assert.equal(sessionB.calculation.priceConflicts.length, 0);
  assert.equal(sessionB.calculation.knownSubtotal, 3600);
  budgetB = approveQuote(sessionB, budgetB);
  assert.equal(sessionB.status, 'approved');
  assert.deepEqual(budgetB.committedTotals, { CAD: 3600 });
  assert.equal(sessionB.resolvedPriceConflicts[0]?.chosenSourceLabel, 'PDF contract');
});

test('single-alternative live conflict shape blocks approval and resolves cleanly to either price', () => {
  const liveShapeQuote: ExtractedQuote = {
    vendorName: 'Northstar Studios',
    category: 'photographer',
    events: ['Wedding'],
    quoteKind: 'revision',
    currency: 'CAD',
    taxStatus: 'unknown',
    gratuityStatus: 'unknown',
    lineItems: [
      {
        label: 'Full-day wedding coverage',
        pricingType: 'flat',
        amount: 3200,
        chargeType: 'mandatory',
        conflictingOptions: [
          {
            sourceLabel: 'PDF contract',
            pricingType: 'flat',
            amount: 3600,
            sourceExcerpt: 'the PDF contract sent today says $3,600',
          },
        ],
        sourceExcerpt: 'In Instagram DM you agreed to $3,200 flat for full-day wedding coverage',
      },
    ],
    openQuestions: [
      {
        question: 'Clarify $3,200 DM vs $3,600 PDF contract',
        reason: 'conflict',
        sourceExcerpt: 'the PDF contract sent today says $3,600',
      },
    ],
  };

  // Option 0 -> primary $3,200
  let budgetPrimary = createBudgetState();
  const s0 = createReviewSession('live-0', liveShapeQuote);
  assert.throws(() => approveQuote(s0, budgetPrimary), /conflicting prices/i);
  resolvePriceConflict(s0, 0, 0);
  budgetPrimary = approveQuote(s0, budgetPrimary);
  assert.deepEqual(budgetPrimary.committedTotals, { CAD: 3200 });

  // Option 1 -> alternative $3,600
  let budgetAlt = createBudgetState();
  const s1 = createReviewSession('live-1', liveShapeQuote);
  assert.throws(() => approveQuote(s1, budgetAlt), /400 difference/);
  resolvePriceConflict(s1, 0, 1);
  budgetAlt = approveQuote(s1, budgetAlt);
  assert.deepEqual(budgetAlt.committedTotals, { CAD: 3600 });
});

test('approval rechecks financial blockers on the current review draft', () => {
  const budget = createBudgetState();
  const session = createReviewSession('stale-calc', resolvedSampleQuote, { guestCount: 180 });
  assert.deepEqual(getApprovalBlockers(session), []);
  session.draftQuote.lineItems.push({
    label: 'Required site fee',
    pricingType: 'unknown',
    amount: null,
    sourceExcerpt: 'Required site fee TBD',
  });

  assert.throws(() => approveQuote(session, budget), /mandatory TBD costs/i);
  assert.equal(session.status, 'pending_review');
  assert.deepEqual(budget, createBudgetState());
});
