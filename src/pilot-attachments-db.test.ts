import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import type { PilotAttachmentMimeType } from './pilot-attachment-validation.ts';
import { createSupabasePilotAttachments, type PilotAttachmentObjectStore } from './pilot-attachments.ts';
import { createSupabasePilotWorkspaces, WorkspaceAccessDenied } from './pilot-workspaces.ts';
import type { Vendor } from '../frontend/src/types/vowly.ts';

const databaseUrl = process.env.VOWLY_DB_TEST_URL;

test('attachment metadata RLS and authorized lifecycle in local Postgres', {
  skip: databaseUrl ? false : 'Set VOWLY_DB_TEST_URL for this disposable database test.',
}, async (t) => {
  const local = new URL(databaseUrl!);
  assert.equal(local.hostname, '127.0.0.1', 'Use a disposable local database.');
  assert.equal(local.pathname, '/vowly_test', 'Use the disposable vowly_test database.');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  t.after(() => admin.end());
  const untouched = await admin.query("select to_regnamespace('auth') is null as empty");
  assert.equal(untouched.rows[0].empty, true, 'Use a fresh test database.');

  await admin.query(readFileSync(new URL('../supabase/tests/local-auth-fixture.sql', import.meta.url), 'utf8'));
  for (const migration of [
    '202611280001_pilot_tester_allowlist.sql',
    '202611290001_pilot_workspaces.sql',
    '202611290002_pilot_text_extraction.sql',
    '202611300001_pilot_attachments.sql',
  ]) {
    await admin.query(readFileSync(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  await admin.query(
    "create role vowly_attachment_test_login login password 'attachment-writer-test'; "
    + 'grant vowly_workspace_writer to vowly_attachment_test_login',
  );

  const users = ['owner-a', 'owner-b', 'revoked'].map((name) => ({
    userId: randomUUID(),
    accessToken: 'synthetic-token',
    email: `${name}@example.test`,
  }));
  for (const person of users) {
    await admin.query('insert into auth.users values ($1, $2, now(), $3)', [
      person.userId, person.email, { provider: 'google' },
    ]);
    await admin.query('insert into pilot_private.testers values ($1)', [person.email]);
  }
  const [ownerA, ownerB, revoked] = users;
  assert.ok(ownerA && ownerB && revoked);

  const writerUrl = new URL(local);
  writerUrl.username = 'vowly_attachment_test_login';
  writerUrl.password = 'attachment-writer-test';
  const workspaces = createSupabasePilotWorkspaces('https://supabase.example.test', 'sb_publishable_synthetic', writerUrl.href);
  const objects = new Map<string, { bytes: Buffer; mimeType: PilotAttachmentMimeType }>();
  let failPut = false;
  let failRemove = false;
  const objectStore: PilotAttachmentObjectStore = {
    async put(key, bytes, mimeType) {
      objects.set(key, { bytes, mimeType });
      if (failPut) throw new Error('Synthetic lost upload response');
    },
    async get(key) { return objects.get(key)?.bytes ?? null; },
    async remove(key) {
      if (failRemove) throw new Error('Synthetic Storage failure');
      objects.delete(key);
    },
  };
  const attachments = createSupabasePilotAttachments(
    writerUrl.href,
    objectStore,
    { async scan() { return { clean: true }; } },
  );

  const first = await workspaces.create(ownerA, { name: 'Wedding A', currency: 'CAD', displayName: 'Owner A' });
  const wsA = first.workspace.id;
  const wsB = (await workspaces.create(ownerB, { name: 'Wedding B', currency: 'CAD', displayName: 'Owner B' })).workspace.id;
  await admin.query("insert into public.pilot_workspace_memberships (workspace_id, user_id, role) values ($1, $2, 'partner')", [
    wsA, revoked.userId,
  ]);

  const bytes = Buffer.from('%PDF-1.4\nsynthetic');
  const created = await attachments.create(ownerA, wsA, {
    fileName: 'quote.pdf',
    mimeType: 'application/pdf',
    sizeBytes: bytes.length,
    sha256: 'a'.repeat(64),
    pageCount: 2,
  }, bytes);

  assert.equal(objects.has(`workspaces/${wsA}/${created.attachmentId}`), true);
  assert.equal((await attachments.get(ownerA, wsA, created.attachmentId))?.metadata.fileName, 'quote.pdf');
  assert.equal(await attachments.hasReady(ownerA, wsA, created.attachmentId), true);
  assert.equal(await attachments.hasReady(revoked, wsA, created.attachmentId), true);

  await assert.rejects(() => attachments.get(ownerB, wsA, created.attachmentId), WorkspaceAccessDenied);
  await assert.rejects(() => attachments.remove(ownerB, wsA, created.attachmentId), WorkspaceAccessDenied);
  await assert.rejects(() => attachments.get(ownerA, wsB, created.attachmentId), WorkspaceAccessDenied);
  assert.equal(await attachments.get(ownerA, wsA, randomUUID()), null);
  await assert.rejects(() => attachments.listUnlinked(ownerB, wsA), WorkspaceAccessDenied);
  assert.deepEqual((await attachments.listUnlinked(ownerA, wsA)).map((item) => item.attachmentId), [created.attachmentId]);

  const linked = { ...first.workspace, vendors: [{ quotes: [], draftQuote: { attachmentRef: created } }] as Vendor[] };
  const saved = await workspaces.save(ownerA, wsA, first.version, randomUUID(), linked);
  assert.deepEqual(await attachments.listUnlinked(ownerA, wsA), []);
  assert.equal(await attachments.remove(ownerA, wsA, created.attachmentId, true), 'linked');
  assert.ok(await attachments.get(ownerA, wsA, created.attachmentId));

  await admin.query('delete from pilot_private.testers where email = $1', [revoked.email]);
  await assert.rejects(() => attachments.hasReady(revoked, wsA, created.attachmentId), WorkspaceAccessDenied);

  const caller = await admin.connect();
  try {
    await caller.query('set role authenticated');
    await assert.rejects(caller.query('select * from pilot_private.workspace_attachments'), { code: '42501' });
  } finally {
    await caller.query('reset role');
    caller.release();
  }

  const discarded = await workspaces.save(ownerA, wsA, saved.version, randomUUID(), first.workspace);
  failRemove = true;
  await assert.rejects(() => attachments.remove(ownerA, wsA, created.attachmentId, true), /Synthetic Storage failure/);
  assert.equal(await attachments.getMetadata(ownerA, wsA, created.attachmentId), null);
  assert.deepEqual((await attachments.listUnlinked(ownerA, wsA)).map((item) => item.attachmentId), [created.attachmentId]);
  await assert.rejects(() => workspaces.save(ownerA, wsA, discarded.version, randomUUID(), linked));
  failRemove = false;
  assert.equal(await attachments.remove(ownerA, wsA, created.attachmentId, true), true);
  assert.equal(objects.size, 0);
  assert.equal(await attachments.get(ownerA, wsA, created.attachmentId), null);

  const metadata = { fileName: 'interrupted.pdf', mimeType: 'application/pdf' as const, sizeBytes: bytes.length, sha256: 'a'.repeat(64), pageCount: 2 };
  failPut = true;
  await assert.rejects(() => attachments.create(ownerA, wsA, metadata, bytes), /Synthetic lost upload response/);
  assert.equal(objects.size, 1);
  assert.deepEqual(await attachments.listUnlinked(ownerA, wsA), []);
  await admin.query("update pilot_private.workspace_attachments set created_at = now() - interval '2 minutes'");
  // A fresh client can recover the upload even though the browser never received a file ID.
  const restarted = createSupabasePilotAttachments(writerUrl.href, objectStore, null);
  const [unfinished] = await restarted.listUnlinked(ownerA, wsA);
  assert.equal(unfinished?.fileName, 'interrupted.pdf');
  assert.equal(await restarted.remove(ownerA, wsA, unfinished!.attachmentId, true), true);
  assert.equal(objects.size, 0);
});
