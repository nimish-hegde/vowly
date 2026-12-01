import { existsSync, readFileSync, readdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { PilotIdentity } from './pilot-auth.ts';
import type { PilotAttachments } from './pilot-attachments.ts';
import type { PilotExtractionOptions } from './pilot-extraction-http.ts';
import { applyPilotWorkspaceAction, WorkspaceActionError } from './pilot-workspace-actions.ts';
import { WorkspaceAccessDenied, WorkspaceConflict, type PilotWorkspaces } from './pilot-workspaces.ts';

const WORKSPACE_API = '/api/pilot/workspace';
const ACTIONS_API = WORKSPACE_API + '/actions';
const BODY_LIMIT = 256 * 1024;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const assetTypes: Record<string, string> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  png: 'image/png',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  woff2: 'font/woff2',
  svg: 'image/svg+xml',
};

export function loadPilotAssets(directory: string) {
  const page = readFileSync(join(directory, 'index.html'), 'utf8')
    .replace(/<link\b[^>]*https:\/\/fonts\.(?:googleapis|gstatic)\.com[^>]*>/g, '');
  const assets = new Map<string, { file: Buffer; type: string }>();
  for (const subdirectory of ['assets', 'src/assets/images']) {
    const path = join(directory, subdirectory);
    if (!existsSync(path)) continue;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const type = assetTypes[entry.name.split('.').pop() ?? ''];
      if (entry.isFile() && type) {
        assets.set('/' + subdirectory + '/' + entry.name, { file: readFileSync(join(path, entry.name)), type });
      }
    }
  }
  if (!assets.size) throw new Error('Build the React app before starting the pilot server.');
  return { page, assets };
}

export type PilotWorkspaceOptions = {
  workspaces: PilotWorkspaces;
  assets: ReturnType<typeof loadPilotAssets>;
  extraction?: PilotExtractionOptions;
  attachments?: PilotAttachments;
};

export function isWorkspaceApi(path: string) {
  return path === WORKSPACE_API || path === ACTIONS_API;
}

export function workspaceJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
}

export class WorkspaceRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readInput(req: IncomingMessage, limit = BODY_LIMIT): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
    throw new WorkspaceRequestError(415, 'Send workspace changes as JSON.');
  }
  const chunks: Buffer[] = [];
  let length = 0;
  // Do not destroy the response socket when reading a body that exceeds the limit.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > limit) {
      req.resume();
      throw new WorkspaceRequestError(413, 'This change is too large to save.');
    }
    chunks.push(bytes);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Send the same safe error for invalid JSON and invalid request shape.
  }
  throw new WorkspaceRequestError(422, 'Enter valid workspace details.');
}

export async function handleWorkspaceApi(
  req: IncomingMessage, res: ServerResponse, path: string, origin: string,
  account: PilotIdentity, accessToken: string, db: PilotWorkspaces,
  attachments?: PilotAttachments,
) {
  const identity = { userId: account.userId, accessToken };
  try {
    if (req.method === 'GET' && path === WORKSPACE_API) {
      const record = await db.get(accessToken);
      workspaceJson(res, 200, { account: { id: account.userId, displayName: account.displayName }, record });
      return;
    }
    if (req.method !== 'POST') {
      workspaceJson(res, 405, { error: 'This method is unavailable.' });
      return;
    }
    if (req.headers.origin !== origin) {
      workspaceJson(res, 403, { error: 'This request is not allowed.' });
      return;
    }
    const input = await readInput(req);
    if (path === WORKSPACE_API) {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      const { currency } = input;
      if (!name || name.length > 120 || (currency !== 'CAD' && currency !== 'USD')) {
        throw new WorkspaceRequestError(422, 'Enter a workspace name and select a currency.');
      }
      const record = await db.create(identity, { name, currency, displayName: account.displayName });
      workspaceJson(res, 200, { record });
      return;
    }
    const { workspaceId, version, operationId } = input;
    if (typeof workspaceId !== 'string' || !UUID.test(workspaceId) ||
        typeof operationId !== 'string' || !UUID.test(operationId) ||
        typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
      throw new WorkspaceRequestError(422, 'This change is missing its workspace or version.');
    }
    const current = await db.get(accessToken);
    if (!current || current.workspace.id !== workspaceId) throw new WorkspaceAccessDenied();
    if (version !== current.version) {
      const replay = await db.replay(identity, workspaceId, operationId);
      if (!replay) throw new WorkspaceConflict();
      workspaceJson(res, 200, { record: replay });
      return;
    }
    const action = input.action as { type?: unknown; args?: unknown[] } | undefined;
    if (action && (action.type === 'saveDraftQuote' || action.type === 'approveQuote') && Array.isArray(action.args)) {
      const candidate = action.args[2];
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        const ref = (candidate as Record<string, unknown>).attachmentRef;
        if (ref !== undefined) {
          if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
            throw new WorkspaceActionError('Check the uploaded file reference and try saving again.');
          }
          const { attachmentId, fileName, mimeType, sizeBytes } = ref as Record<string, unknown>;
          if (typeof attachmentId !== 'string' || !UUID.test(attachmentId)) {
            throw new WorkspaceActionError('Check the uploaded file reference and try saving again.');
          }
          const meta = await attachments?.getMetadata(identity, workspaceId, attachmentId);
          if (
            !meta ||
            fileName !== meta.fileName ||
            mimeType !== meta.mimeType ||
            sizeBytes !== meta.sizeBytes
          ) {
            throw new WorkspaceActionError('The uploaded file is unavailable in this workspace.');
          }
        }
      }
    }
    const next = applyPilotWorkspaceAction(current.workspace, input.action);
    const record = await db.save(identity, workspaceId, version, operationId, next);
    workspaceJson(res, 200, { record });
  } catch (error) {
    if (error instanceof WorkspaceRequestError) workspaceJson(res, error.status, { error: error.message });
    else if (error instanceof WorkspaceConflict) workspaceJson(res, 409, { error: 'This workspace changed. Reload it to review and reapply your edit.' });
    else if (error instanceof WorkspaceAccessDenied) workspaceJson(res, 403, { error: 'Workspace access is unavailable.' });
    else if (error instanceof WorkspaceActionError) workspaceJson(res, 422, { error: error.message });
    else workspaceJson(res, 503, { error: 'The workspace is temporarily unavailable. Try again.' });
  }
}
