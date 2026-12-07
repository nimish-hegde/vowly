import { buildPilotGeminiTextRequest, DEFAULT_GEMINI_MAX_OUTPUT_TOKENS, normalizeProviderResponse } from './extractor.ts';
import type { ExtractedQuote } from './types.ts';
import { validateExtractedQuote } from './validator.ts';
import type { PilotAttachmentMetadata } from './pilot-attachments.ts';

export const PILOT_TEXT_MAX_BYTES = 8 * 1024;
const MODEL = 'gemini-3.5-flash-lite';
const MULTI_REGIONAL_ENDPOINTS = new Set(['us', 'eu']);
const MODEL_CONTEXT_TOKENS = 1_048_576;
const MODEL_OUTPUT_TOKENS = 65_536;
const REQUEST_OUTPUT_TOKENS = DEFAULT_GEMINI_MAX_OUTPUT_TOKENS;
const METADATA_TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

export type PilotExtractionResult = {
  quote: ExtractedQuote | null;
  actualMicros: number | null;
  sourceWarnings?: string[];
  notDispatched?: true;
};

export type PilotExtractionAttachment = { metadata: PilotAttachmentMetadata; bytes: Buffer };

export type PilotExtractionProvider = {
  disclosure: string;
  supportsAttachments?: boolean;
  reservationMicros: number;
  extract(text: string, allowDispatch?: () => Promise<boolean>, attachment?: PilotExtractionAttachment): Promise<PilotExtractionResult>;
};

type Usage = {
  promptTokenCount?: unknown;
  candidatesTokenCount?: unknown;
  thoughtsTokenCount?: unknown;
  totalTokenCount?: unknown;
};

function rate(value: string | undefined, minimum: number) {
  if (!value || !/^\d{1,7}$/.test(value)) return null;
  const result = Number(value);
  return result >= minimum ? result : null;
}

function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function costMicros(input: number, output: number, inputRate: number, outputRate: number) {
  const nano = BigInt(input) * BigInt(inputRate) + BigInt(output) * BigInt(outputRate);
  const micros = (nano + 999n) / 1000n;
  return micros <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(micros) : null;
}

function actualCost(usage: Usage | undefined, inputRate: number, outputRate: number) {
  if (!usage) return null;
  const input = usage.promptTokenCount;
  const candidates = usage.candidatesTokenCount;
  const total = usage.totalTokenCount;
  const thoughts = usage.thoughtsTokenCount === undefined ? 0 : usage.thoughtsTokenCount;
  if (!tokenCount(input) || input === 0 || !tokenCount(total) ||
      !tokenCount(candidates) || !tokenCount(thoughts) ||
      total < input + candidates + thoughts) {
    return null;
  }
  // Charge the full prompt rate, including any cached tokens, and include all
  // output-side tokens even if the provider reports additional categories.
  return costMicros(input, total - input, inputRate, outputRate);
}

export function createPilotExtractionProvider(
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
): PilotExtractionProvider | null {
  const project = env.VOWLY_GEMINI_PROJECT ?? '';
  const region = env.VOWLY_GEMINI_REGION ?? '';
  const retention = env.VOWLY_GEMINI_DISCLOSURE?.trim() ?? '';
  const inputRate = rate(env.VOWLY_GEMINI_INPUT_NANODOLLARS, 330);
  const outputRate = rate(env.VOWLY_GEMINI_OUTPUT_NANODOLLARS, 2750);
  const isMultiRegion = MULTI_REGIONAL_ENDPOINTS.has(region);
  const isSingleRegion = /^[a-z]{2,16}-[a-z]{2,20}[1-9]\d?$/.test(region);
  if (env.VOWLY_GEMINI_CONFIGURATION_VERIFIED !== 'true' || !env.K_SERVICE ||
      !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
      (!isMultiRegion && !isSingleRegion) ||
      !retention || retention.length > 500 || !inputRate || !outputRate) {
    return null;
  }

  // Use the documented model limits, even though this request asks for much
  // less output. This avoids underestimating schema, prompt, or reasoning tokens.
  const reservationMicros = costMicros(MODEL_CONTEXT_TOKENS, MODEL_OUTPUT_TOKENS, inputRate, outputRate);
  if (!reservationMicros || reservationMicros > 5_000_000) return null;
  const host = isMultiRegion ? `aiplatform.${region}.rep.googleapis.com` : `${region}-aiplatform.googleapis.com`;
  const endpoint = `https://${host}/v1/projects/${project}/locations/${region}/publishers/google/models/${MODEL}:generateContent`;

  const supportsAttachments = env.VOWLY_GEMINI_MULTIMODAL_VERIFIED === 'true';
  return {
    reservationMicros,
    supportsAttachments,
    disclosure: `Vowly sends ${supportsAttachments ? 'the text and/or private file you select' : 'the pasted text'} to Google Cloud Gemini for processing in ${region}. ${retention}`,
    async extract(text, allowDispatch, attachment) {
      const failure = { quote: null, actualMicros: null };
      if ((attachment && !supportsAttachments) || (!text.trim() && !attachment) ||
          Buffer.byteLength(text, 'utf8') > PILOT_TEXT_MAX_BYTES) return failure;
      const notDispatched = { ...failure, notDispatched: true as const };
      let charge: number | null = null;
      let dispatched = false;
      try {
        const identity = await fetcher(METADATA_TOKEN_URL, {
          headers: { 'Metadata-Flavor': 'Google' },
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
        if (!identity.ok || identity.headers.get('Metadata-Flavor') !== 'Google') return notDispatched;
        const { access_token: token } = await identity.json() as { access_token?: unknown };
        if (typeof token !== 'string' || !token || /\s/.test(token)) return notDispatched;
        const body = JSON.stringify(buildPilotGeminiTextRequest(text, REQUEST_OUTPUT_TOKENS, attachment && {
          mimeType: attachment.metadata.mimeType,
          base64Data: attachment.bytes.toString('base64'),
        }, MODEL));
        if (allowDispatch && !await allowDispatch()) return notDispatched;
        dispatched = true;
        const response = await fetcher(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'X-Vertex-AI-LLM-Request-Type': 'shared',
          },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) return failure;

        const data = await response.json() as {
          modelVersion?: string;
          usageMetadata?: Usage;
          candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        };
        if (data.modelVersion !== MODEL) return failure;
        charge = actualCost(data.usageMetadata, inputRate, outputRate);
        const candidate = data.candidates?.[0];
        if (candidate?.finishReason !== 'STOP') return { quote: null, actualMicros: charge };
        const output = candidate.content?.parts?.filter((part) => !part.thought).map((part) => part.text ?? '').join('');
        if (!output) return { quote: null, actualMicros: charge };
        const validation = validateExtractedQuote(normalizeProviderResponse(JSON.parse(output)), text, {
          hasAttachments: Boolean(attachment), requireGuestPricing: true,
        });
        return { quote: validation.quote ?? null, sourceWarnings: validation.sourceErrors, actualMicros: charge };
      } catch {
        // Never relay provider errors, request text, or credentials. An ambiguous
        // response leaves its full reservation in the ledger.
        return dispatched ? { quote: null, actualMicros: charge } : notDispatched;
      }
    },
  };
}
