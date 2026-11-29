import { mapBackendExtractionToFrontendResult } from './quoteExtractor.ts';
import type { BackendExtractResponse } from './quoteExtractor.ts';

const endpoint = '/api/pilot/extraction';
export const MAX_PILOT_EXTRACTION_BYTES = 8_192;
export class PilotExtractionUnavailable extends Error {}

export function isPilotExtractionTextValid(text: string): boolean {
  return Boolean(text.trim()) && new TextEncoder().encode(text).length <= MAX_PILOT_EXTRACTION_BYTES;
}

export async function getPilotExtractionDisclosure(workspaceId: string, signal: AbortSignal): Promise<string | null> {
  try {
    const query = new URLSearchParams({ workspaceId });
    const response = await fetch(`${endpoint}?${query}`, { cache: 'no-store', credentials: 'same-origin', signal });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.enabled === true && typeof data.disclosure === 'string' && data.disclosure.trim()
      ? data.disclosure
      : null;
  } catch {
    return null;
  }
}

type Extraction = {
  quote?: NonNullable<BackendExtractResponse['session']>['draftQuote'];
  sourceWarnings?: string[];
};

export async function extractPilotText(
  workspaceId: string,
  requestId: string,
  text: string,
  signal: AbortSignal,
) {
  if (!isPilotExtractionTextValid(text)) throw new Error('Paste a quote of up to 8,192 bytes.');

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, requestId, text }),
      signal,
    });
  } catch {
    throw new Error('Extraction could not be confirmed. Check this request again or enter the quote manually.');
  }
  if (!response.ok) {
    if (response.status === 409 || response.status === 502) {
      throw new PilotExtractionUnavailable('No result is available for this request. You can still enter the quote manually.');
    }
    if (response.status === 429) throw new Error('The extraction limit was reached. You can still enter the quote manually.');
    if ([401, 403].includes(response.status)) throw new Error('Extraction is unavailable for this workspace.');
    throw new Error('Extraction could not be completed. Your quote text is still here for manual entry.');
  }

  try {
    const data: Extraction = await response.json();
    if (!data.quote) throw new Error('Missing quote');
    const result = mapBackendExtractionToFrontendResult({
      session: { id: requestId, draftQuote: data.quote, sourceWarnings: data.sourceWarnings },
    }, { sourceType: 'pasted_message', sourceChannel: 'WhatsApp / Email message', rawText: text });
    return {
      ...result,
      quote: { ...result.quote, id: `q-ai-${requestId}`, sourceText: text, legacyReviewAcknowledged: undefined },
    };
  } catch {
    throw new Error('Extraction returned no usable quote. Your quote text is still here for manual entry.');
  }
}
