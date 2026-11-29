import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import { createExtractionLedger } from './pilot-extraction-ledger.ts';
import { createSupabasePilotWorkspaces } from './pilot-workspaces.ts';

const databaseUrl = process.env.VOWLY_EXTRACTION_DB_TEST_URL;
const fingerprint = 'a'.repeat(64);

test('pilot extraction quotas and kill switch are durable in PostgreSQL', {
  skip: databaseUrl ? false : 'Set VOWLY_EXTRACTION_DB_TEST_URL for the disposable PostgreSQL test.',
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
  ]) {
    await admin.query(readFileSync(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  await admin.query(
    "create role vowly_ledger_test_login login password 'ledger-writer-test'; "
    + 'grant vowly_workspace_writer to vowly_ledger_test_login',
  );
  local.username = 'vowly_ledger_test_login';
  local.password = 'ledger-writer-test';
  const writer = new pg.Pool({ connectionString: local.href });
  t.after(() => writer.end());
  const workspaces = createSupabasePilotWorkspaces('https://supabase.example.test', 'sb_publishable_synthetic', local.href);
  const users = ['owner-a', 'owner-b', 'partner', 'unapproved'].map((name) => ({
    userId: randomUUID(), email: `${name}@example.test`, accessToken: 'synthetic',
  }));
  const [alice, bob, partner, unapproved] = users;
  for (const person of users) {
    await admin.query('insert into auth.users values ($1, $2, now(), $3)', [person.userId, person.email, { provider: 'google' }]);
    if (person !== unapproved) await admin.query('insert into pilot_private.testers values ($1)', [person.email]);
  }
  const a = (await workspaces.create(alice, { name: 'A', displayName: 'A', currency: 'CAD' })).workspace.id;
  const b = (await workspaces.create(bob, { name: 'B', displayName: 'B', currency: 'CAD' })).workspace.id;
  await admin.query("insert into public.pilot_workspace_memberships values ($1, $2, 'partner'), ($3, $2, 'partner')", [
    a, partner.userId, b,
  ]);
  const ledger = createExtractionLedger(local.href);
  const count = async () => Number((await admin.query('select count(*) from pilot_private.extraction_attempts')).rows[0].count);
  const switchEnabled = (enabled: boolean) => admin.query('update pilot_private.extraction_settings set enabled = $1 where id', [enabled]);
  const resetAttempts = () => admin.query('truncate pilot_private.extraction_attempts');

  await t.test('defaults to disabled and authorizes only approved current members', async () => {
    assert.equal(await ledger.status(alice, a), false);
    assert.equal(await ledger.reserve(alice, a, randomUUID(), fingerprint, 1), 'disabled');
    await switchEnabled(true);
    assert.equal(await ledger.status(alice, a), true);
    assert.equal(await ledger.status(bob, a), false);
    assert.equal(await ledger.reserve(bob, a, randomUUID(), fingerprint, 1), 'denied');
    assert.equal(await ledger.reserve(unapproved, a, randomUUID(), fingerprint, 1), 'denied');
    assert.equal(await count(), 0);
    await assert.rejects(writer.query('update pilot_private.extraction_settings set enabled = true'), { code: '42501' });
    await assert.rejects(writer.query('select * from pilot_private.extraction_attempts'), { code: '42501' });
    const caller = await admin.connect();
    try {
      await caller.query('set role authenticated');
      await assert.rejects(caller.query('select pilot_private.extraction_enabled($1, $2)', [alice.userId, a]), { code: '42501' });
    } finally {
      await caller.query('reset role');
      caller.release();
    }
  });

  await t.test('concurrent reservations, a new connection, and unknown usage share the same hard cap', async () => {
    const burst = [{ person: alice, workspace: a, request: randomUUID() }, { person: bob, workspace: b, request: randomUUID() }];
    const results = await Promise.all(burst.map(({ person, workspace, request }) =>
      ledger.reserve(person, workspace, request, fingerprint, 3_100_000)));
    assert.deepEqual(results.sort(), ['limit', 'reserved']);
    const saved = (await admin.query('select request_id from pilot_private.extraction_attempts')).rows[0];
    const winner = burst.find(({ request }) => request === saved.request_id)!;
    const restarted = createExtractionLedger(local.href);
    assert.equal(await restarted.reserve(winner.person, winner.workspace, winner.request, fingerprint, 3_100_000), 'duplicate');
    assert.equal(await restarted.reserve(winner.person, winner.workspace, winner.request, 'b'.repeat(64), 3_100_000), 'denied');
    const exactCap = randomUUID();
    assert.equal(await restarted.reserve(alice, a, exactCap, fingerprint, 1_900_000), 'reserved');
    assert.equal(await ledger.reserve(bob, b, randomUUID(), fingerprint, 1), 'limit');
    await restarted.settle(alice, a, exactCap, 1_000_000);
    assert.equal(await ledger.reserve(bob, b, randomUUID(), fingerprint, 900_000), 'reserved');
    assert.equal(await ledger.reserve(bob, b, randomUUID(), fingerprint, 1), 'limit');
    assert.equal(await count(), 3);
  });

  await t.test('ops can stop new calls and over-reservation charges fail closed even after member revocation', async () => {
    await resetAttempts();
    const request = randomUUID();
    assert.equal(await ledger.reserve(partner, a, request, fingerprint, 10), 'reserved');
    await switchEnabled(false);
    assert.equal(await ledger.status(alice, a), false);
    assert.equal(await ledger.reserve(alice, a, randomUUID(), fingerprint, 1), 'disabled');
    await admin.query('delete from public.pilot_workspace_memberships where workspace_id = $1 and user_id = $2', [a, partner.userId]);
    await switchEnabled(true);
    assert.equal(await ledger.reserve(partner, a, randomUUID(), fingerprint, 1), 'denied');
    await ledger.settle(partner, a, request, 11);
    await ledger.settle(partner, a, request, 5);
    assert.equal(await ledger.status(alice, a), false);
    assert.equal(await ledger.reserve(alice, a, randomUUID(), fingerprint, 1), 'disabled');
    assert.equal((await admin.query('select actual_micros from pilot_private.extraction_attempts')).rows[0].actual_micros, '11');
    await admin.query("insert into public.pilot_workspace_memberships values ($1, $2, 'partner')", [a, partner.userId]);
    await switchEnabled(true);
  });

  await t.test('per-actor and per-workspace daily limits plus the global monthly attempt limit are enforced', async () => {
    await resetAttempts();
    const attempts = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      ledger.reserve(partner, index % 2 ? a : b, randomUUID(), fingerprint, 1)));
    assert.equal(attempts.filter((result) => result === 'reserved').length, 10);
    assert.equal(attempts.filter((result) => result === 'limit').length, 2);
    await resetAttempts();
    const workspaceAttempts = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      ledger.reserve(index % 2 ? alice : partner, a, randomUUID(), fingerprint, 1)));
    assert.equal(workspaceAttempts.filter((result) => result === 'reserved').length, 10);
    assert.equal(workspaceAttempts.filter((result) => result === 'limit').length, 2);
    await resetAttempts();
    await admin.query(`
      insert into pilot_private.extraction_attempts
        (workspace_id, actor_id, request_id, fingerprint, reserved_at, reserved_micros)
      select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), $1, now(), 1
      from generate_series(1, 500)
    `, [fingerprint]);
    assert.equal(await ledger.reserve(alice, a, randomUUID(), fingerprint, 1), 'limit');
    await admin.query("update pilot_private.extraction_attempts set reserved_at = date_trunc('month', now(), 'UTC') - interval '1 minute'");
    assert.equal(await ledger.reserve(alice, a, randomUUID(), fingerprint, 1), 'reserved');
  });
});
