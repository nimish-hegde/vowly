import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PilotIdentity } from './pilot-auth.ts';
import type { PilotAttachmentMetadata, PilotAttachments } from './pilot-attachments.ts';
import {
  AttachmentValidationError,
  PILOT_ALLOWED_MIME_TYPES,
  PILOT_ATTACHMENT_MAX_BYTES,
  PILOT_ATTACHMENT_MAX_IMAGE_PIXELS,
  PILOT_ATTACHMENT_MAX_PDF_PAGES,
  validatePilotAttachment,
} from './pilot-attachment-validation.ts';
import { WorkspaceRequestError, workspaceJson } from './pilot-workspace-http.ts';
import { WorkspaceAccessDenied, type PilotWorkspaces } from './pilot-workspaces.ts';

export const PILOT_ATTACHMENTS_API = '/api/pilot/attachments';
const PILOT_ATTACHMENTS_STATUS_API = `${PILOT_ATTACHMENTS_API}/status`;
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const ATTACHMENT_PRIVACY_NOTICE =
  'Uploaded PDF, PNG, and JPEG quotes (up to 10 MB, 10 pages, or 20 megapixels) are validated, security-checked, and stored privately for this workspace only. You can remove an uploaded file anytime without changing approved quote amounts, bookings, or payments. Hosted AI document extraction is not enabled yet.';

export function isAttachmentApi(path: string): boolean {
  return path === PILOT_ATTACHMENTS_API || path.startsWith(`${PILOT_ATTACHMENTS_API}/`);
}

function asciiFallbackFileName(fileName: string, mimeType: string): string {
  const defaultExtension = mimeType === 'application/pdf'
    ? 'pdf'
    : mimeType === 'image/png'
      ? 'png'
      : 'jpg';
  const ascii = fileName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\\r\n;]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const stem = ascii.replace(/\.[^.]+$/, '').replace(/[_\s.]+/g, '');
  return stem ? ascii : `quote.${defaultExtension}`;
}

function encodeRfc5987ValueChars(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function attachmentRef({ attachmentId, fileName, mimeType, sizeBytes }: PilotAttachmentMetadata) {
  return { attachmentId, fileName, mimeType, sizeBytes };
}

export function contentDispositionValue(fileName: string, mimeType: string): string {
  const mode = mimeType === 'application/pdf' ? 'attachment' : 'inline';
  const fallback = asciiFallbackFileName(fileName, mimeType);
  const encoded = encodeRfc5987ValueChars(fileName);
  return `${mode}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

async function readMultipartForm(req: IncomingMessage): Promise<FormData> {
  const contentType = req.headers['content-type'];
  if (!contentType || !contentType.toLowerCase().startsWith('multipart/form-data')) {
    throw new WorkspaceRequestError(415, 'Upload a PDF, PNG, or JPEG file using multipart form data.');
  }
  const chunks: Buffer[] = [];
  let length = 0;
  const maxBodyBytes = PILOT_ATTACHMENT_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > maxBodyBytes) {
      req.resume();
      throw new WorkspaceRequestError(413, 'Files must be 10 MB or smaller.');
    }
    chunks.push(bytes);
  }
  try {
    return await new Response(Buffer.concat(chunks), {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    throw new WorkspaceRequestError(422, 'Select a valid PDF, PNG, or JPEG file to upload.');
  }
}

export async function handlePilotAttachments(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  origin: string,
  account: PilotIdentity,
  accessToken: string,
  workspaces: PilotWorkspaces,
  attachments: PilotAttachments | undefined,
  sessionCurrent: () => boolean,
) {
  const identity = { userId: account.userId, accessToken };
  const path = url.pathname;

  try {
    if (req.method === 'GET' && path === PILOT_ATTACHMENTS_STATUS_API) {
      const workspaceId = url.searchParams.get('workspaceId');
      if (typeof workspaceId !== 'string' || !UUID.test(workspaceId)) {
        workspaceJson(res, 422, { error: 'Select a workspace to check attachment status.' });
        return;
      }
      const record = await workspaces.get(accessToken);
      if (record?.workspace.id !== workspaceId) {
        workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
        return;
      }
      workspaceJson(res, 200, {
        enabled: Boolean(attachments?.scanner),
        maxBytes: PILOT_ATTACHMENT_MAX_BYTES,
        maxPdfPages: PILOT_ATTACHMENT_MAX_PDF_PAGES,
        maxImageMegapixels: Math.round(PILOT_ATTACHMENT_MAX_IMAGE_PIXELS / 1_000_000),
        allowedMimeTypes: [...PILOT_ALLOWED_MIME_TYPES],
        privacyNotice: ATTACHMENT_PRIVACY_NOTICE,
        unlinkedAttachments: attachments ? (await attachments.listUnlinked(identity, workspaceId)).map(attachmentRef) : [],
      });
      return;
    }

    if (req.method === 'POST' && path === PILOT_ATTACHMENTS_API) {
      if (req.headers.origin !== origin) {
        workspaceJson(res, 403, { error: 'This request is not allowed.' });
        return;
      }
      if (!attachments?.scanner) {
        workspaceJson(res, 503, { error: 'Private file uploads are unavailable until security scanning is configured.' });
        return;
      }
      const queryWorkspaceId = url.searchParams.get('workspaceId');
      const form = await readMultipartForm(req);
      const workspaceId = (typeof form.get('workspaceId') === 'string' ? (form.get('workspaceId') as string) : queryWorkspaceId) ?? '';
      if (!UUID.test(workspaceId)) {
        workspaceJson(res, 422, { error: 'Select a workspace before uploading a file.' });
        return;
      }
      if (!sessionCurrent()) {
        workspaceJson(res, 401, { error: 'Sign in again to open your workspace.' });
        return;
      }
      const record = await workspaces.get(accessToken);
      if (record?.workspace.id !== workspaceId) {
        workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
        return;
      }
      const fileEntries = form.getAll('file');
      if (fileEntries.length !== 1 || !(fileEntries[0] instanceof File)) {
        workspaceJson(res, 422, { error: 'Upload one PDF, PNG, or JPEG file at a time.' });
        return;
      }
      const uploadedFile = fileEntries[0];
      if (uploadedFile.size > PILOT_ATTACHMENT_MAX_BYTES) {
        workspaceJson(res, 413, { error: 'Files must be 10 MB or smaller.' });
        return;
      }
      const bytes = Buffer.from(await uploadedFile.arrayBuffer());
      const validated = await validatePilotAttachment(bytes, uploadedFile.name, attachments.scanner);
      if (!sessionCurrent()) {
        workspaceJson(res, 401, { error: 'Sign in again to open your workspace.' });
        return;
      }
      const created = await attachments.create(identity, workspaceId, validated, bytes);
      workspaceJson(res, 201, {
        attachment: attachmentRef(created),
      });
      return;
    }

    const match = path.match(/^\/api\/pilot\/attachments\/([^/]+)$/);
    if (!match) {
      workspaceJson(res, 404, { error: 'Attachment endpoint not found.' });
      return;
    }

    const attachmentId = match[1]!;
    if (!UUID.test(attachmentId)) {
      workspaceJson(res, 404, { error: 'Attachment not found.' });
      return;
    }

    const workspaceId = url.searchParams.get('workspaceId');
    if (typeof workspaceId !== 'string' || !UUID.test(workspaceId)) {
      workspaceJson(res, 422, { error: 'Select a workspace to access this attachment.' });
      return;
    }

    if (req.method === 'GET') {
      if (!attachments) {
        workspaceJson(res, 404, { error: 'Attachment not found.' });
        return;
      }
      const record = await workspaces.get(accessToken);
      if (record?.workspace.id !== workspaceId) {
        workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
        return;
      }
      const item = await attachments.get(identity, workspaceId, attachmentId);
      if (!item) {
        workspaceJson(res, 404, { error: 'Attachment not found.' });
        return;
      }
      res.writeHead(200, {
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': item.metadata.mimeType,
        'Content-Length': String(item.bytes.length),
        'Content-Disposition': contentDispositionValue(item.metadata.fileName, item.metadata.mimeType),
      }).end(item.bytes);
      return;
    }

    if (req.method === 'DELETE') {
      if (req.headers.origin !== origin) {
        workspaceJson(res, 403, { error: 'This request is not allowed.' });
        return;
      }
      if (!attachments) {
        workspaceJson(res, 503, { error: 'Private file storage is temporarily unavailable. Retry removal later.' });
        return;
      }
      if (!sessionCurrent()) {
        workspaceJson(res, 401, { error: 'Sign in again to open your workspace.' });
        return;
      }
      const record = await workspaces.get(accessToken);
      if (record?.workspace.id !== workspaceId) {
        workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
        return;
      }
      const removed = await attachments.remove(identity, workspaceId, attachmentId, url.searchParams.get('unlinkedOnly') === 'true');
      if (removed === 'linked') {
        workspaceJson(res, 200, { deleted: false, linked: true });
        return;
      }
      if (!removed) {
        workspaceJson(res, 404, { error: 'Attachment not found.' });
        return;
      }
      workspaceJson(res, 200, { deleted: true });
      return;
    }

    workspaceJson(res, 405, { error: 'This method is unavailable.' });
  } catch (error) {
    if (error instanceof WorkspaceRequestError) {
      workspaceJson(res, error.status, { error: error.message });
    } else if (error instanceof AttachmentValidationError) {
      workspaceJson(res, 422, { error: error.message });
    } else if (error instanceof WorkspaceAccessDenied) {
      workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
    } else {
      workspaceJson(res, 503, { error: 'Attachment service is temporarily unavailable. Try again.' });
    }
  }
}
