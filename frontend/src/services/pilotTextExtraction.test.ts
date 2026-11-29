import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPilotText, getPilotExtractionDisclosure, isPilotExtractionTextValid } from './pilotTextExtraction.ts';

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
    assert.deepEqual(JSON.parse(String(options.body)), { workspaceId: 'workspace-a', requestId: 'request-a', text });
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
