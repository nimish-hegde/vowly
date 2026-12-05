import { mapBackendExtractionToFrontendResult } from './quoteExtractor.ts';
import type { BackendExtractResponse } from './quoteExtractor.ts';
import type { PilotQuoteAttachmentRef } from '../types/vowly.ts';

const endpoint = '/api/pilot/extraction';
export const MAX_PILOT_EXTRACTION_BYTES = 8_192;
export class PilotExtractionUnavailable extends Error {}
export class PilotExtractionRetrySafe extends Error {}

export async function getPilotRequestStorageKey(inputKey: string) {
  if (!globalThis.crypto?.subtle) return undefined;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(inputKey));
  return `vowly_pilot_extraction:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function updatePilotRequestStorage(key: string | undefined, requestId?: string | null) {
  if (!key) return undefined;
  try {
    if (requestId === null) sessionStorage.removeItem(key);
    else if (requestId) sessionStorage.setItem(key, requestId);
    else return sessionStorage.getItem(key) ?? undefined;
  } catch {
    // The importer retains the request ID in memory if browser storage is unavailable.
  }
  return undefined;
}

export function pilotConsentKey(workspaceId: string, rawText: string, source: string | undefined): string | null {
  return source ? JSON.stringify([workspaceId, source, rawText]) : null;
}

export function isPilotExtractionTextValid(text: string): boolean {
  return Boolean(text.trim()) && new TextEncoder().encode(text).length <= MAX_PILOT_EXTRACTION_BYTES;
}

export async function getPilotExtractionDisclosure(workspaceId: string, signal: AbortSignal): Promise<string | null> {
  return (await getPilotExtractionStatus(workspaceId, signal))?.disclosure ?? null;
}

export async function getPilotExtractionStatus(workspaceId: string, signal: AbortSignal) {
  try {
    const query = new URLSearchParams({ workspaceId });
    const response = await fetch(`${endpoint}?${query}`, { cache: 'no-store', credentials: 'same-origin', signal });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.enabled === true && typeof data.disclosure === 'string' && data.disclosure.trim()
      ? { disclosure: data.disclosure as string, supportsAttachments: data.supportsAttachments === true }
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
  attachment?: PilotQuoteAttachmentRef,
) {
  if ((!attachment && !text.trim()) || new TextEncoder().encode(text).length > MAX_PILOT_EXTRACTION_BYTES) {
    throw new Error('Select an attachment or paste a quote of up to 8,192 bytes.');
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, requestId, text, attachmentId: attachment?.attachmentId, consent: true }),
      signal,
    });
  } catch {
    throw new Error('Extraction could not be confirmed. Check this request again or enter the quote manually.');
  }
  if (!response.ok) {
    if (response.status === 503) {
      const error = await response.json().catch(() => null);
      if (error?.retrySafe === true) throw new PilotExtractionRetrySafe('Extraction did not start. You can retry or enter the quote manually.');
    }
    if (response.status === 502) {
      const error = await response.json().catch(() => null);
      if (error?.failedRequestId === requestId) {
        throw new PilotExtractionRetrySafe('Extraction failed. Retry with the same source or continue with manual entry.');
      }
      throw new Error('Extraction could not be confirmed. Check this request again or enter the quote manually.');
    }
    if (response.status === 409) {
      throw new PilotExtractionUnavailable('No result is available for this request. You can still enter the quote manually.');
    }
    if (response.status === 429) throw new Error('The extraction limit was reached. Try again later or continue with manual entry.');
    if ([401, 403].includes(response.status)) throw new Error('Extraction is unavailable for this workspace.');
    throw new Error('Extraction could not be completed. Your original source is still here for manual entry.');
  }

  try {
    const data: Extraction = await response.json();
    if (!data.quote) throw new Error('Missing quote');
    const result = mapBackendExtractionToFrontendResult({
      session: { id: requestId, draftQuote: data.quote, sourceWarnings: data.sourceWarnings },
    }, {
      sourceType: attachment ? (attachment.mimeType === 'application/pdf' ? 'pdf' : 'screenshot') : 'pasted_message',
      sourceChannel: attachment ? 'Private quote attachment' : 'WhatsApp / Email message',
      rawText: text,
    });
    return {
      ...result,
      quote: { ...result.quote, id: `q-ai-${requestId}`, sourceText: text, attachmentRef: attachment, legacyReviewAcknowledged: undefined },
    };
  } catch {
    throw new Error('Extraction returned no usable quote. Your original source is still here for manual entry.');
  }
}
