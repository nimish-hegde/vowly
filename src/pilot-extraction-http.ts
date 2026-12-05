import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PilotIdentity } from './pilot-auth.ts';
import type { PilotAttachments } from './pilot-attachments.ts';
import { PILOT_ATTACHMENT_MAX_BYTES } from './pilot-attachment-validation.ts';
import type { ExtractionLedger } from './pilot-extraction-ledger.ts';
import { PILOT_TEXT_MAX_BYTES, type PilotExtractionProvider } from './pilot-extraction-provider.ts';
import { readInput, WorkspaceRequestError, workspaceJson } from './pilot-workspace-http.ts';
import { WorkspaceAccessDenied, type PilotWorkspaces } from './pilot-workspaces.ts';

export const PILOT_EXTRACTION_API = '/api/pilot/extraction';
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const disabled = 'AI extraction is unavailable. You can enter the quote manually.';
const unavailable = 'Extraction could not be completed. Your original source is still available.';

export interface PilotExtractionOptions {
  ledger: ExtractionLedger;
  provider: PilotExtractionProvider;
}

export async function handlePilotExtraction(
  req: IncomingMessage, res: ServerResponse, url: URL, origin: string,
  account: PilotIdentity, accessToken: string, workspaces: PilotWorkspaces,
  extraction: PilotExtractionOptions | undefined, sessionCurrent: () => boolean,
  attachments?: PilotAttachments,
) {
  const identity = { userId: account.userId, accessToken };
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      workspaceJson(res, 405, { error: 'This method is unavailable.' });
      return;
    }
    if (req.method === 'POST' && req.headers.origin !== origin) {
      workspaceJson(res, 403, { error: 'This request is not allowed.' });
      return;
    }
    const input = req.method === 'POST'
      ? await readInput(req, PILOT_TEXT_MAX_BYTES * 6 + 1024)
      : { workspaceId: url.searchParams.get('workspaceId') };
    const { workspaceId } = input;
    if (typeof workspaceId !== 'string' || !UUID.test(workspaceId)) {
      workspaceJson(res, 422, { error: 'Select a workspace to extract a quote.' });
      return;
    }
    const record = await workspaces.get(accessToken);
    if (record?.workspace.id !== workspaceId) {
      workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
      return;
    }
    if (req.method === 'GET') {
      const enabled = Boolean(extraction && await extraction.ledger.status(identity, workspaceId));
      workspaceJson(res, 200, enabled
        ? { enabled, disclosure: extraction?.provider.disclosure, supportsAttachments: Boolean(attachments && extraction?.provider.supportsAttachments) }
        : { enabled });
      return;
    }
    const { text, requestId, attachmentId, consent } = input as Record<string, unknown>;
    if (Object.keys(input).some((key) => !['workspaceId', 'text', 'requestId', 'attachmentId', 'consent'].includes(key)) ||
        consent !== true || typeof text !== 'string' || (!text.trim() && attachmentId === undefined) ||
        Buffer.byteLength(text, 'utf8') > PILOT_TEXT_MAX_BYTES ||
        (attachmentId !== undefined && (typeof attachmentId !== 'string' || !UUID.test(attachmentId))) ||
        typeof requestId !== 'string' || !UUID.test(requestId)) {
      workspaceJson(res, 422, { error: 'Select a file or enter quote text within the allowed size, then consent to AI extraction.' });
      return;
    }
    if (!extraction) {
      workspaceJson(res, 503, { error: disabled });
      return;
    }
    const { ledger, provider } = extraction;
    if (attachmentId !== undefined && (!attachments || !provider.supportsAttachments)) {
      workspaceJson(res, 503, { error: disabled });
      return;
    }
    if (!sessionCurrent() || !await ledger.status(identity, workspaceId)) {
      workspaceJson(res, 503, { error: disabled });
      return;
    }
    const attachment = typeof attachmentId === 'string' ? await attachments?.get(identity, workspaceId, attachmentId) : undefined;
    if (attachmentId !== undefined && (!attachment || attachment.bytes.length !== attachment.metadata.sizeBytes ||
        attachment.bytes.length === 0 || attachment.bytes.length > PILOT_ATTACHMENT_MAX_BYTES ||
        createHash('sha256').update(attachment.bytes).digest('hex') !== attachment.metadata.sha256)) {
      workspaceJson(res, 422, { error: 'The chosen attachment is unavailable. You can enter the quote manually.' });
      return;
    }
    if (!sessionCurrent()) {
      workspaceJson(res, 401, { error: 'Sign in again to open your workspace.' });
      return;
    }
    const fingerprint = createHash('sha256').update(attachment
      ? JSON.stringify([attachment.metadata.attachmentId, attachment.metadata.sha256, text])
      : text).digest('hex');
    const reservation = await ledger.reserve(identity, workspaceId, requestId, fingerprint, provider.reservationMicros);
    if (reservation !== 'reserved') {
      if (reservation === 'denied') workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
      else if (reservation === 'duplicate') workspaceJson(res, 409, { error: 'This request was already submitted. Your source is still available for manual entry.' });
      else if (reservation === 'limit') workspaceJson(res, 429, { error: 'The pilot extraction limit has been reached. You can enter the quote manually.' });
      else workspaceJson(res, 503, { error: disabled });
      return;
    }
    const result = await provider.extract(text, async () =>
      sessionCurrent() &&
      await ledger.status(identity, workspaceId) &&
      (!attachment || Boolean(await attachments?.hasReady(identity, workspaceId, attachment.metadata.attachmentId))) &&
      sessionCurrent(), attachment ?? undefined);
    if (result.notDispatched) {
      await ledger.settle(identity, workspaceId, requestId, 0);
      workspaceJson(res, 503, { error: unavailable, retrySafe: true });
      return;
    }
    // No reported usage or a failed call keeps the full durable reservation.
    if (result.actualMicros !== null) {
      await ledger.settle(identity, workspaceId, requestId, result.actualMicros);
    }
    if (!result.quote) {
      workspaceJson(res, 502, { error: unavailable, failedRequestId: requestId });
      return;
    }
    const sourceWarnings = result.sourceWarnings ?? [];
    workspaceJson(res, 200, { quote: result.quote, sourceWarnings: attachment
      ? ['Compare the extracted evidence and unresolved obligations with the original document before approving.', ...sourceWarnings]
      : sourceWarnings });
  } catch (error) {
    if (error instanceof WorkspaceRequestError) workspaceJson(res, error.status, { error: error.message });
    else if (error instanceof WorkspaceAccessDenied) workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
    else if (req.method === 'GET') workspaceJson(res, 200, { enabled: false });
    else workspaceJson(res, 503, { error: unavailable });
  }
}
