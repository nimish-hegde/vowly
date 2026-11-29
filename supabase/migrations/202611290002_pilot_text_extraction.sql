begin;

create table pilot_private.extraction_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false
);
insert into pilot_private.extraction_settings default values;

-- Retain accounting independently of workspace or account deletion so that
-- deleting a workspace cannot free spending headroom or allow request replay.
create table pilot_private.extraction_attempts (
  workspace_id uuid not null,
  actor_id uuid not null,
  request_id uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  reserved_at timestamptz not null,
  reserved_micros bigint not null check (reserved_micros between 1 and 5000000),
  actual_micros bigint check (actual_micros >= 0),
  primary key (workspace_id, actor_id, request_id)
);
create index pilot_extraction_attempts_reserved_at on pilot_private.extraction_attempts (reserved_at);

alter table pilot_private.extraction_settings enable row level security;
alter table pilot_private.extraction_attempts enable row level security;
revoke all on pilot_private.extraction_settings, pilot_private.extraction_attempts
  from public, anon, authenticated, vowly_workspace_writer;

create function pilot_private.extraction_enabled(actor_id uuid, target_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  return coalesce((select settings.enabled from pilot_private.extraction_settings as settings where id), false);
end;
$$;

create function pilot_private.reserve_extraction(
  actor_id uuid, target_id uuid, attempt_id uuid, input_fingerprint text, max_micros bigint
)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  is_enabled boolean;
  prior_fingerprint text;
  reserved_time timestamptz;
  month_start timestamptz;
  month_cutoff timestamptz;
  day_start timestamptz;
  total_micros numeric;
  month_count bigint;
  actor_count bigint;
  workspace_count bigint;
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  if attempt_id is null or input_fingerprint is null or input_fingerprint !~ '^[0-9a-f]{64}$'
    or max_micros is null or max_micros not between 1 and 5000000
  then
    return 'denied';
  end if;

  -- Reserve, settle, and change the kill switch under one durable lock.
  select settings.enabled into is_enabled from pilot_private.extraction_settings as settings where id for update;
  if is_enabled is distinct from true then
    return 'disabled';
  end if;

  select attempt.fingerprint into prior_fingerprint
    from pilot_private.extraction_attempts as attempt
    where attempt.workspace_id = target_id and attempt.actor_id = reserve_extraction.actor_id
      and attempt.request_id = attempt_id;
  if found then
    return case when prior_fingerprint = input_fingerprint then 'duplicate' else 'denied' end;
  end if;

  reserved_time := clock_timestamp();
  month_start := date_trunc('month', reserved_time, 'UTC');
  -- Leave time for the bounded provider call before the next UTC ledger month.
  month_cutoff := ((month_start at time zone 'UTC') + interval '1 month -2 minutes') at time zone 'UTC';
  if reserved_time >= month_cutoff then
    return 'limit';
  end if;
  day_start := date_trunc('day', reserved_time, 'UTC');
  select coalesce(sum(coalesce(attempt.actual_micros, attempt.reserved_micros)), 0),
    count(*),
    count(*) filter (where attempt.reserved_at >= day_start and attempt.actor_id = reserve_extraction.actor_id),
    count(*) filter (where attempt.reserved_at >= day_start and attempt.workspace_id = target_id)
  into total_micros, month_count, actor_count, workspace_count
  from pilot_private.extraction_attempts as attempt
  where attempt.reserved_at >= month_start;
  if total_micros + max_micros > 5000000 or month_count >= 500
    or actor_count >= 10 or workspace_count >= 10
  then
    return 'limit';
  end if;

  insert into pilot_private.extraction_attempts
    (workspace_id, actor_id, request_id, fingerprint, reserved_at, reserved_micros)
  values (target_id, actor_id, attempt_id, input_fingerprint, reserved_time, max_micros);
  return 'reserved';
end;
$$;

create function pilot_private.settle_extraction(
  actor_id uuid, target_id uuid, attempt_id uuid, billed_micros bigint
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  reservation bigint;
begin
  if billed_micros is null or billed_micros < 0 then
    raise exception 'Invalid extraction settlement' using errcode = '22023';
  end if;
  perform 1 from pilot_private.extraction_settings where id for update;
  if not found then
    raise exception 'Extraction settings are unavailable';
  end if;
  -- Settle the exact reserved attempt even if the member has since been revoked.
  -- Keep the greatest observed charge if inconsistent settlements are received.
  update pilot_private.extraction_attempts as attempt
    set actual_micros = greatest(attempt.actual_micros, billed_micros)
    where attempt.workspace_id = target_id and attempt.actor_id = settle_extraction.actor_id
      and attempt.request_id = attempt_id
    returning attempt.reserved_micros into reservation;
  if not found then
    raise exception 'Extraction reservation is unavailable';
  end if;
  if billed_micros > reservation then
    update pilot_private.extraction_settings set enabled = false where id;
  end if;
end;
$$;

revoke all on function pilot_private.extraction_enabled(uuid, uuid),
  pilot_private.reserve_extraction(uuid, uuid, uuid, text, bigint),
  pilot_private.settle_extraction(uuid, uuid, uuid, bigint)
from public, anon, authenticated;
grant execute on function pilot_private.extraction_enabled(uuid, uuid),
  pilot_private.reserve_extraction(uuid, uuid, uuid, text, bigint),
  pilot_private.settle_extraction(uuid, uuid, uuid, bigint)
to vowly_workspace_writer;

commit;
