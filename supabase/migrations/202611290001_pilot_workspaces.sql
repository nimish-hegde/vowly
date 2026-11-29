begin;

create table public.pilot_workspaces (
  id uuid primary key,
  version integer not null default 1 check (version > 0),
  state jsonb not null check (
    jsonb_typeof(state) = 'object'
    and state ? 'id'
    and (state ->> 'id') is not distinct from id::text
  )
);

create table public.pilot_workspace_memberships (
  workspace_id uuid not null references public.pilot_workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'partner')),
  primary key (workspace_id, user_id)
);

create unique index pilot_workspace_one_owner
  on public.pilot_workspace_memberships (workspace_id) where role = 'owner';
create unique index pilot_user_one_owned_workspace
  on public.pilot_workspace_memberships (user_id) where role = 'owner';

create table pilot_private.workspace_operations (
  workspace_id uuid not null references public.pilot_workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id uuid not null,
  primary key (workspace_id, user_id, operation_id)
);

alter table public.pilot_workspaces enable row level security;
alter table public.pilot_workspace_memberships enable row level security;
alter table pilot_private.workspace_operations enable row level security;
revoke all on public.pilot_workspaces, public.pilot_workspace_memberships,
  pilot_private.workspace_operations from public, anon, authenticated;
grant select on public.pilot_workspaces, public.pilot_workspace_memberships to authenticated;

create policy pilot_read_own_membership on public.pilot_workspace_memberships
  for select to authenticated
  using (user_id = (select auth.uid()) and (select public.can_use_pilot()));

create policy pilot_read_member_workspace on public.pilot_workspaces
  for select to authenticated
  using (exists (
    select 1
    from public.pilot_workspace_memberships as membership
    where membership.workspace_id = pilot_workspaces.id
      and membership.user_id = (select auth.uid())
  ));

create role vowly_workspace_writer nologin noinherit;
grant usage on schema pilot_private to vowly_workspace_writer;

-- Only the trusted application writer can invoke the workspace write functions.
-- Lock current authorization rows so a concurrent removal serializes with a write.
create function pilot_private.assert_workspace_tester(actor_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform 1
    from auth.users as account
    join pilot_private.testers as tester on tester.email = lower(btrim(account.email))
    where account.id = actor_id
      and account.email_confirmed_at is not null
      and account.raw_app_meta_data ->> 'provider' = 'google'
    for share of account, tester;
  if not found then
    raise exception 'Pilot access denied' using errcode = '42501';
  end if;
end;
$$;

create function pilot_private.create_owner_workspace(
  actor_id uuid,
  workspace_name text,
  workspace_currency text,
  display_name text
)
returns setof public.pilot_workspaces
language plpgsql security definer
set search_path = ''
as $$
declare
  workspace_id uuid;
begin
  perform pilot_private.assert_workspace_tester(actor_id);
  if workspace_name is null or length(btrim(workspace_name)) not between 1 and 120
    or workspace_currency is null or workspace_currency not in ('CAD', 'USD')
    or display_name is null or length(btrim(display_name)) not between 1 and 120
  then
    raise exception 'Invalid workspace details' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(actor_id::text, 0));
  select membership.workspace_id into workspace_id
    from public.pilot_workspace_memberships as membership
    where membership.user_id = actor_id and membership.role = 'owner';
  if not found then
    workspace_id := gen_random_uuid();
    insert into public.pilot_workspaces (id, state)
      values (workspace_id, jsonb_build_object(
        'id', workspace_id,
        'name', btrim(workspace_name),
        'coupleNames', btrim(display_name),
        'location', '',
        'dateRangeLabel', '',
        'weddingStyle', '',
        'currency', workspace_currency,
        'budgetTarget', null,
        'isDemoWorkspace', false,
        'partners', jsonb_build_array(jsonb_build_object(
          'id', actor_id, 'name', btrim(display_name), 'email', '',
          'initials', upper(left(btrim(display_name), 2)), 'roleLabel', 'Partner',
          'status', 'Active', 'tone', 'sage'
        )),
        'events', jsonb_build_array(),
        'vendors', jsonb_build_array(),
        'manualExpenses', jsonb_build_array(),
        'payments', jsonb_build_array(),
        'tasks', jsonb_build_array(),
        'activities', jsonb_build_array()
      ));
    insert into public.pilot_workspace_memberships (workspace_id, user_id, role)
      values (workspace_id, actor_id, 'owner');
  end if;
  return query select * from public.pilot_workspaces as workspace where workspace.id = workspace_id;
end;
$$;

create function pilot_private.assert_workspace_member(actor_id uuid, target_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pilot_private.assert_workspace_tester(actor_id);
  perform 1 from public.pilot_workspace_memberships as membership
    where membership.user_id = actor_id and membership.workspace_id = target_id
    for share;
  if not found then
    raise exception 'Workspace access denied' using errcode = '42501';
  end if;
end;
$$;

create function pilot_private.replay_workspace_operation(
  actor_id uuid,
  target_id uuid,
  request_id uuid
)
returns setof public.pilot_workspaces
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  return query select workspace.* from public.pilot_workspaces as workspace
    join pilot_private.workspace_operations as operation on operation.workspace_id = workspace.id
    where operation.workspace_id = target_id and operation.user_id = actor_id
      and operation.operation_id = request_id;
end;
$$;

create function pilot_private.save_workspace(
  actor_id uuid,
  target_id uuid,
  expected_version integer,
  request_id uuid,
  next_state jsonb
)
returns setof public.pilot_workspaces
language plpgsql security definer
set search_path = ''
as $$
declare
  current_version integer;
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  select workspace.version into current_version
    from public.pilot_workspaces as workspace where workspace.id = target_id
    for update;

  if exists (
    select 1 from pilot_private.workspace_operations
    where workspace_id = target_id and user_id = actor_id and operation_id = request_id
  ) then
    return query select * from public.pilot_workspaces as workspace where workspace.id = target_id;
    return;
  end if;
  if current_version is distinct from expected_version then
    raise exception 'Workspace version conflict' using errcode = '40001';
  end if;

  insert into pilot_private.workspace_operations (workspace_id, user_id, operation_id)
    values (target_id, actor_id, request_id);
  return query update public.pilot_workspaces as workspace
    set version = current_version + 1, state = next_state where workspace.id = target_id
    returning workspace.*;
end;
$$;

revoke all on function pilot_private.assert_workspace_tester(uuid),
  pilot_private.assert_workspace_member(uuid, uuid),
  pilot_private.create_owner_workspace(uuid, text, text, text),
  pilot_private.replay_workspace_operation(uuid, uuid, uuid),
  pilot_private.save_workspace(uuid, uuid, integer, uuid, jsonb) from public, anon, authenticated;
grant execute on function pilot_private.create_owner_workspace(uuid, text, text, text),
  pilot_private.replay_workspace_operation(uuid, uuid, uuid),
  pilot_private.save_workspace(uuid, uuid, integer, uuid, jsonb) to vowly_workspace_writer;

commit;
