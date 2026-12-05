import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { createSupabasePilotAuth, type PilotAuth } from './pilot-auth.ts';
import { createPilotServer } from './pilot-server.ts';
import type { PilotWorkspaceOptions } from './pilot-workspace-http.ts';
import { WorkspaceConflict, type WorkspaceRecord } from './pilot-workspaces.ts';
import type { ExtractionReservation } from './pilot-extraction-ledger.ts';
import type { ExtractedQuote } from './types.ts';
import type { PilotAttachments } from './pilot-attachments.ts';
import { applyPilotWorkspaceAction } from './pilot-workspace-actions.ts';

const origin = 'https://pilot.example.test';
const supabase = 'https://supabase.example.test';

async function setup(t: TestContext, pilot?: PilotWorkspaceOptions) {
  let allowed = true;
  let unavailable = false;
  let signOutCalls = 0;
  const provider: PilotAuth = {
    async begin(callback) {
      assert.equal(callback, origin + '/auth/callback');
      return {
        url: supabase + '/auth/v1/authorize?provider=google',
        async exchange(code) {
          if (code === 'invalid') return null;
          return { accessToken: code, expiresAt: Date.now() + (code === 'expired' ? -1 : 60_000) };
        },
      };
    },
    async getIdentity(token) {
      if (unavailable) throw new Error('internal provider error');
      if (!allowed || !['synthetic-allowed', 'synthetic-other-owner'].includes(token)) return null;
      return {
        userId: token === 'synthetic-allowed' ? '00000000-0000-4000-8000-000000000001' : '00000000-0000-4000-8000-000000000002',
        displayName: 'Synthetic Tester',
      };
    },
    async signOut() { signOutCalls++; },
  };
  const server = createPilotServer(origin, supabase, provider, pilot).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((done) => { server.close(() => done()); }));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const request = (path: string, options?: RequestInit) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, { ...options, redirect: 'manual' });
  const login = () => request('/auth/login', { method: 'POST', headers: { Origin: origin } });
  const callback = (flow: string, code = 'synthetic-allowed') =>
    request('/auth/callback?code=' + code + '&next=https://outside.example.test', { headers: { Cookie: flow } });
  const flowCookie = async () => (await login()).headers.getSetCookie()[0]!.split(';')[0]!;
  const session = async (code?: string) => (await callback(await flowCookie(), code)).headers.getSetCookie()[1]!.split(';')[0]!;
  return {
    request, login, callback, flowCookie, session,
    removeTester: () => { allowed = false; },
    failProvider: () => { unavailable = true; },
    signOutCalls: () => signOutCalls,
  };
}

test('pilot sign-in uses the fixed destinations, one-use flow, and opaque secure cookies', async (t) => {
  const { request, login, callback } = await setup(t);
  const entry = await request('/');
  assert.match(await entry.text(), /Sign in with Google/);
  assert.equal(entry.headers.get('Cache-Control'), 'no-store');
  const start = await login();
  assert.equal(start.status, 303);
  assert.equal(start.headers.get('Location'), supabase + '/auth/v1/authorize?provider=google');
  const flow = start.headers.getSetCookie()[0]!;
  assert.match(flow, /^__Host-vowly-pilot-flow=[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=300$/);
  const reply = await callback(flow.split(';')[0]!);
  assert.equal(reply.status, 303);
  assert.equal(reply.headers.get('Location'), '/');
  const session = reply.headers.getSetCookie()[1]!;
  assert.match(session, /^__Host-vowly-pilot-session=[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/);
  assert.doesNotMatch(session, /synthetic-allowed/);
  const signedIn = await request('/', { headers: { Cookie: session.split(';')[0]! } });
  assert.match(await signedIn.text(), /signed in as an approved tester/);
  assert.equal((await callback(flow.split(';')[0]!)).status, 403);
});

test('pilot rejects unlisted, expired, invalid, and unbound callbacks', async (t) => {
  const { callback, flowCookie } = await setup(t);
  for (const code of ['synthetic-unlisted', 'expired', 'invalid']) {
    const response = await callback(await flowCookie(), code);
    assert.equal(response.status, 403);
    assert.equal(response.headers.getSetCookie().length, 1);
    assert.match(await response.text(), /href="\/">Return to sign-in/);
  }
  assert.equal((await callback('')).status, 403);
});

test('pilot rechecks access and fails closed when provider verification is unavailable', async (t) => {
  const { request, session, failProvider } = await setup(t);
  const headers = { Cookie: await session() };
  failProvider();
  const unavailable = await request('/', { headers });
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /internal provider error|signed in as/);
  // Restoring the provider is unnecessary to test allowlist removal in a fresh server.
  const revoked = await setup(t);
  const oldCookie = await revoked.session();
  revoked.removeTester();
  const denied = await revoked.request('/', { headers: { Cookie: oldCookie } });
  assert.match(await denied.text(), /Sign in with Google/);
  assert.match(denied.headers.getSetCookie()[0]!, /Max-Age=0/);
});

test('managed Auth adapter exchanges PKCE and checks a verified Google identity with a caller-scoped RPC', async (t) => {
  let verified = true;
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, supabase);
    paths.push(url.pathname);
    const user = {
      id: '7bf8bd2e-f1ab-4a39-b149-000000000001',
      email_confirmed_at: verified ? '2026-11-28T00:00:00Z' : null,
      app_metadata: { provider: 'google' },
    };
    if (url.pathname === '/auth/v1/token') {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.auth_code, 'synthetic-code');
      assert.ok(body.code_verifier.length > 32);
      return Response.json({
        access_token: 'synthetic-access', refresh_token: 'synthetic-refresh',
        provider_token: 'synthetic-provider', expires_in: 3600, user,
      });
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-access');
    if (url.pathname === '/auth/v1/user') return Response.json(user);
    if (url.pathname === '/rest/v1/rpc/can_use_pilot') return Response.json(true);
    if (url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 });
    assert.fail('Unexpected Supabase path');
  });
  const auth = createSupabasePilotAuth(supabase, 'sb_publishable_synthetic');
  const pending = await auth.begin(origin + '/auth/callback');
  const params = new URL(pending.url).searchParams;
  assert.equal(params.get('provider'), 'google');
  assert.equal(params.get('redirect_to'), origin + '/auth/callback');
  assert.equal(params.get('code_challenge_method'), 's256');
  const identity = await pending.exchange('synthetic-code');
  assert.ok(identity);
  assert.deepEqual(Object.keys(identity).sort(), ['accessToken', 'expiresAt']);
  assert.deepEqual(await auth.getIdentity(identity.accessToken), {
    userId: '7bf8bd2e-f1ab-4a39-b149-000000000001', displayName: 'Planner',
  });
  verified = false;
  assert.equal(await auth.getIdentity(identity.accessToken), null);
  await auth.signOut(identity.accessToken);
  assert.deepEqual(paths, ['/auth/v1/token', '/auth/v1/user', '/rest/v1/rpc/can_use_pilot', '/auth/v1/user', '/auth/v1/logout']);
});

test('pilot denies cross-origin auth writes and never routes demo or workspace requests', async (t) => {
  const { request, session, signOutCalls } = await setup(t);
  const Cookie = await session();
  assert.equal((await request('/auth/login', { method: 'POST' })).status, 403);
  assert.equal((await request('/auth/logout', { method: 'POST', headers: { Cookie, Origin: 'https://outside.example.test' } })).status, 403);
  for (const headers of [undefined, { Cookie }]) {
    for (const path of ['/api/state', '/api/health', '/index.html', '/private-data/telemetry.jsonl']) {
      assert.equal((await request(path, { headers })).status, 404);
    }
    for (const path of ['/api/extract', '/api/review/approve']) {
      assert.equal((await request(path, { method: 'POST', headers })).status, 404);
    }
  }
  const logout = await request('/auth/logout', { method: 'POST', headers: { Cookie, Origin: origin } });
  assert.equal(logout.status, 303);
  assert.equal(signOutCalls(), 1);
  assert.match(await (await request('/', { headers: { Cookie } })).text(), /Sign in with Google/);
});

test('workspace onboarding, authorized actions, save conflicts, replay and revocation use the pilot session', async (t) => {
  const workspaceId = '00000000-0000-4000-8000-000000000010';
  const operationId = '00000000-0000-4000-8000-000000000011';
  let saved: WorkspaceRecord | null = null;
  let writes = 0;
  const { request, session, callback, flowCookie, removeTester } = await setup(t, {
    assets: { page: '<title>Workspace app</title>', assets: new Map() },
    workspaces: {
      async get(token) { return token === 'synthetic-allowed' ? saved : null; },
      async create(_identity, input) {
        return saved ??= {
          version: 1,
          workspace: {
            id: workspaceId, name: input.name, currency: input.currency, coupleNames: input.displayName,
            isDemoWorkspace: false, location: '', dateRangeLabel: '', weddingStyle: '', budgetTarget: null,
            partners: [], events: [], vendors: [], manualExpenses: [], payments: [], tasks: [], activities: [],
          },
        };
      },
      async replay(_identity, _id, operation) { return operation === operationId ? saved : null; },
      async save(_identity, _id, version, _operation, workspace) {
        if (saved?.version !== version) throw new WorkspaceConflict();
        writes++;
        return saved = { version: version + 1, workspace };
      },
    },
  });
  const api = '/api/pilot/workspace';
  const guestEntry = await request('/workspace');
  assert.equal(guestEntry.headers.get('location'), '/');
  assert.equal((await request(api)).status, 401);
  const reply = await callback(await flowCookie());
  assert.equal(reply.headers.get('location'), '/workspace');
  const cookie = reply.headers.getSetCookie()[1]!.split(';')[0]!;
  const read = () => request(api, { headers: { Cookie: cookie } });
  const post = (path: string, body: unknown, authCookie = cookie, from = origin) => request(path, {
    method: 'POST', headers: { Cookie: authCookie, Origin: from, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.match(await (await request('/workspace', { headers: { Cookie: cookie } })).text(), /Workspace app/);
  assert.deepEqual(await (await read()).json(), {
    account: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Synthetic Tester' }, record: null,
  });
  const input = { name: 'Synthetic Wedding', currency: 'CAD' };
  assert.equal((await post(api, input)).status, 200);
  assert.equal((await post(api, input)).status, 200);
  const action = { workspaceId, version: 1, operationId, action: { type: 'updateWorkspaceMeta', args: [{ name: 'Saved wedding' }] } };
  const other = await session('synthetic-other-owner');
  assert.equal((await post(api + '/actions', action, other)).status, 403);
  assert.equal((await post(api + '/actions', action, cookie, 'https://outside.example.test')).status, 403);
  assert.equal((await post(api + '/actions', action)).status, 200);
  assert.equal((await post(api + '/actions', action)).status, 200);
  assert.equal(writes, 1);
  assert.equal((await post(api + '/actions', { ...action, operationId: '00000000-0000-4000-8000-000000000012' })).status, 409);
  assert.equal((await (await read()).json() as { record: WorkspaceRecord }).record.workspace.name, 'Saved wedding');
  for (const path of ['/api/extract', '/api/review/approve']) {
    assert.equal((await post(path, {})).status, 404);
  }
  removeTester();
  assert.equal((await read()).status, 401);
});

test('text inference uses current workspace access and a reservation before any stub dispatch', async (t) => {
  const workspaceId = randomUUID();
  const record = { version: 1, workspace: { id: workspaceId } } as WorkspaceRecord;
  const quote = {
    vendorName: 'Synthetic Catering', category: 'catering', currency: 'CAD', lineItems: [], openQuestions: [],
  } as ExtractedQuote;
  const reservations = new Set<string>();
  const charges: number[] = [];
  let reserveState: ExtractionReservation = 'reserved';
  let enabled = true;
  let fail = false;
  let noQuote = false;
  let calls = 0;
  const { request, session, removeTester } = await setup(t, {
    assets: { page: '', assets: new Map() },
    workspaces: {
      async get(token) { return token === 'synthetic-allowed' ? record : null; },
      async create() { assert.fail('Extraction cannot create workspaces'); },
      async replay() { assert.fail('Extraction cannot write workspaces'); },
      async save() { assert.fail('Extraction cannot save an approval, quote or workspace'); },
    },
    extraction: {
      provider: {
        disclosure: 'Synthetic disclosure',
        reservationMicros: 600_000,
        async extract(text) {
          calls++;
          assert.equal(text, '  Synthetic catering quote  ');
          if (fail) throw new Error('Sensitive provider exception');
          if (noQuote) return { quote: null, actualMicros: null };
          return { quote, actualMicros: 120, sourceWarnings: ['Synthetic warning'] };
        },
      },
      ledger: {
        async status() { return enabled; },
        async reserve(_identity, _workspace, operation, fingerprint, amount) {
          assert.equal(fingerprint.length, 64);
          assert.equal(amount, 600_000);
          if (!enabled) return 'disabled';
          if (reserveState !== 'reserved') return reserveState;
          if (reservations.has(operation)) return 'duplicate';
          reservations.add(operation);
          return 'reserved';
        },
        async settle(_identity, _workspace, _operation, amount) { charges.push(amount); },
      },
    },
  });
  const path = '/api/pilot/extraction';
  const cookie = await session();
  const outsider = await session('synthetic-other-owner');
  const text = '  Synthetic catering quote  ';
  const body = { workspaceId, requestId: randomUUID(), text, consent: true };
  const post = (value: unknown, authCookie = cookie, from = origin) => request(path, {
    method: 'POST', body: JSON.stringify(value),
    headers: { Origin: from, Cookie: authCookie, 'Content-Type': 'application/json' },
  });
  const status = () => request(path + '?workspaceId=' + workspaceId, { headers: { Cookie: cookie } });
  assert.deepEqual(await (await status()).json(), { enabled: true, disclosure: 'Synthetic disclosure', supportsAttachments: false });
  assert.equal((await post(body, '')).status, 401);
  assert.equal((await post(body, outsider)).status, 403);
  assert.equal((await post(body, cookie, 'https://outside.example.test')).status, 403);
  assert.equal((await post({ ...body, attachments: [] })).status, 422);
  assert.equal((await post({ ...body, consent: false })).status, 422);
  assert.equal((await post({ ...body, text: 'é'.repeat(4097) })).status, 422);
  enabled = false;
  assert.deepEqual(await (await status()).json(), { enabled: false });
  assert.equal((await post(body)).status, 503);
  enabled = true;
  reserveState = 'limit';
  assert.equal((await post(body)).status, 429);
  assert.equal(calls, 0);

  reserveState = 'reserved';
  const pair = await Promise.all([post(body), post(body)]);
  assert.deepEqual(pair.map((res) => res.status).sort(), [200, 409]);
  assert.deepEqual(await pair.find((res) => res.ok)?.json(), { quote, sourceWarnings: ['Synthetic warning'] });
  assert.deepEqual(charges, [120]);
  fail = true;
  const uncertain = { ...body, requestId: randomUUID() };
  const failed = await post(uncertain);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /Sensitive provider exception/);
  assert.equal((await post(uncertain)).status, 409);
  assert.deepEqual(charges, [120]);
  fail = false;
  noQuote = true;
  const terminal = { ...body, requestId: randomUUID() };
  const terminalFailure = await post(terminal);
  assert.equal(terminalFailure.status, 502);
  assert.equal((await terminalFailure.json() as { failedRequestId: string }).failedRequestId, terminal.requestId);
  assert.equal((await post(terminal)).status, 409);
  assert.deepEqual(charges, [120]);
  noQuote = false;
  assert.equal((await post({ ...terminal, requestId: randomUUID() })).status, 200);
  assert.deepEqual(charges, [120, 120]);
  removeTester();
  assert.equal((await post(body)).status, 401);
  assert.equal(calls, 4);
});

test('pilot multimodal extraction checks private bytes, deduplicates dispatch and permits a proven safe retry', async (t) => {
  const workspaceId = randomUUID();
  const record = { version: 1, workspace: { id: workspaceId } } as WorkspaceRecord;
  const stored = new Map();
  const reserved = new Map<string, string>();
  const charges: number[] = [];
  let calls = 0;
  let ready = true;
  let shouldTimeout = false;
  const quote = { vendorName: 'Synthetic Venue', lineItems: [{ sourceExcerpt: 'Rental $400', pageReference: 'Page 1' }] } as ExtractedQuote;
  const { request, session } = await setup(t, {
    assets: { page: '', assets: new Map() },
    workspaces: {
      async get(token) { return token === 'synthetic-allowed' ? record : null; },
      async create() { assert.fail('Extraction cannot create a workspace'); },
      async replay() { assert.fail('Extraction cannot change workspace state'); },
      async save() { assert.fail('Extraction cannot save a quote'); },
    },
    attachments: {
      scanner: null,
      async get(_identity, _workspaceId, id) { return stored.get(id) ?? null; },
      async getMetadata(_identity, _workspaceId, id) { return stored.get(id)?.metadata ?? null; },
      async hasReady(_identity, _workspaceId, id) { return ready && stored.has(id); },
      async listUnlinked() { return []; },
      async create() { assert.fail('Extraction must not store files'); },
      async remove() { assert.fail('Extraction must not remove files'); },
    },
    extraction: {
      provider: {
        disclosure: 'Synthetic file and text disclosure',
        supportsAttachments: true,
        reservationMicros: 526_255,
        async extract(text, allowDispatch, attachment) {
          if (!await allowDispatch?.()) return { quote: null, actualMicros: null, notDispatched: true };
          assert.equal(attachment?.bytes.toString(), attachment?.metadata.mimeType);
          assert.ok(text === '' || text === 'Vendor note');
          calls++;
          return shouldTimeout ? { quote: null, actualMicros: null } : { quote, actualMicros: 200 };
        },
      },
      ledger: {
        async status() { return true; },
        async reserve(_identity, _workspace, id, fingerprint, charge) {
          assert.equal(charge, 526_255);
          if (reserved.has(id)) return reserved.get(id) === fingerprint ? 'duplicate' : 'denied';
          reserved.set(id, fingerprint);
          return 'reserved';
        },
        async settle(_identity, _workspace, _id, amount) { charges.push(amount); },
      },
    },
  });
  const cookie = await session();
  const outsider = await session('synthetic-other-owner');
  const post = (input: object, authCookie = cookie) => request('/api/pilot/extraction', {
    method: 'POST', body: JSON.stringify(input),
    headers: { Cookie: authCookie, Origin: origin, 'Content-Type': 'application/json' },
  });
  for (const [mimeType, text] of [
    ['image/png', ''], ['image/jpeg', ''], ['application/pdf', ''], ['application/pdf', 'Vendor note'],
  ]) {
    const id = randomUUID();
    const bytes = Buffer.from(mimeType);
    stored.set(id, { bytes, metadata: { attachmentId: id, workspaceId, mimeType, sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') } });
    const input = { workspaceId, requestId: randomUUID(), text, attachmentId: id, consent: true };
    assert.equal((await post(input, outsider)).status, 403);
    assert.equal((await post({ ...input, consent: false })).status, 422);
    const responses = await Promise.all([post(input), post(input)]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
    const result = await responses.find((response) => response.ok)?.json() as { quote: ExtractedQuote; sourceWarnings: string[] };
    assert.equal(result.quote.lineItems[0]?.pageReference, 'Page 1');
    assert.match(result.sourceWarnings[0]!, /original document before approving/);
    assert.equal((await post({ ...input, text: 'Different text' })).status, 403);
  }
  const id = stored.keys().next().value;
  const input = { workspaceId, requestId: randomUUID(), text: '', attachmentId: id, consent: true };
  assert.equal((await post({ ...input, attachmentId: randomUUID() })).status, 422);
  ready = false;
  const stopped = await post(input);
  assert.equal(stopped.status, 503);
  assert.equal((await stopped.json() as { retrySafe?: boolean }).retrySafe, true);
  assert.equal(calls, 4);
  ready = true;
  assert.equal((await post(input)).status, 409);
  assert.equal((await post({ ...input, requestId: randomUUID() })).status, 200);
  shouldTimeout = true;
  const uncertain = { ...input, requestId: randomUUID() };
  assert.equal((await post(uncertain)).status, 502);
  assert.equal((await post(uncertain)).status, 409);
  assert.equal(calls, 6);
  assert.deepEqual(charges, [200, 200, 200, 200, 0, 200]);
});

test('pilot attachment uploads default to disabled and enforce workspace isolation, security headers, and cleanup', async (t) => {
  const wsA = randomUUID();
  const wsB = randomUUID();
  const ownerA = '00000000-0000-4000-8000-000000000001';
  const validPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const validPdf = Buffer.from(
    await (await (await import('pdf-lib')).PDFDocument.create().then((d) => { d.addPage([100, 100]); return d.save(); })),
  );

  // 1. Disabled-by-default check when attachments service is omitted
  const disabledSetup = await setup(t, {
    assets: { page: '', assets: new Map() },
    workspaces: {
      async get(token) {
        return { version: 1, workspace: { id: token === 'synthetic-allowed' ? wsA : wsB } } as WorkspaceRecord;
      },
      async create() { throw new Error('unused'); },
      async replay() { return null; },
      async save() { throw new Error('unused'); },
    },
  });
  const disabledCookie = await disabledSetup.session();
  const disabledStatus = await disabledSetup.request(`/api/pilot/attachments/status?workspaceId=${wsA}`, {
    headers: { Cookie: disabledCookie },
  });
  assert.equal((await disabledStatus.json() as { enabled: boolean }).enabled, false);
  const disabledUpload = await disabledSetup.request('/api/pilot/attachments', {
    method: 'POST',
    headers: { Cookie: disabledCookie, Origin: origin },
  });
  assert.equal(disabledUpload.status, 503);

  let scannerClean = true;
  // 2. Enabled synthetic storage + workspace isolation check
  const store = new Map<string, { meta: Awaited<ReturnType<PilotAttachments['create']>>; bytes: Buffer }>();
  const records = new Map<string, WorkspaceRecord>([
    ['synthetic-allowed', {
      version: 1,
      workspace: {
        id: wsA, name: 'A', coupleNames: 'A', location: '', dateRangeLabel: '', weddingStyle: '',
        currency: 'CAD', budgetTarget: null, isDemoWorkspace: false, partners: [], events: [],
        vendors: [], manualExpenses: [], payments: [], tasks: [], activities: [],
      },
    }],
    ['synthetic-other-owner', {
      version: 1,
      workspace: {
        id: wsB, name: 'B', coupleNames: 'B', location: '', dateRangeLabel: '', weddingStyle: '',
        currency: 'CAD', budgetTarget: null, isDemoWorkspace: false, partners: [], events: [],
        vendors: [], manualExpenses: [], payments: [], tasks: [], activities: [],
      },
    }],
  ]);
  const attachments: PilotAttachments = {
    scanner: { async scan() { return { clean: scannerClean }; } },
    async create(identity, workspaceId, validated, bytes) {
      assert.equal(identity.userId, ownerA);
      const attachmentId = randomUUID();
      const meta = {
        attachmentId,
        workspaceId,
        fileName: validated.fileName,
        mimeType: validated.mimeType,
        sizeBytes: validated.sizeBytes,
        sha256: validated.sha256,
        pageCount: validated.pageCount,
      };
      store.set(attachmentId, { meta, bytes });
      return meta;
    },
    async get(identity, workspaceId, attachmentId) {
      const entry = store.get(attachmentId);
      if (!entry || entry.meta.workspaceId !== workspaceId || identity.userId !== ownerA) return null;
      return { metadata: entry.meta, bytes: entry.bytes };
    },
    async getMetadata(identity, workspaceId, attachmentId) {
      const entry = store.get(attachmentId);
      if (!entry || entry.meta.workspaceId !== workspaceId || identity.userId !== ownerA) return null;
      return entry.meta;
    },
    async hasReady(identity, workspaceId, attachmentId) {
      return Boolean(await this.getMetadata(identity, workspaceId, attachmentId));
    },
    async listUnlinked(identity, workspaceId) {
      if (identity.userId !== ownerA) return [];
      const vendors = records.get('synthetic-allowed')?.workspace.vendors ?? [];
      const linked = new Set(vendors.flatMap((vendor) => [vendor.draftQuote, ...vendor.quotes]
        .flatMap((quote) => quote?.attachmentRef ? [quote.attachmentRef.attachmentId] : [])));
      return Array.from(store.values()).map(({ meta }) => meta)
        .filter((meta) => meta.workspaceId === workspaceId && !linked.has(meta.attachmentId));
    },
    async remove(identity, workspaceId, attachmentId, unlinkedOnly) {
      const entry = store.get(attachmentId);
      if (!entry || entry.meta.workspaceId !== workspaceId || identity.userId !== ownerA) return false;
      if (unlinkedOnly && !(await this.listUnlinked(identity, workspaceId)).some((meta) => meta.attachmentId === attachmentId)) {
        return 'linked';
      }
      store.delete(attachmentId);
      return true;
    },
  };

  const enabledSetup = await setup(t, {
    assets: { page: '', assets: new Map() },
    workspaces: {
      async get(token) { return records.get(token) ?? null; },
      async create() { throw new Error('unused'); },
      async replay() { return null; },
      async save(identity, _workspaceId, version, _operationId, next) {
        const key = identity.userId === ownerA ? 'synthetic-allowed' : 'synthetic-other-owner';
        const updated = { version: version + 1, workspace: next };
        records.set(key, updated);
        return updated;
      },
    },
    attachments,
  });

  const cookieA = await enabledSetup.session('synthetic-allowed');
  const cookieB = await enabledSetup.session('synthetic-other-owner');

  const uploadFile = async (cookie: string, workspaceId: string, bytes: Buffer, name: string, mime: string, from = origin) => {
    const form = new FormData();
    form.append('workspaceId', workspaceId);
    form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), name);
    return enabledSetup.request('/api/pilot/attachments', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: from },
      body: form,
    });
  };

  assert.equal((await uploadFile('', wsA, validPng, 'quote.png', 'image/png')).status, 401);
  assert.equal((await uploadFile(cookieA, wsA, validPng, 'quote.png', 'image/png', 'https://evil.example.test')).status, 403);
  assert.equal((await uploadFile(cookieB, wsA, validPng, 'quote.png', 'image/png')).status, 403);

  scannerClean = false;
  assert.equal((await uploadFile(cookieA, wsA, validPng, 'blocked.png', 'image/png')).status, 422);
  assert.equal(store.size, 0);
  scannerClean = true;

  const pngRes = await uploadFile(cookieA, wsA, validPng, 'quote.png', 'image/png');
  assert.equal(pngRes.status, 201);
  const { attachment: pngMeta } = await pngRes.json() as { attachment: { attachmentId: string; fileName: string; mimeType: string; sizeBytes: number } };

  const pdfRes = await uploadFile(cookieA, wsA, validPdf, 'brochure.pdf', 'application/pdf');
  assert.equal(pdfRes.status, 201);
  const { attachment: pdfMeta } = await pdfRes.json() as { attachment: { attachmentId: string; fileName: string; mimeType: string; sizeBytes: number } };

  // Authorized retrieval headers & cross-workspace denial
  const pngGet = await enabledSetup.request(`/api/pilot/attachments/${pngMeta.attachmentId}?workspaceId=${wsA}`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(pngGet.status, 200);
  assert.equal(pngGet.headers.get('cache-control'), 'no-store');
  assert.equal(pngGet.headers.get('x-content-type-options'), 'nosniff');
  assert.match(pngGet.headers.get('content-disposition') ?? '', /^inline;/);

  const pdfGet = await enabledSetup.request(`/api/pilot/attachments/${pdfMeta.attachmentId}?workspaceId=${wsA}`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(pdfGet.status, 200);
  assert.match(pdfGet.headers.get('content-disposition') ?? '', /^attachment;/);

  // Unicode filenames (non-Latin-1) must encode safely via RFC 5987 without ERR_INVALID_CHAR / 503
  const unicodePdfRes = await uploadFile(cookieA, wsA, validPdf, '报价.pdf', 'application/pdf');
  assert.equal(unicodePdfRes.status, 201);
  const { attachment: unicodePdfMeta } = await unicodePdfRes.json() as { attachment: { attachmentId: string; fileName: string } };
  assert.equal(unicodePdfMeta.fileName, '报价.pdf');
  const unicodePdfGet = await enabledSetup.request(`/api/pilot/attachments/${unicodePdfMeta.attachmentId}?workspaceId=${wsA}`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(unicodePdfGet.status, 200);
  const unicodeDisposition = unicodePdfGet.headers.get('content-disposition') ?? '';
  assert.match(unicodeDisposition, /^attachment; filename="quote\.pdf"; filename\*=UTF-8''%E6%8A%A5%E4%BB%B7\.pdf$/);
  assert.deepEqual(Buffer.from(await unicodePdfGet.arrayBuffer()), validPdf);

  assert.equal(
    (await enabledSetup.request(`/api/pilot/attachments/${pngMeta.attachmentId}?workspaceId=${wsA}`, { headers: { Cookie: cookieB } })).status,
    403,
  );
  assert.equal(
    (await enabledSetup.request(`/api/pilot/attachments/${pngMeta.attachmentId}?workspaceId=${wsB}`, { headers: { Cookie: cookieB } })).status,
    404,
  );

  // Reject spoofed attachmentRef metadata on quote approval
  const baseQuote = {
    id: 'q-1', title: 'Manual quote', approvalState: 'draft', quoteKind: 'personalized',
    receivedDate: '2026-11-30', sourceType: 'pdf', sourceChannel: 'Uploaded PDF Quote',
    sourceText: '', manualEntry: true, currency: 'CAD', currencySource: 'user_confirmed',
    taxHandling: 'included',
    lineItems: [{ id: 'li-1', label: 'Venue', pricingModel: 'flat', unitPrice: 500 }],
    addOns: [], unconfirmedFees: [], conflicts: [], inclusions: [], paymentTermsSummary: '',
    clarificationQuestions: [], evidenceSpans: [],
  };
  const vendorDetails = {
    name: 'Venue A', category: 'venue', eventIds: [], location: '', contactName: '',
    contactEmail: '', contactPhone: '', status: 'Quoted', isPreferred: true, notes: '',
  };
  const postAction = (action: unknown, authCookie = cookieA) => enabledSetup.request('/api/pilot/workspace/actions', {
    method: 'POST',
    headers: { Cookie: authCookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      workspaceId: authCookie === cookieA ? wsA : wsB,
      version: records.get(authCookie === cookieA ? 'synthetic-allowed' : 'synthetic-other-owner')!.version,
      operationId: randomUUID(),
      action,
    }),
  });
  const spoofedRes = await postAction({
    type: 'approveQuote',
    args: [null, vendorDetails, { ...baseQuote, attachmentRef: { ...pdfMeta, sizeBytes: 999999 } }, null, 'ven-1'],
  });
  assert.equal(spoofedRes.status, 422);

  // User B cannot attach User A's attachmentId
  const crossWsLink = await postAction({
    type: 'approveQuote',
    args: [null, vendorDetails, { ...baseQuote, attachmentRef: pdfMeta }, null, 'ven-b'],
  }, cookieB);
  assert.equal(crossWsLink.status, 422);

  // Valid attachment link succeeds, and deletion removes Storage object cleanly
  const okLink = await postAction({
    type: 'approveQuote',
    args: [null, vendorDetails, { ...baseQuote, attachmentRef: pdfMeta }, null, 'ven-1'],
  });
  assert.equal(okLink.status, 200);

  const recovery = async () => {
    const response = await enabledSetup.request(`/api/pilot/attachments/status?workspaceId=${wsA}`, {
      headers: { Cookie: cookieA },
    });
    const status = await response.json() as { unlinkedAttachments: { attachmentId: string }[] };
    return status.unlinkedAttachments.map((file) => file.attachmentId);
  };
  const cleanUnlinked = (id: string) => enabledSetup.request(
    `/api/pilot/attachments/${id}?workspaceId=${wsA}&unlinkedOnly=true`, {
      method: 'DELETE', headers: { Cookie: cookieA, Origin: origin },
    },
  );
  assert.deepEqual(await (await cleanUnlinked(pdfMeta.attachmentId)).json(), { deleted: false, linked: true });
  assert.ok(!(await recovery()).includes(pdfMeta.attachmentId));

  const amendment = {
    ...baseQuote, id: 'q-amendment', attachmentRef: pdfMeta,
    lineItems: [{ ...baseQuote.lineItems[0], unitPrice: 600 }],
    revisionDraft: { baselineQuoteId: 'q-1', mode: 'partial' },
  };
  assert.equal((await postAction({ type: 'approveQuote', args: ['ven-1', vendorDetails, amendment] })).status, 200);
  for (const saveFirst of [false, true]) {
    const upload = await uploadFile(cookieA, wsA, validPdf, 'same-terms.pdf', 'application/pdf');
    const { attachment } = await upload.json() as { attachment: typeof pdfMeta };
    const revision = {
      ...amendment, id: randomUUID(), attachmentRef: attachment,
    };
    if (saveFirst) {
      assert.equal((await postAction({ type: 'saveDraftQuote', args: ['ven-1', vendorDetails, revision] })).status, 200);
      assert.deepEqual(await (await cleanUnlinked(attachment.attachmentId)).json(), { deleted: false, linked: true });
    }
    assert.equal((await postAction({ type: 'approveQuote', args: ['ven-1', vendorDetails, revision] })).status, 200);
    const vendor = records.get('synthetic-allowed')!.workspace.vendors[0]!;
    assert.equal(vendor.quotes.length, 2);
    assert.equal(vendor.draftQuote, undefined);
    assert.ok((await recovery()).includes(attachment.attachmentId));
    assert.deepEqual(await (await cleanUnlinked(attachment.attachmentId)).json(), { deleted: true });
    assert.ok(!store.has(attachment.attachmentId));
    assert.ok(store.has(pdfMeta.attachmentId));
  }

  // User B cannot delete User A's attachment; User A can delete and unlink
  assert.equal(
    (await enabledSetup.request(`/api/pilot/attachments/${pdfMeta.attachmentId}?workspaceId=${wsA}`, {
      method: 'DELETE',
      headers: { Cookie: cookieB, Origin: origin },
    })).status,
    403,
  );
  const unlinkRes = await postAction({
    type: 'removeQuoteAttachment',
    args: ['ven-1', 'q-1', pdfMeta.attachmentId],
  });
  assert.equal(unlinkRes.status, 200);
  const delRes = await enabledSetup.request(`/api/pilot/attachments/${pdfMeta.attachmentId}?workspaceId=${wsA}`, {
    method: 'DELETE',
    headers: { Cookie: cookieA, Origin: origin },
  });
  assert.equal(delRes.status, 200);
  assert.equal(
    (await enabledSetup.request(`/api/pilot/attachments/${pdfMeta.attachmentId}?workspaceId=${wsA}`, {
      headers: { Cookie: cookieA },
    })).status,
    404,
  );
  // Sanity check financial math survived unlinking
  const finalWs = records.get('synthetic-allowed')!.workspace;
  assert.equal(finalWs.vendors[0]?.quotes[0]?.lineItems[0]?.unitPrice, 500);
  assert.equal(finalWs.vendors[0]?.quotes[0]?.attachmentRef, undefined);
  void applyPilotWorkspaceAction;
});
