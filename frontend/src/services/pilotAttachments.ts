import type { PilotQuoteAttachmentRef } from '../types/vowly.ts';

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

export async function deletePilotAttachment(
  workspaceId: string,
  attachmentId: string,
): Promise<boolean> {
  const response = await fetch(getPilotAttachmentUrl(workspaceId, attachmentId), {
    method: 'DELETE',
    cache: 'no-store',
    credentials: 'same-origin',
  });
  return response.ok || response.status === 404;
}
