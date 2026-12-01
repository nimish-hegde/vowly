import assert from 'node:assert/strict';
import test from 'node:test';
import { createPilotExtractionProvider, PILOT_TEXT_MAX_BYTES } from './pilot-extraction-provider.ts';

const config = {
  K_SERVICE: 'synthetic-pilot',
  VOWLY_GEMINI_CONFIGURATION_VERIFIED: 'true',
  VOWLY_GEMINI_PROJECT: 'synthetic-ai',
  VOWLY_GEMINI_REGION: 'us-central1',
  VOWLY_GEMINI_INPUT_NANODOLLARS: '330',
  VOWLY_GEMINI_OUTPUT_NANODOLLARS: '2750',
  VOWLY_GEMINI_DISCLOSURE: 'Synthetic disclosure for this offline test.',
};
const source = 'Maple Event Space (CAD): Deluxe is $60/person.';
const quote = {
  vendorName: 'Maple Event Space', category: 'venue', events: [], quoteKind: 'initial',
  currency: 'CAD', taxStatus: 'unknown', gratuityStatus: 'unknown',
  lineItems: [{ label: 'Deluxe menu', pricingType: 'per_person', amount: 60, sourceExcerpt: 'Deluxe is $60/person' }],
  openQuestions: [],
};
const usage = { promptTokenCount: 500, candidatesTokenCount: 100, thoughtsTokenCount: 20, totalTokenCount: 620 };

function completion(output: string, usageMetadata?: typeof usage, finishReason = 'STOP') {
  return Response.json({
    modelVersion: 'gemini-3.5-flash-lite', usageMetadata,
    candidates: [{ finishReason, content: { parts: [{ text: output }] } }],
  });
}

function stub(response: () => Response, supportsAttachments = false) {
  const calls: Array<{ url: URL; options?: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    calls.push({ url, options });
    if (url.hostname === 'metadata.google.internal') {
      return Response.json({ access_token: 'example-workload-token' }, { headers: { 'Metadata-Flavor': 'Google' } });
    }
    return response();
  };
  const provider = createPilotExtractionProvider({
    ...config, VOWLY_GEMINI_MULTIMODAL_VERIFIED: supportsAttachments ? 'true' : undefined,
  }, fetcher);
  assert.ok(provider);
  return { provider, calls };
}

test('regional extraction stays unavailable without complete verified configuration', () => {
  const fail: typeof fetch = () => assert.fail('configuration must not make requests');
  assert.equal(createPilotExtractionProvider({ GEMINI_API_KEY: 'synthetic' }, fail), null);
  assert.equal(createPilotExtractionProvider({ ...config, VOWLY_GEMINI_REGION: 'global' }, fail), null);
  assert.equal(createPilotExtractionProvider({ ...config, VOWLY_GEMINI_REGION: 'ap' }, fail), null);
  assert.equal(createPilotExtractionProvider({ ...config, VOWLY_GEMINI_REGION: 'us-central' }, fail), null);
  assert.equal(createPilotExtractionProvider({ ...config, VOWLY_GEMINI_INPUT_NANODOLLARS: '10' }, fail), null);
  assert.equal(createPilotExtractionProvider({ ...config, VOWLY_GEMINI_DISCLOSURE: '' }, fail), null);
  assert.equal(createPilotExtractionProvider({ ...config, K_SERVICE: undefined }, fail), null);
});

test('multi-region us and eu endpoints route to rep.googleapis.com while keeping workload auth and model pinning', async () => {
  for (const multiRegion of ['us', 'eu'] as const) {
    const calls: Array<{ url: URL; options?: RequestInit }> = [];
    const fetcher: typeof fetch = async (input, options) => {
      const url = new URL(String(input));
      calls.push({ url, options });
      if (url.hostname === 'metadata.google.internal') {
        return Response.json({ access_token: 'example-workload-token' }, { headers: { 'Metadata-Flavor': 'Google' } });
      }
      return completion(JSON.stringify(quote), usage);
    };
    const provider = createPilotExtractionProvider({ ...config, VOWLY_GEMINI_REGION: multiRegion }, fetcher);
    assert.ok(provider);
    assert.match(provider.disclosure, new RegExp(`Google Cloud Gemini for processing in ${multiRegion}\\.`));
    const result = await provider.extract(source);
    assert.equal(result.quote?.vendorName, quote.vendorName);
    assert.equal(result.actualMicros, 495);
    assert.equal(calls.length, 2);
    assert.equal(
      calls[1]!.url.href,
      `https://aiplatform.${multiRegion}.rep.googleapis.com/v1/projects/synthetic-ai/locations/${multiRegion}/publishers/google/models/gemini-3.5-flash-lite:generateContent`,
    );
  }
});

test('regional transport requests one text-only extraction and charges reasoning tokens', async () => {
  const { provider, calls } = stub(() => completion(JSON.stringify(quote), usage));
  const result = await provider.extract(source);
  assert.equal(provider.reservationMicros, 526_255);
  assert.match(provider.disclosure, /Google Cloud Gemini.*us-central1.*Synthetic disclosure/);
  assert.equal(result.quote?.vendorName, quote.vendorName);
  assert.deepEqual(result.sourceWarnings, []);
  assert.equal(result.actualMicros, 495);
  assert.equal(calls.length, 2);
  const [metadata, inference] = calls;
  assert.ok(metadata && inference);
  assert.equal(new Headers(metadata.options?.headers).get('Metadata-Flavor'), 'Google');
  assert.equal(inference.url.href, 'https://us-central1-aiplatform.googleapis.com/v1/projects/synthetic-ai/locations/us-central1/publishers/google/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(inference.options?.method, 'POST');
  assert.equal(inference.options?.redirect, 'error');
  const headers = new Headers(inference.options?.headers);
  assert.equal(headers.get('Authorization'), 'Bearer example-workload-token');
  assert.equal(headers.get('X-Vertex-AI-LLM-Request-Type'), 'shared');
  const payload = JSON.parse(String(inference.options?.body));
  assert.equal(payload.contents[0].parts.length, 1);
  assert.match(payload.contents[0].parts[0].text, /Maple Event Space/);
  assert.equal(payload.generationConfig.candidateCount, 1);
  assert.equal(payload.generationConfig.maxOutputTokens, 4096);
  assert.equal(payload.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL');
  assert.ok(payload.generationConfig.responseSchema);
  assert.equal(payload.tools, undefined);
  assert.equal(payload.cachedContent, undefined);
});

test('unsupported source excerpts yield review warnings through the existing validator', async () => {
  const ungrounded = structuredClone(quote);
  ungrounded.lineItems[0]!.sourceExcerpt = 'Unsupported excerpt';
  const { provider } = stub(() => completion(JSON.stringify(ungrounded), usage));
  const result = await provider.extract(source);
  assert.ok(result.quote);
  assert.ok(result.sourceWarnings?.length);
  assert.equal(result.actualMicros, 495);
});

test('regional transport sends private documents inline with optional text and preserves page evidence', async () => {
  for (const [mimeType, text] of [
    ['image/png', ''], ['image/jpeg', ''], ['application/pdf', ''], ['application/pdf', 'Synthetic note'],
  ] as const) {
    const documentQuote = structuredClone(quote);
    Object.assign(documentQuote.lineItems[0]!, { pageReference: 'Page 1' });
    const { provider, calls } = stub(() => completion(JSON.stringify(documentQuote), usage), true);
    const bytes = Buffer.from('synthetic bytes');
    const result = await provider.extract(text, async () => true, {
      metadata: { attachmentId: 'file', workspaceId: 'workspace', fileName: 'private-name', mimeType,
        sizeBytes: bytes.length, sha256: '', pageCount: mimeType === 'application/pdf' ? 1 : null },
      bytes,
    });
    assert.equal(result.quote?.lineItems[0]?.pageReference, 'Page 1');
    assert.equal(result.actualMicros, 495);
    assert.equal(calls.length, 2);
    const body = String(calls[1]?.options?.body);
    const parts = JSON.parse(body).contents[0].parts;
    assert.deepEqual(parts[1], { inlineData: { mimeType, data: bytes.toString('base64') } });
    if (text) assert.match(parts[0].text, /Synthetic note/);
    assert.doesNotMatch(body, /private-name/);
  }
  const blocked = stub(() => assert.fail('multimodal is unverified by default'));
  const rejected = await blocked.provider.extract(source, undefined, {
    metadata: { attachmentId: 'file', workspaceId: 'workspace', fileName: 'synthetic.pdf',
      mimeType: 'application/pdf', sizeBytes: 1, sha256: '', pageCount: 1 },
    bytes: Buffer.from('x'),
  });
  assert.equal(rejected.quote, null);
  assert.equal(blocked.calls.length, 0);
});

test('missing, inconsistent, or failed usage retains the reservation without retry', async () => {
  for (const response of [
    () => completion(JSON.stringify(quote)),
    () => completion(JSON.stringify(quote), { ...usage, totalTokenCount: 599 }),
    () => Response.json({ err: 'private provider error' }, { status: 503 }),
    () => { throw new Error('ambiguous timeout'); },
  ]) {
    const { provider, calls } = stub(response);
    const result = await provider.extract(source);
    assert.equal(result.actualMicros, null);
    assert.equal(calls.length, 2);
    assert.doesNotMatch(JSON.stringify(result), /private provider error|ambiguous timeout/);
  }
});

test('known billable usage survives a truncated or unparseable answer', async () => {
  for (const response of [() => completion('{', usage), () => completion(JSON.stringify(quote), usage, 'MAX_TOKENS')]) {
    const { provider } = stub(response);
    assert.deepEqual(await provider.extract(source), { quote: null, actualMicros: 495 });
  }
});

test('local UTF-8 byte guard prevents identity and inference requests for oversized text', async () => {
  const { provider, calls } = stub(() => assert.fail('oversized input must not reach inference'));
  assert.deepEqual(await provider.extract('é'.repeat(PILOT_TEXT_MAX_BYTES)), { quote: null, actualMicros: null });
  assert.equal(calls.length, 0);
});

test('kill switch is checked after workload authentication and before inference dispatch', async () => {
  const { provider, calls } = stub(() => assert.fail('disabled inference must not dispatch'));
  const result = await provider.extract(source, async () => {
    assert.equal(calls.length, 1);
    return false;
  });
  assert.deepEqual(result, { quote: null, actualMicros: null, notDispatched: true });
  assert.equal(calls.length, 1);
});
