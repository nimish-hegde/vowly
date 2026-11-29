import { createPilotDatabasePool } from './pilot-database.ts';
import type { WorkspaceIdentity } from './pilot-workspaces.ts';

export type ExtractionReservation = 'reserved' | 'disabled' | 'limit' | 'duplicate' | 'denied';

export interface ExtractionLedger {
  status(identity: WorkspaceIdentity, workspaceId: string): Promise<boolean>;
  reserve(
    identity: WorkspaceIdentity, workspaceId: string, requestId: string,
    fingerprint: string, reservedMicros: number,
  ): Promise<ExtractionReservation>;
  settle(identity: WorkspaceIdentity, workspaceId: string, requestId: string, actualMicros: number): Promise<void>;
}

export function createExtractionLedger(databaseUrl: string): ExtractionLedger {
  const pool = createPilotDatabasePool(databaseUrl);

  async function query<T>(sql: string, values: unknown[], denied?: T): Promise<T> {
    try {
      const { rows } = await pool.query<{ result: T }>(sql, values);
      if (rows.length !== 1) throw new Error('Unexpected inference ledger result.');
      return rows[0].result;
    } catch (error) {
      if ((error as { code?: string }).code === '42501' && denied !== undefined) return denied;
      throw new Error('The inference ledger is temporarily unavailable.');
    }
  }

  return {
    status({ userId }, workspaceId) {
      return query<boolean>('select pilot_private.extraction_enabled($1, $2) as result', [userId, workspaceId], false);
    },
    reserve({ userId }, workspaceId, requestId, fingerprint, reservedMicros) {
      return query<ExtractionReservation>(
        'select pilot_private.reserve_extraction($1, $2, $3, $4, $5) as result',
        [userId, workspaceId, requestId, fingerprint, reservedMicros], 'denied',
      );
    },
    async settle({ userId }, workspaceId, requestId, actualMicros) {
      await query('select pilot_private.settle_extraction($1, $2, $3, $4) as result',
        [userId, workspaceId, requestId, actualMicros]);
    },
  };
}
