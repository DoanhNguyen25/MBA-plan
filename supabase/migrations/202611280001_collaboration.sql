-- Shared edits for the Change Plan app.
-- Create the six Supabase Auth users first, then insert their auth.users UUIDs into team_members.

create table if not exists public.team_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null unique check (display_name in ('Doanh', 'Lâm', 'Khanh', 'Liên', 'Lan', 'Hương')),
  created_at timestamptz not null default now()
);

create table if not exists public.field_edits (
  field_id text primary key check (length(field_id) between 1 and 200),
  value text not null,
  font_size numeric(4,1) not null default 10 check (font_size between 6 and 25),
  updated_by text not null check (updated_by in ('Doanh', 'Lâm', 'Khanh', 'Liên', 'Lan', 'Hương')),
  updated_by_user_id uuid references auth.users(id) on delete set null,
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.edit_history (
  id bigint generated always as identity primary key,
  field_id text not null,
  old_value text,
  new_value text not null,
  old_font_size numeric(4,1),
  new_font_size numeric(4,1) not null,
  editor_name text not null check (editor_name in ('Doanh', 'Lâm', 'Khanh', 'Liên', 'Lan', 'Hương')),
  editor_user_id uuid references auth.users(id) on delete set null,
  revision integer not null,
  changed_at timestamptz not null default now()
);

create index if not exists edit_history_field_changed_idx
  on public.edit_history (field_id, changed_at desc);

alter table public.team_members enable row level security;
alter table public.field_edits enable row level security;
alter table public.edit_history enable row level security;

-- The current MVP lets the name-picker UI read shared edits without Supabase Auth.
-- The Next.js API uses the service role for writes; once Supabase Auth is wired into
-- the login page, remove the anon SELECT policy and use authenticated membership policies.
drop policy if exists "public can read shared edits" on public.field_edits;
create policy "public can read shared edits" on public.field_edits
  for select to anon, authenticated using (true);

drop policy if exists "members can read own membership" on public.team_members;
create policy "members can read own membership" on public.team_members
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "members can read edit history" on public.edit_history;
create policy "members can read edit history" on public.edit_history
  for select to authenticated using (
    exists (select 1 from public.team_members m where m.user_id = auth.uid())
  );

grant select on public.field_edits to anon, authenticated;
-- Supabase projects can disable automatic API grants for new tables.
grant select on public.field_edits to service_role;
grant select on public.edit_history, public.team_members to authenticated;
revoke insert, update, delete on public.field_edits from anon, authenticated;
revoke insert, update, delete on public.edit_history, public.team_members from anon, authenticated;

create or replace function public.save_field_edit(
  p_field_id text,
  p_value text,
  p_font_size numeric,
  p_editor_name text
) returns public.field_edits
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_editor_name text := p_editor_name;
  v_old public.field_edits%rowtype;
  v_saved public.field_edits%rowtype;
begin
  if p_field_id is null or length(p_field_id) not between 1 and 200 then
    raise exception 'Invalid field id';
  end if;
  if p_value is null or length(p_value) > 20000 then
    raise exception 'Invalid field value';
  end if;
  if p_font_size is null or p_font_size < 6 or p_font_size > 25 then
    raise exception 'Font size must be between 6 and 25';
  end if;

  if coalesce(auth.role(), '') <> 'service_role' then
    if v_user_id is null then
      raise exception 'Sign in required';
    end if;
    select m.display_name into v_editor_name
      from public.team_members m where m.user_id = v_user_id;
    if v_editor_name is null or v_editor_name <> p_editor_name then
      raise exception 'This account is not authorized to edit as that team member';
    end if;
  end if;

  if v_editor_name not in ('Doanh', 'Lâm', 'Khanh', 'Liên', 'Lan', 'Hương') then
    raise exception 'Unknown team member';
  end if;

  -- Serialize edits to this field so revision numbers and audit rows stay in order.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_field_id));
  select * into v_old from public.field_edits where field_id = p_field_id for update;

  insert into public.field_edits (field_id, value, font_size, updated_by, updated_by_user_id, revision, updated_at)
  values (p_field_id, p_value, p_font_size, v_editor_name, v_user_id, coalesce(v_old.revision, 0) + 1, now())
  on conflict (field_id) do update set
    value = excluded.value,
    font_size = excluded.font_size,
    updated_by = excluded.updated_by,
    updated_by_user_id = excluded.updated_by_user_id,
    revision = public.field_edits.revision + 1,
    updated_at = now()
  returning * into v_saved;

  insert into public.edit_history (
    field_id, old_value, new_value, old_font_size, new_font_size,
    editor_name, editor_user_id, revision
  ) values (
    p_field_id, v_old.value, p_value, v_old.font_size, p_font_size,
    v_editor_name, v_user_id, v_saved.revision
  );

  return v_saved;
end;
$$;

revoke all on function public.save_field_edit(text, text, numeric, text) from public;
grant execute on function public.save_field_edit(text, text, numeric, text) to anon, authenticated, service_role;

-- Enable row-level Postgres change events for the live UI. Safe to run repeatedly.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'field_edits'
  ) then
    alter publication supabase_realtime add table public.field_edits;
  end if;
end $$;
