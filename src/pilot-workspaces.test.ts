import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import {
  createSupabasePilotWorkspaces,
  WorkspaceAccessDenied,
  WorkspaceConflict,
} from './pilot-workspaces.ts';

const databaseUrl = process.env.VOWLY_DB_TEST_URL;

test('workspace isolation and versioned writes in local Postgres', {
  skip: databaseUrl ? false : 'Set VOWLY_DB_TEST_URL for this disposable database test.',
}, async (t) => {
  const local = new URL(databaseUrl!);
  assert.equal(local.hostname, '127.0.0.1', 'Use a disposable local database.');
  assert.equal(local.pathname, '/vowly_test', 'Use the disposable vowly_test database.');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  t.after(() => admin.end());
  const untouched = await admin.query("select to_regnamespace('auth') is null as empty");
  assert.equal(untouched.rows[0].empty, true, 'Use a fresh test database.');

  // Minimal local Auth schema for testing the real policies against PostgreSQL.
  await admin.query(readFileSync(new URL('../supabase/tests/local-auth-fixture.sql', import.meta.url), 'utf8'));
  for (const migration of [
    '202611280001_pilot_tester_allowlist.sql',
    '202611290001_pilot_workspaces.sql',
  ]) {
    await admin.query(readFileSync(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  await admin.query(
    "create role vowly_workspace_test_login login password 'workspace-writer-test'; "
    + 'grant vowly_workspace_writer to vowly_workspace_test_login',
  );

  const names = ['owner-a', 'owner-b', 'other', 'partner'];
  const people = names.map((name) => ({
    userId: randomUUID(),
    accessToken: 'synthetic-token',
    email: `${name}@example.test`,
  }));
  for (const [index, person] of people.entries()) {
    await admin.query(
      'insert into auth.users values ($1,$2,now(),$3)',
      [person.userId, person.email, { provider: 'google' }],
    );
    if (index !== 2) await admin.query('insert into pilot_private.testers values ($1)', [person.email]);
  }
  const [ownerA, ownerB, unrelated, partner] = people;
  assert.ok(ownerA && ownerB && unrelated && partner);

  const writerUrl = new URL(local);
  writerUrl.username = 'vowly_workspace_test_login';
  writerUrl.password = 'workspace-writer-test';
  const workspaces = createSupabasePilotWorkspaces(
    'https://supabase.example.test',
    'sb_publishable_synthetic',
    writerUrl.href,
  );
  const writer = new pg.Pool({ connectionString: writerUrl.href });
  t.after(() => writer.end());

  async function asRole(role: 'anon' | 'authenticated', userId: string, sql: string, values: unknown[] = []) {
    const caller = await admin.connect();
    try {
      await caller.query('begin');
      await caller.query(role === 'anon' ? 'set local role anon' : 'set local role authenticated');
      await caller.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
      return await caller.query(sql, values);
    } finally {
      await caller.query('rollback');
      caller.release();
    }
  }
  const readSql = 'select id from public.pilot_workspaces order by id';
  const firstInput = { name: 'First wedding', currency: 'CAD', displayName: 'Tester A' } as const;
  const [first, duplicate] = await Promise.all([
    workspaces.create(ownerA, firstInput),
    workspaces.create(ownerA, { ...firstInput, name: 'First wedding again' }),
  ]);
  const a = first.workspace.id;
  const second = await workspaces.create(ownerB, { name: 'Second wedding', currency: 'USD', displayName: 'Tester B' });
  const b = second.workspace.id;
  await t.test('onboarding is atomic, isolated, and genuinely empty', async () => {
    assert.deepEqual(duplicate, first);
    assert.notEqual(a, b);
    assert.equal(first.version, 1);
    assert.deepEqual(first.workspace.vendors, []);
    assert.deepEqual(first.workspace.payments, []);
    assert.deepEqual(first.workspace.events, []);
    assert.equal(second.workspace.currency, 'USD');
    await assert.rejects(workspaces.create(unrelated, firstInput), WorkspaceAccessDenied);
    await assert.rejects(asRole('anon', '', readSql), { code: '42501' });
    assert.deepEqual((await asRole('authenticated', ownerA.userId, readSql)).rows, [{ id: a }]);
    assert.deepEqual((await asRole('authenticated', ownerB.userId, readSql)).rows, [{ id: b }]);
    assert.deepEqual((await asRole('authenticated', unrelated.userId, readSql)).rows, []);
  });
  await t.test('owners cannot bypass guarded writes, and the runtime login has no table grants', async () => {
    await assert.rejects(asRole('authenticated', ownerA.userId,
      'update public.pilot_workspaces set version = 4 where id = $1', [a]), { code: '42501' });
    await assert.rejects(asRole('authenticated', ownerA.userId,
      "delete from public.pilot_workspace_memberships where role = 'owner'"), { code: '42501' });
    await assert.rejects(asRole('authenticated', ownerA.userId,
      'select * from pilot_private.save_workspace($1,$2,1,$3,$4)',
      [ownerA.userId, a, randomUUID(), first.workspace]), { code: '42501' });
    await assert.rejects(writer.query(readSql), { code: '42501' });
    await assert.rejects(workspaces.save(ownerA, b, 1, randomUUID(), second.workspace), WorkspaceAccessDenied);
    await assert.rejects(workspaces.replay(ownerA, b, randomUUID()), WorkspaceAccessDenied);
  });
  const edits = ['Edit from tab one', 'Edit from tab two'].map((name) => ({
    operationId: randomUUID(),
    workspace: { ...first.workspace, name },
  }));
  let winningOperation: string;
  await t.test('two concurrent saves preserve the winning edit and replay does not mutate again', async () => {
    const results = await Promise.allSettled(edits.map(({ operationId, workspace }) =>
      workspaces.save(ownerA, a, first.version, operationId, workspace)));
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    const winner = results.findIndex(({ status }) => status === 'fulfilled');
    const committed = results[winner];
    const rejected = results.find(({ status }) => status === 'rejected');
    assert.ok(committed?.status === 'fulfilled' && rejected?.status === 'rejected' && edits[winner]);
    assert.ok(rejected.reason instanceof WorkspaceConflict);
    winningOperation = edits[winner].operationId;
    assert.equal(committed.value.workspace.name, edits[winner].workspace.name);
    assert.equal(committed.value.version, 2);
    assert.deepEqual(await workspaces.replay(ownerA, a, winningOperation), committed.value);
    assert.deepEqual(await workspaces.save(ownerA, a, first.version, winningOperation, edits[winner].workspace),
      committed.value);
    const replayed = await admin.query('select count(*)::int from pilot_private.workspace_operations');
    assert.equal(replayed.rows[0].count, 1);
  });
  await t.test('membership and tester revocation are enforced for existing identity', async () => {
    await admin.query("insert into public.pilot_workspace_memberships values ($1,$2,'partner')", [a, partner.userId]);
    assert.deepEqual((await asRole('authenticated', partner.userId, readSql)).rows, [{ id: a }]);
    await admin.query('delete from public.pilot_workspace_memberships where workspace_id=$1 and user_id=$2',
      [a, partner.userId]);
    assert.deepEqual((await asRole('authenticated', partner.userId, readSql)).rows, []);
    await assert.rejects(workspaces.save(partner, a, 2, randomUUID(), first.workspace), WorkspaceAccessDenied);
    await admin.query('delete from pilot_private.testers where email=$1', [ownerA.email]);
    assert.deepEqual((await asRole('authenticated', ownerA.userId, readSql)).rows, []);
    await assert.rejects(workspaces.replay(ownerA, a, winningOperation), WorkspaceAccessDenied);
    await assert.rejects(workspaces.save(ownerA, a, 2, randomUUID(), first.workspace), WorkspaceAccessDenied);
  });
});
