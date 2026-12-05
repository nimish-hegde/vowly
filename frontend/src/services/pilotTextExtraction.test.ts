import { pilotConsentKey } from './pilotTextExtraction.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPilotText, getPilotExtractionDisclosure, getPilotRequestStorageKey, isPilotExtractionTextValid, PilotExtractionRetrySafe, updatePilotRequestStorage } from './pilotTextExtraction.ts';

test('pilot extraction checks the UTF-8 byte limit and rejects empty text', () => {
  assert.equal(isPilotExtractionTextValid('   '), false);
  assert.equal(isPilotExtractionTextValid('é'.repeat(4096)), true);
  assert.equal(isPilotExtractionTextValid('é'.repeat(4096) + 'z'), false);
});

test('pilot extraction stays unavailable until the server supplies an enabled disclosure', async (t) => {
  const requests = [
    { enabled: true },
    { enabled: false, disclosure: 'This disclosure does not enable extraction.' },
    { enabled: true, disclosure: 'Approved privacy disclosure.' },
  ];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/api/pilot/extraction?workspaceId=workspace-a');
    assert.equal(options.method, undefined);
    return Response.json(requests.shift());
  });
  const signal = new AbortController().signal;
  assert.equal(await getPilotExtractionDisclosure('workspace-a', signal), null);
  assert.equal(await getPilotExtractionDisclosure('workspace-a', signal), null);
  assert.equal(await getPilotExtractionDisclosure('workspace-a', signal), 'Approved privacy disclosure.');
});

test('pilot extraction sends only the exact text and request identifiers and maps a draft', async (t) => {
  const text = '  Synthetic florist quote\n\n';
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/api/pilot/extraction');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(String(options.body)), { workspaceId: 'workspace-a', requestId: 'request-a', text, consent: true });
    return Response.json({
      quote: {
        vendorName: 'Synthetic Florist', category: 'decor', events: [],
        quoteKind: 'initial', currency: 'UNKNOWN', taxStatus: 'unknown', gratuityStatus: 'unknown',
        lineItems: [], openQuestions: [],
      },
      sourceWarnings: ['Confirm the missing currency.'],
    });
  });
  const quote = (await extractPilotText('workspace-a', 'request-a', text, new AbortController().signal)).quote;
  assert.equal(quote.id, 'q-ai-request-a');
  assert.equal(quote.approvalState, 'draft');
  assert.equal(quote.sourceText, text);
  assert.equal(quote.currency, 'UNKNOWN');
  assert.deepEqual(quote.sourceWarnings, ['Confirm the missing currency.']);
  assert.equal(quote.sourceWarningsAcknowledged, false);
});

test('transport errors keep the request reusable and give a manual path', async (t) => {
  const bodies: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    bodies.push(options.body);
    if (bodies.length === 1) throw new Error('Network failure');
    return new Response(null, { status: 409 });
  });
  const signal = new AbortController().signal;
  await assert.rejects(extractPilotText('workspace-a', 'request-a', 'Synthetic quote', signal), /could not be confirmed/);
  await assert.rejects(extractPilotText('workspace-a', 'request-a', 'Synthetic quote', signal), /No result is available/);
  assert.equal(bodies[0], bodies[1]);
});

test('only an application-confirmed 502 permits a fresh attempt', async (t) => {
  let failure: object = {};
  t.mock.method(globalThis, 'fetch', async () => Response.json(failure, { status: 502 }));
  const attempt = () => extractPilotText('workspace-a', 'request-a', 'Synthetic quote', new AbortController().signal);
  await assert.rejects(attempt(), /could not be confirmed/);
  failure = { failedRequestId: 'another-request' };
  await assert.rejects(attempt(), /could not be confirmed/);
  failure = { failedRequestId: 'request-a' };
  await assert.rejects(attempt(), PilotExtractionRetrySafe);
});

test('document extraction maps the existing file reference to a draft with unacknowledged evidence', async (t) => {
  const attachment = { attachmentId: 'file-a', fileName: 'synthetic.pdf', mimeType: 'application/pdf' as const, sizeBytes: 64 };
  const text = 'Synthetic accompanying note';
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    assert.deepEqual(body, { workspaceId: 'workspace-a', requestId: body.requestId, text, attachmentId: 'file-a', consent: true });
    if (++calls === 1) return Response.json({ retrySafe: true }, { status: 503 });
    return Response.json({
      quote: { vendorName: 'Venue', category: 'venue', events: [], quoteKind: 'initial', currency: 'CAD',
        taxStatus: 'unknown', gratuityStatus: 'unknown',
        lineItems: [{ label: 'Room', pricingType: 'flat', amount: 300, sourceExcerpt: 'Room: $300', pageReference: 'Page 2' }],
        openQuestions: [] },
      sourceWarnings: ['Check original document.'],
    });
  });
  const signal = new AbortController().signal;
  await assert.rejects(extractPilotText('workspace-a', 'safe-attempt', text, signal, attachment), PilotExtractionRetrySafe);
  const { quote } = await extractPilotText('workspace-a', 'explicit-retry', text, signal, attachment);
  assert.deepEqual(quote.attachmentRef, attachment);
  assert.equal(quote.sourceType, 'pdf');
  assert.equal(quote.sourceText, text);
  assert.equal(quote.lineItems[0]?.pageReference, 'Page 2');
  assert.equal(quote.approvalState, 'draft');
  assert.equal(quote.sourceWarningsAcknowledged, false);
});

test('browser retry handles use an input digest and can be resumed without retaining source text', async () => {
  const entries = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  } });
  try {
    const key = await getPilotRequestStorageKey('workspace file private text');
    assert.match(key ?? '', /^vowly_pilot_extraction:[a-f0-9]{64}$/);
    assert.notEqual(key, await getPilotRequestStorageKey('workspace different file private text'));
    updatePilotRequestStorage(key, 'request-a');
    assert.equal(updatePilotRequestStorage(await getPilotRequestStorageKey('workspace file private text')), 'request-a');
    updatePilotRequestStorage(key, null);
    assert.equal(updatePilotRequestStorage(key), undefined);
  } finally {
    Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('consent is specific to the selected input and can follow its upload selection to completion', () => {
  const selection = 'pending-file-selection';
  const checkedWhileUploading = pilotConsentKey('workspace', 'note', selection);
  assert.equal(pilotConsentKey('workspace', 'note', selection), checkedWhileUploading);
  assert.notEqual(pilotConsentKey('workspace', 'note', 'replacement-file'), checkedWhileUploading);
  assert.notEqual(pilotConsentKey('workspace', 'different note', selection), checkedWhileUploading);
  assert.notEqual(pilotConsentKey('other-workspace', 'note', selection), checkedWhileUploading);
  assert.notEqual(pilotConsentKey('workspace', 'note', 'text'), checkedWhileUploading);
  assert.equal(pilotConsentKey('workspace', 'note', undefined), null);
});
