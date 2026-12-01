import type { PilotQuoteAttachmentRef, Vendor } from '../types/vowly.ts';

const endpoint = '/api/pilot/attachments';

export const PILOT_ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
]);

export const PILOT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export interface PilotAttachmentStatus {
  enabled: boolean;
  maxBytes: number;
  maxPdfPages: number;
  maxImageMegapixels: number;
  allowedMimeTypes: string[];
  privacyNotice: string;
  unlinkedAttachments?: PilotQuoteAttachmentRef[];
}

export function listVendorAttachmentSources(vendor: Vendor, activeQuoteId?: string) {
  const quotes = [
    vendor.quotes.find((quote) => quote.id === activeQuoteId),
    vendor.draftQuote,
    ...[...vendor.quotes].reverse(),
  ];
  const seen = new Set<string>();
  return quotes.flatMap((quote) => {
    const ref = quote?.attachmentRef;
    if (!quote || !ref || seen.has(ref.attachmentId)) return [];
    seen.add(ref.attachmentId);
    const label = quote === vendor.draftQuote ? 'Draft' : quote.id === activeQuoteId ? 'Current quote' : 'Earlier quote';
    return [{ quoteId: quote.id, label, date: quote.receivedDate, ref }];
  });
}

export function validatePilotUploadFile(file: { name: string; type: string; size: number }): string | null {
  if (file.type && !PILOT_ALLOWED_ATTACHMENT_MIME_TYPES.has(file.type)) {
    return `Unsupported format (${file.type}). Upload a PDF, PNG, or JPEG file.`;
  }
  if (!file.type && !/\.(pdf|png|jpe?g)$/i.test(file.name)) {
    return 'Unsupported format. Upload a PDF, PNG, or JPEG file.';
  }
  if (file.size <= 0) {
    return `"${file.name}" is empty.`;
  }
  if (file.size > PILOT_MAX_ATTACHMENT_BYTES) {
    return `"${file.name}" exceeds the 10 MB upload limit.`;
  }
  return null;
}

export function getPilotAttachmentUrl(workspaceId: string, attachmentId: string): string {
  const query = new URLSearchParams({ workspaceId });
  return `${endpoint}/${encodeURIComponent(attachmentId)}?${query}`;
}

export async function getPilotAttachmentStatus(
  workspaceId: string,
  signal: AbortSignal,
): Promise<PilotAttachmentStatus | null> {
  try {
    const query = new URLSearchParams({ workspaceId });
    const response = await fetch(`${endpoint}/status?${query}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal,
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (typeof data?.enabled !== 'boolean') return null;
    return data as PilotAttachmentStatus;
  } catch {
    return null;
  }
}

export async function uploadPilotAttachment(
  workspaceId: string,
  file: File,
  signal?: AbortSignal,
): Promise<PilotQuoteAttachmentRef> {
  const clientError = validatePilotUploadFile(file);
  if (clientError) throw new Error(clientError);

  const form = new FormData();
  form.append('workspaceId', workspaceId);
  form.append('file', file, file.name);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      body: form,
      signal,
    });
  } catch {
    throw new Error('Could not upload the file. Check your connection and try again.');
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.attachment?.attachmentId) {
    throw new Error(
      typeof body?.error === 'string'
        ? body.error
        : 'Could not upload the file. You can still enter quote details manually.',
    );
  }
  return body.attachment as PilotQuoteAttachmentRef;
}

const PENDING_UPLOAD_STORAGE_PREFIX = 'vowly_pilot_pending_upload:';

export async function deletePilotAttachment(
  workspaceId: string,
  attachmentId: string,
  unlinkedOnly = false,
): Promise<boolean> {
  try {
    const url = getPilotAttachmentUrl(workspaceId, attachmentId);
    const response = await fetch(unlinkedOnly ? `${url}&unlinkedOnly=true` : url, {
      method: 'DELETE',
      cache: 'no-store',
      credentials: 'same-origin',
    });
    return response.ok || response.status === 404;
  } catch {
    return false;
  }
}

export function savePendingPilotUpload(
  workspaceId: string,
  attachment: PilotQuoteAttachmentRef,
): void {
  try {
    globalThis.sessionStorage?.setItem(
      `${PENDING_UPLOAD_STORAGE_PREFIX}${workspaceId}`,
      JSON.stringify(attachment),
    );
  } catch {
    // Ignore storage unavailability; in-memory state still tracks the upload.
  }
}

export function loadPendingPilotUpload(workspaceId: string): PilotQuoteAttachmentRef | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(`${PENDING_UPLOAD_STORAGE_PREFIX}${workspaceId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PilotQuoteAttachmentRef> | null;
    if (
      parsed &&
      typeof parsed.attachmentId === 'string' &&
      typeof parsed.fileName === 'string' &&
      typeof parsed.mimeType === 'string' &&
      PILOT_ALLOWED_ATTACHMENT_MIME_TYPES.has(parsed.mimeType) &&
      typeof parsed.sizeBytes === 'number' &&
      parsed.sizeBytes > 0
    ) {
      return parsed as PilotQuoteAttachmentRef;
    }
  } catch {
    // Ignore corrupt or unavailable sessionStorage.
  }
  return null;
}

export function clearPendingPilotUpload(workspaceId: string): void {
  try {
    globalThis.sessionStorage?.removeItem(`${PENDING_UPLOAD_STORAGE_PREFIX}${workspaceId}`);
  } catch {
    // Ignore storage unavailability.
  }
}

export async function removeSavedQuoteAttachment(params: {
  workspaceId: string;
  vendorId: string;
  quoteId: string;
  attachmentId: string;
  isPilot: boolean;
  deleteAttachment?: typeof deletePilotAttachment;
  unlinkQuote: (vendorId: string, quoteId: string, attachmentId: string) => void | boolean | Promise<boolean>;
}): Promise<{ ok: true } | { ok: false; stage: 'delete' | 'unlink'; error: string }> {
  const deleteFn = params.deleteAttachment ?? deletePilotAttachment;
  if (params.isPilot) {
    const deleted = await deleteFn(params.workspaceId, params.attachmentId);
    if (!deleted) {
      return {
        ok: false,
        stage: 'delete',
        error: 'Could not delete the file from private storage. Your quote amounts are unchanged — try removing the file again.',
      };
    }
  }
  const unlinked = await params.unlinkQuote(params.vendorId, params.quoteId, params.attachmentId);
  if (unlinked === false) {
    return {
      ok: false,
      stage: 'unlink',
      error: 'The file was removed from storage, but the saved quote reference could not be updated. Retry removal to finish unlinking.',
    };
  }
  return { ok: true };
}

export async function cleanupUnsavedPilotUpload(params: {
  workspaceId: string;
  attachment: PilotQuoteAttachmentRef | null;
  deleteAttachment?: typeof deletePilotAttachment;
}): Promise<{ cleaned: true } | { cleaned: false; error: string }> {
  if (!params.attachment) {
    clearPendingPilotUpload(params.workspaceId);
    return { cleaned: true };
  }
  const deleteFn = params.deleteAttachment ?? deletePilotAttachment;
  const deleted = await deleteFn(params.workspaceId, params.attachment.attachmentId, true);
  if (!deleted) {
    savePendingPilotUpload(params.workspaceId, params.attachment);
    return {
      cleaned: false,
      error: 'Could not delete the unsaved uploaded file. Retry removal so it is not left in private storage.',
    };
  }
  clearPendingPilotUpload(params.workspaceId);
  return { cleaned: true };
}

export async function finalizePendingUploadAfterSave(params: {
  workspaceId: string;
  pendingAttachment: PilotQuoteAttachmentRef | null;
  deleteAttachment?: typeof deletePilotAttachment;
}): Promise<{ cleared: true } | { cleared: false; error: string }> {
  if (!params.pendingAttachment) {
    return { cleared: true };
  }
  const cleanup = await cleanupUnsavedPilotUpload({
    workspaceId: params.workspaceId,
    attachment: params.pendingAttachment,
    deleteAttachment: params.deleteAttachment,
  });
  return cleanup.cleaned
    ? { cleared: true }
    : { cleared: false, error: cleanup.error };
}
