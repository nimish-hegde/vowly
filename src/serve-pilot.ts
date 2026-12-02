import { createSupabasePilotAuth } from './pilot-auth.ts';
import { createClamdScanner, waitForClamdReady } from './pilot-clamd-scanner.ts';
import { createFailClosedAttachmentScanner } from './pilot-attachment-validation.ts';
import { createSupabasePilotAttachmentObjectStore, createSupabasePilotAttachments } from './pilot-attachments.ts';
import { createPilotServer } from './pilot-server.ts';
import { createExtractionLedger } from './pilot-extraction-ledger.ts';
import { createPilotExtractionProvider } from './pilot-extraction-provider.ts';
import { loadPilotAssets } from './pilot-workspace-http.ts';
import { createSupabasePilotWorkspaces } from './pilot-workspaces.ts';

function httpsOrigin(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (value === url.origin || value === `${url.origin}/`)
      ? url.origin : null;
  } catch {
    return null;
  }
}

const origin = httpsOrigin(process.env.VOWLY_PILOT_ORIGIN);
const supabase = httpsOrigin(process.env.SUPABASE_URL);
const key = process.env.SUPABASE_PUBLISHABLE_KEY;
const database = process.env.VOWLY_WORKSPACE_DATABASE_URL;
if (!origin || !supabase || !key?.startsWith('sb_publishable_') || !database) {
  throw new Error('Pilot requires HTTPS origins, a Supabase publishable key, and the restricted workspace database connection.');
}

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const workspaces = createSupabasePilotWorkspaces(supabase, key, database);
const assets = loadPilotAssets(process.env.VOWLY_PILOT_ASSETS ?? 'frontend/dist');
const provider = createPilotExtractionProvider();
const extraction = provider ? { provider, ledger: createExtractionLedger(database) } : undefined;
const scanner = createFailClosedAttachmentScanner(
  process.env,
  createClamdScanner(3310, 15_000, 3_000, ({ reason }) => {
    console.warn(`Vowly attachment scan failed closed (${reason}).`);
  }),
);
if (scanner) {
  const readiness = await waitForClamdReady({
    port: 3310,
    deadlineMs: 60_000,
    attemptTimeoutMs: 2_000,
    pollIntervalMs: 500,
  });
  if (readiness.ready) {
    console.log(`Vowly attachment scanner ready after ${readiness.attempts} probe(s) (${readiness.elapsedMs}ms).`);
  } else {
    console.warn(
      `Vowly attachment scanner unavailable after ${readiness.elapsedMs}ms (${readiness.lastFailureReason ?? 'scan_timeout'}); starting degraded with uploads failing closed until scanner recovers.`,
    );
  }
}
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const attachments = serviceRoleKey
  ? createSupabasePilotAttachments(
      database,
      createSupabasePilotAttachmentObjectStore(supabase, serviceRoleKey),
      scanner,
    )
  : undefined;
createPilotServer(origin, supabase, createSupabasePilotAuth(supabase, key), {
  workspaces, assets, extraction, attachments,
}).listen(port, host, () => {
  console.log('Vowly private pilot listening behind HTTPS ingress.');
});
