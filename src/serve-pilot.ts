import { createSupabasePilotAuth } from './pilot-auth.ts';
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
// Production uploads stay disabled until a real malware scanner is wired and
// VOWLY_ATTACHMENT_SCANNER_VERIFIED=true is explicitly set.
const scanner = createFailClosedAttachmentScanner(process.env);
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const attachments = scanner && serviceRoleKey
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
