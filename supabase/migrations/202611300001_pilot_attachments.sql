begin;

create table pilot_private.workspace_attachments (
  id uuid primary key,
  workspace_id uuid not null references public.pilot_workspaces(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id),
  object_key text not null unique check (object_key = 'workspaces/' || workspace_id::text || '/' || id::text),
  file_name text not null check (length(btrim(file_name)) between 1 and 200),
  mime_type text not null check (mime_type in ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  page_count integer check (page_count is null or page_count between 1 and 10),
  status text not null check (status in ('uploading', 'ready', 'deleting')),
  created_at timestamptz not null default now()
);

create index pilot_workspace_attachments_workspace_id_idx
  on pilot_private.workspace_attachments (workspace_id, id);

alter table pilot_private.workspace_attachments enable row level security;
revoke all on pilot_private.workspace_attachments
  from public, anon, authenticated, vowly_workspace_writer;

create function pilot_private.create_workspace_attachment(
  actor_id uuid,
  target_id uuid,
  attachment_id uuid,
  object_key text,
  file_name text,
  mime_type text,
  size_bytes integer,
  sha256 text,
  page_count integer
)
returns setof pilot_private.workspace_attachments
language plpgsql security definer
set search_path = ''
as $$
declare
  expected_key text;
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  if attachment_id is null then
    raise exception 'Invalid attachment identifier' using errcode = '22023';
  end if;
  expected_key := 'workspaces/' || target_id::text || '/' || attachment_id::text;
  if object_key is distinct from expected_key
    or file_name is null or length(btrim(file_name)) not between 1 and 200
    or mime_type is null or mime_type not in ('application/pdf', 'image/png', 'image/jpeg')
    or size_bytes is null or size_bytes not between 1 and 10485760
    or sha256 is null or sha256 !~ '^[0-9a-f]{64}$'
    or (mime_type = 'application/pdf' and (page_count is null or page_count not between 1 and 10))
    or (mime_type <> 'application/pdf' and page_count is not null)
  then
    raise exception 'Invalid attachment metadata' using errcode = '22023';
  end if;

  return query
    insert into pilot_private.workspace_attachments (
      id, workspace_id, uploaded_by, object_key, file_name, mime_type, size_bytes, sha256, page_count, status
    )
    values (
      attachment_id, target_id, actor_id, expected_key, btrim(file_name), mime_type, size_bytes, sha256, page_count, 'uploading'
    )
    returning *;
end;
$$;

create function pilot_private.finish_workspace_attachment_upload(actor_id uuid, target_id uuid, attachment_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  update pilot_private.workspace_attachments as attachment
    set status = 'ready'
    where attachment.workspace_id = target_id and attachment.id = attachment_id and attachment.status = 'uploading';
  return found;
end;
$$;

create function pilot_private.workspace_attachment_references(state jsonb)
returns setof text
language sql immutable
set search_path = ''
as $$
  select value #>> '{}' from jsonb_path_query(state, '$.vendors[*].quotes[*].attachmentRef.attachmentId') as refs(value)
  union
  select value #>> '{}' from jsonb_path_query(state, '$.vendors[*].draftQuote.attachmentRef.attachmentId') as refs(value);
$$;

create function pilot_private.list_unlinked_workspace_attachments(actor_id uuid, target_id uuid)
returns setof pilot_private.workspace_attachments
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  return query select attachment.*
    from pilot_private.workspace_attachments as attachment
    join public.pilot_workspaces as workspace on workspace.id = attachment.workspace_id
    where attachment.workspace_id = target_id
      and (attachment.status <> 'uploading' or attachment.created_at <= now() - interval '1 minute')
      and not exists (
        select 1 from pilot_private.workspace_attachment_references(workspace.state) as refs(id)
        where refs.id = attachment.id::text
      )
    order by attachment.created_at, attachment.id;
end;
$$;

-- Workspace saves and attachment deletion serialize on the same workspace row.
-- Existing references may be removed even after their file has been deleted.
create function pilot_private.require_ready_new_attachment_references()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from (
      select pilot_private.workspace_attachment_references(new.state) as id
      except
      select pilot_private.workspace_attachment_references(old.state)
    ) as added
    where not exists (
      select 1 from pilot_private.workspace_attachments as attachment
      where attachment.workspace_id = new.id and attachment.id::text = added.id and attachment.status = 'ready'
    )
  ) then
    raise exception 'Attachment unavailable' using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger pilot_workspace_ready_attachment_references
before update of state on public.pilot_workspaces
for each row execute function pilot_private.require_ready_new_attachment_references();

create function pilot_private.get_workspace_attachment(
  actor_id uuid,
  target_id uuid,
  attachment_id uuid
)
returns setof pilot_private.workspace_attachments
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  return query
    select *
    from pilot_private.workspace_attachments as attachment
    where attachment.workspace_id = target_id
      and attachment.id = attachment_id
      and attachment.status = 'ready';
end;
$$;

create function pilot_private.begin_delete_workspace_attachment(
  actor_id uuid,
  target_id uuid,
  attachment_id uuid,
  unlinked_only boolean default false
)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  removed_key text;
  saved_state jsonb;
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  select workspace.state into saved_state from public.pilot_workspaces as workspace
    where workspace.id = target_id for update;
  if unlinked_only and exists (
    select 1 from pilot_private.workspace_attachment_references(saved_state) as refs(id)
    where refs.id = attachment_id::text
  ) then
    return 'linked';
  end if;
  update pilot_private.workspace_attachments as attachment
    set status = 'deleting'
    where attachment.workspace_id = target_id
      and attachment.id = attachment_id
      and (attachment.status <> 'uploading' or attachment.created_at <= now() - interval '1 minute')
    returning attachment.object_key into removed_key;
  return removed_key;
end;
$$;

create function pilot_private.complete_delete_workspace_attachment(
  actor_id uuid,
  target_id uuid,
  attachment_id uuid
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pilot_private.assert_workspace_member(actor_id, target_id);
  delete from pilot_private.workspace_attachments as attachment
    where attachment.workspace_id = target_id
      and attachment.id = attachment_id
      and attachment.status = 'deleting';
  return found;
end;
$$;

revoke all on function
  pilot_private.create_workspace_attachment(uuid, uuid, uuid, text, text, text, integer, text, integer),
  pilot_private.finish_workspace_attachment_upload(uuid, uuid, uuid),
  pilot_private.list_unlinked_workspace_attachments(uuid, uuid),
  pilot_private.workspace_attachment_references(jsonb),
  pilot_private.require_ready_new_attachment_references(),
  pilot_private.get_workspace_attachment(uuid, uuid, uuid),
  pilot_private.begin_delete_workspace_attachment(uuid, uuid, uuid, boolean),
  pilot_private.complete_delete_workspace_attachment(uuid, uuid, uuid)
from public, anon, authenticated;

grant execute on function
  pilot_private.create_workspace_attachment(uuid, uuid, uuid, text, text, text, integer, text, integer),
  pilot_private.finish_workspace_attachment_upload(uuid, uuid, uuid),
  pilot_private.list_unlinked_workspace_attachments(uuid, uuid),
  pilot_private.get_workspace_attachment(uuid, uuid, uuid),
  pilot_private.begin_delete_workspace_attachment(uuid, uuid, uuid, boolean),
  pilot_private.complete_delete_workspace_attachment(uuid, uuid, uuid)
to vowly_workspace_writer;

-- Private bucket configuration when Supabase Storage is present.
-- No Storage RLS policies are granted to anon or authenticated users so all
-- uploads, retrievals, and deletions must pass through the validated server API.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'pilot-attachments',
      'pilot-attachments',
      false,
      10485760,
      array['application/pdf', 'image/png', 'image/jpeg']
    )
    on conflict (id) do update
      set public = false,
          file_size_limit = 10485760,
          allowed_mime_types = array['application/pdf', 'image/png', 'image/jpeg'];
  end if;
end;
$$;

commit;
