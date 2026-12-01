import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createPilotDatabasePool } from './pilot-database.ts';
import type {
  AttachmentScanner,
  PilotAttachmentMimeType,
  ValidatedPilotAttachment,
} from './pilot-attachment-validation.ts';
import { WorkspaceAccessDenied, type WorkspaceIdentity } from './pilot-workspaces.ts';

export interface PilotAttachmentMetadata {
  attachmentId: string;
  workspaceId: string;
  fileName: string;
  mimeType: PilotAttachmentMimeType;
  sizeBytes: number;
  sha256: string;
  pageCount: number | null;
}

export interface PilotAttachmentObjectStore {
  put(objectKey: string, bytes: Buffer, mimeType: PilotAttachmentMimeType): Promise<void>;
  get(objectKey: string): Promise<Buffer | null>;
  remove(objectKey: string): Promise<void>;
}

export interface PilotAttachments {
  scanner: AttachmentScanner;
  create(
    identity: WorkspaceIdentity,
    workspaceId: string,
    validated: ValidatedPilotAttachment,
    bytes: Buffer,
  ): Promise<PilotAttachmentMetadata>;
  get(
    identity: WorkspaceIdentity,
    workspaceId: string,
    attachmentId: string,
  ): Promise<{ metadata: PilotAttachmentMetadata; bytes: Buffer } | null>;
  getMetadata(
    identity: WorkspaceIdentity,
    workspaceId: string,
    attachmentId: string,
  ): Promise<PilotAttachmentMetadata | null>;
  hasReady(
    identity: WorkspaceIdentity,
    workspaceId: string,
    attachmentId: string,
  ): Promise<boolean>;
  remove(
    identity: WorkspaceIdentity,
    workspaceId: string,
    attachmentId: string,
  ): Promise<boolean>;
}

interface AttachmentRow {
  id: string;
  workspace_id: string;
  object_key: string;
  file_name: string;
  mime_type: PilotAttachmentMimeType;
  size_bytes: number;
  sha256: string;
  page_count: number | null;
}

function toMetadata(row: AttachmentRow): PilotAttachmentMetadata {
  return {
    attachmentId: row.id,
    workspaceId: row.workspace_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    pageCount: row.page_count,
  };
}

export function createSupabasePilotAttachmentObjectStore(
  supabaseUrl: string,
  serviceRoleKey: string,
  bucket = 'pilot-attachments',
): PilotAttachmentObjectStore {
  const client = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const deadline = AbortSignal.timeout(15_000);
        return fetch(input, {
          ...init,
          signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
        });
      },
    },
  });

  return {
    async put(objectKey, bytes, mimeType) {
      const { error } = await client.storage.from(bucket).upload(objectKey, bytes, {
        contentType: mimeType,
        upsert: false,
      });
      if (error) {
        throw new Error('Could not store the uploaded file.');
      }
    },
    async get(objectKey) {
      const { data, error } = await client.storage.from(bucket).download(objectKey);
      if (error || !data) {
        return null;
      }
      return Buffer.from(await data.arrayBuffer());
    },
    async remove(objectKey) {
      const { error } = await client.storage.from(bucket).remove([objectKey]);
      if (error && !/not found/i.test(error.message)) {
        throw new Error('Could not remove the stored file.');
      }
    },
  };
}

export function createSupabasePilotAttachments(
  databaseUrl: string,
  objectStore: PilotAttachmentObjectStore,
  scanner: AttachmentScanner,
): PilotAttachments {
  const pool = createPilotDatabasePool(databaseUrl);

  async function query<T extends Record<string, unknown>>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      const result = await pool.query<T>(sql, values);
      return result.rows;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42501') throw new WorkspaceAccessDenied('Workspace access denied.');
      throw new Error('Attachment operation could not be completed.');
    }
  }

  return {
    scanner,
    async create({ userId }, workspaceId, validated, bytes) {
      const attachmentId = randomUUID();
      const objectKey = `workspaces/${workspaceId}/${attachmentId}`;
      // Verify current membership in Postgres before writing bytes to Storage.
      await query('select id from pilot_private.get_workspace_attachment($1, $2, $3)', [
        userId,
        workspaceId,
        attachmentId,
      ]);
      await objectStore.put(objectKey, bytes, validated.mimeType);
      try {
        const rows = await query<AttachmentRow>(
          'select id, workspace_id, object_key, file_name, mime_type, size_bytes, sha256, page_count from pilot_private.create_workspace_attachment($1, $2, $3, $4, $5, $6, $7, $8, $9)',
          [
            userId,
            workspaceId,
            attachmentId,
            objectKey,
            validated.fileName,
            validated.mimeType,
            validated.sizeBytes,
            validated.sha256,
            validated.pageCount,
          ],
        );
        const row = rows[0];
        if (!row) throw new Error('Attachment metadata could not be saved.');
        return toMetadata(row);
      } catch (error) {
        await objectStore.remove(objectKey).catch(() => {});
        throw error;
      }
    },
    async get(identity, workspaceId, attachmentId) {
      const metadata = await this.getMetadata(identity, workspaceId, attachmentId);
      if (!metadata) return null;
      const objectKey = `workspaces/${metadata.workspaceId}/${metadata.attachmentId}`;
      const bytes = await objectStore.get(objectKey);
      if (!bytes) return null;
      return { metadata, bytes };
    },
    async getMetadata({ userId }, workspaceId, attachmentId) {
      const rows = await query<AttachmentRow>(
        'select id, workspace_id, object_key, file_name, mime_type, size_bytes, sha256, page_count from pilot_private.get_workspace_attachment($1, $2, $3)',
        [userId, workspaceId, attachmentId],
      );
      const row = rows[0];
      return row ? toMetadata(row) : null;
    },
    async hasReady(identity, workspaceId, attachmentId) {
      return (await this.getMetadata(identity, workspaceId, attachmentId)) !== null;
    },
    async remove({ userId }, workspaceId, attachmentId) {
      const rows = await query<{ object_key: string | null }>(
        'select pilot_private.begin_delete_workspace_attachment($1, $2, $3) as object_key',
        [userId, workspaceId, attachmentId],
      );
      const objectKey = rows[0]?.object_key;
      if (!objectKey) return false;
      await objectStore.remove(objectKey);
      await query('select pilot_private.complete_delete_workspace_attachment($1, $2, $3)', [
        userId,
        workspaceId,
        attachmentId,
      ]);
      return true;
    },
  };
}
