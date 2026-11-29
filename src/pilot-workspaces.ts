import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import type { WeddingWorkspace } from '../frontend/src/types/vowly.ts';

export interface WorkspaceRecord {
  workspace: WeddingWorkspace;
  version: number;
}

export interface WorkspaceIdentity {
  userId: string;
  accessToken: string;
}

export interface NewWorkspaceInput {
  name: string;
  currency: 'CAD' | 'USD';
  displayName: string;
}

export interface PilotWorkspaces {
  get(accessToken: string): Promise<WorkspaceRecord | null>;
  create(identity: WorkspaceIdentity, input: NewWorkspaceInput): Promise<WorkspaceRecord>;
  replay(identity: WorkspaceIdentity, workspaceId: string, operationId: string): Promise<WorkspaceRecord | null>;
  save(
    identity: WorkspaceIdentity,
    workspaceId: string,
    version: number,
    operationId: string,
    next: WeddingWorkspace,
  ): Promise<WorkspaceRecord>;
}

export class WorkspaceConflict extends Error {}
export class WorkspaceAccessDenied extends Error {}

interface WorkspaceRow {
  state: WeddingWorkspace;
  version: number;
}

export function createSupabasePilotWorkspaces(
  supabaseUrl: string,
  publishableKey: string,
  databaseUrl: string,
): PilotWorkspaces {
  let endpoint: URL;
  try {
    endpoint = new URL(databaseUrl);
  } catch {
    // URL errors can include the full credential-bearing input.
    throw new Error('Pilot workspace database connection is invalid.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(endpoint.protocol)
    || !endpoint.username || !endpoint.password || !endpoint.hostname
    || !endpoint.pathname.slice(1) || endpoint.hash
  ) {
    throw new Error('Pilot workspace database connection is invalid.');
  }
  const isLoopback = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname);
  const pool = new pg.Pool({
    host: endpoint.hostname.replace(/^\[|\]$/g, ''),
    port: endpoint.port ? Number(endpoint.port) : 5432,
    database: decodeURIComponent(endpoint.pathname.slice(1)),
    user: decodeURIComponent(endpoint.username),
    password: decodeURIComponent(endpoint.password),
    ssl: isLoopback ? undefined : { rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    query_timeout: 7_000,
    idleTimeoutMillis: 10_000,
    allowExitOnIdle: true,
  });
  // Idle connections may be closed by Postgres or the pooler. pg discards them.
  pool.on('error', () => {});

  async function run(sql: string, values: unknown[]): Promise<WorkspaceRecord | null> {
    try {
      const result = await pool.query<WorkspaceRow>(sql, values);
      const row = result.rows[0];
      return row ? { workspace: row.state, version: row.version } : null;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '40001') throw new WorkspaceConflict('The workspace changed.');
      if (code === '42501') throw new WorkspaceAccessDenied('Workspace access denied.');
      throw new Error('The workspace could not be saved.');
    }
  }

  return {
    async get(accessToken) {
      const caller = createClient(supabaseUrl, publishableKey, {
        accessToken: async () => accessToken,
        global: {
          fetch: (input, init) => {
            const deadline = AbortSignal.timeout(8_000);
            return fetch(input, {
              ...init,
              signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
            });
          },
        },
      });
      // This iteration opens the account's owned workspace. Partner access can
      // reuse the membership policy and add an explicit workspace selector.
      const { data, error } = await caller.from('pilot_workspaces')
        .select('state,version,pilot_workspace_memberships!inner(role)')
        .eq('pilot_workspace_memberships.role', 'owner')
        .maybeSingle<WorkspaceRow>();
      if (error) {
        if (error.code === '42501') throw new WorkspaceAccessDenied('Workspace access denied.');
        throw new Error('The workspace could not be loaded.');
      }
      return data ? { workspace: data.state, version: data.version } : null;
    },
    async create({ userId }, { name, currency, displayName }) {
      const created = await run(
        'select state, version from pilot_private.create_owner_workspace($1, $2, $3, $4)',
        [userId, name, currency, displayName],
      );
      if (!created) throw new Error('The workspace could not be created.');
      return created;
    },
    replay({ userId }, workspaceId, operationId) {
      return run(
        'select state, version from pilot_private.replay_workspace_operation($1, $2, $3)',
        [userId, workspaceId, operationId],
      );
    },
    async save({ userId }, workspaceId, version, operationId, next) {
      const saved = await run(
        'select state, version from pilot_private.save_workspace($1, $2, $3, $4, $5)',
        [userId, workspaceId, version, operationId, JSON.stringify(next)],
      );
      if (!saved) throw new Error('The workspace could not be saved.');
      return saved;
    },
  };
}
