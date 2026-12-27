begin;

create table if not exists public.stores (
  id text primary key,
  name text not null,
  city text not null,
  card_image text not null default '',
  access_code text not null,
  active boolean not null,
  created_at timestamptz not null default now(),
  sort_order integer not null
);

alter table public.stores
  add column if not exists country text,
  add column if not exists country_code text,
  add column if not exists state text,
  add column if not exists state_code text,
  add column if not exists city text,
  add column if not exists place text,
  add column if not exists card_image text not null default '';
alter table public.stores add column if not exists scoring_config jsonb not null
  default '{"mode":"standard","tiers":[],"participationPoints":0}'::jsonb;

create table if not exists public.users (
  id text primary key,
  email text not null unique,
  name text not null,
  password_hash text not null,
  role text not null check (role in ('SUPER_ADMIN', 'STORE_ADMIN')),
  store_id text references public.stores(id) on delete set null,
  active boolean not null,
  version integer not null default 0,
  must_change_password boolean not null default false,
  created_at timestamptz not null default now(),
  sort_order integer not null
);

alter table public.users add column if not exists must_change_password boolean not null default false;
alter table public.users
  add column if not exists password_reset_token_hash text,
  add column if not exists password_reset_expires_at timestamptz,
  add column if not exists password_reset_requested_at timestamptz;

create table if not exists public.tournaments (
  id text primary key,
  store_id text not null references public.stores(id) on delete cascade,
  name text not null,
  format text,
  season text not null default '',
  tournament_date text not null default '',
  archived boolean not null default false,
  active boolean not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sort_order integer not null,
  unique (id, store_id)
);

alter table public.tournaments add column if not exists season text not null default '';
alter table public.tournaments add column if not exists tournament_date text not null default '';
alter table public.tournaments add column if not exists archived boolean not null default false;
update public.tournaments set season = '' where season is null;
alter table public.tournaments alter column season set default '', alter column season set not null;

create table if not exists public.standings (
  id text primary key,
  tournament_id text not null references public.tournaments(id) on delete cascade,
  player_name text not null,
  pop_id text not null default '',
  category text not null default '',
  wins bigint not null check (wins >= 0),
  ties bigint not null check (ties >= 0),
  losses bigint not null check (losses >= 0),
  points bigint not null check (points >= 0),
  position integer not null check (position > 0),
  sort_order integer not null
);

create table if not exists public.uploads (
  id text primary key,
  tournament_id text not null,
  store_id text not null references public.stores(id) on delete cascade,
  uploaded_by text references public.users(id) on delete set null,
  file_name text not null,
  file_hash text,
  mode text not null check (mode in ('replace', 'accumulate')),
  row_count integer not null check (row_count >= 0),
  created_at timestamptz not null,
  sort_order integer not null,
  foreign key (tournament_id, store_id) references public.tournaments(id, store_id) on delete cascade
);

create table if not exists public.poketabla_meta (
  id integer primary key check (id = 1),
  revision uuid not null
);

create index if not exists poketabla_users_store_idx on public.users (store_id);
create index if not exists poketabla_tournaments_store_idx on public.tournaments (store_id);
alter table public.standings add column if not exists decklist text not null default '';
alter table public.standings add column if not exists source_rank integer;
create index if not exists poketabla_standings_tournament_idx on public.standings (tournament_id, position);
create index if not exists poketabla_uploads_store_idx on public.uploads (store_id, created_at desc);
create index if not exists poketabla_uploads_tournament_idx on public.uploads (tournament_id, store_id);
create index if not exists poketabla_uploads_uploader_idx on public.uploads (uploaded_by);

create table if not exists public.audit_logs (
  id text primary key,
  created_at timestamptz not null default now(),
  actor_user_id text,
  actor_email text,
  action text not null,
  target_type text not null,
  target_id text,
  ip text,
  details jsonb not null default '{}'::jsonb
);
create index if not exists poketabla_audit_recent_idx on public.audit_logs (created_at desc, id desc);
alter table public.audit_logs enable row level security;
revoke all on public.audit_logs from public, anon, authenticated, service_role;
grant select on public.audit_logs to service_role;

alter table public.stores enable row level security;
alter table public.users enable row level security;
alter table public.tournaments enable row level security;
alter table public.standings enable row level security;
alter table public.uploads enable row level security;
alter table public.poketabla_meta enable row level security;

revoke all on public.stores, public.users, public.tournaments, public.standings, public.uploads, public.poketabla_meta
  from public, anon, authenticated, service_role;
grant select on public.stores, public.users, public.tournaments, public.standings, public.uploads, public.poketabla_meta
  to service_role;

do $$
begin
  if not exists (select from pg_catalog.pg_collation where collname = 'poketabla_es' and collnamespace = 'public'::regnamespace) then
    if exists (select from pg_catalog.pg_collation where collname = 'es-x-icu' and collnamespace = 'pg_catalog'::regnamespace) then
      execute 'create collation public.poketabla_es from pg_catalog."es-x-icu"';
    else
      execute 'create collation public.poketabla_es from pg_catalog."C"';
    end if;
  end if;
end;
$$;

create or replace function public.poketabla_read_state()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'revision', meta.revision,
    'state', jsonb_build_object(
      'stores', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', s.id, 'name', s.name, 'city', s.city, 'code', s.access_code, 'active', s.active,
        'country', s.country, 'countryCode', s.country_code, 'state', s.state, 'stateCode', s.state_code, 'place', s.place,
        'cardImage', s.card_image, 'scoringConfig', s.scoring_config
      )) order by s.sort_order) from public.stores s), '[]'::jsonb),
      'users', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', u.id, 'email', u.email, 'name', u.name, 'hash', u.password_hash, 'role', u.role,
        'storeId', u.store_id, 'active', u.active, 'version', u.version, 'mustChangePassword', u.must_change_password,
        'passwordResetTokenHash', u.password_reset_token_hash, 'passwordResetExpiresAt', u.password_reset_expires_at,
        'passwordResetRequestedAt', u.password_reset_requested_at
      )) order by u.sort_order) from public.users u), '[]'::jsonb),
      'tournaments', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', t.id, 'storeId', t.store_id, 'name', t.name, 'active', t.active, 'format', t.format, 'season', t.season,
        'archived', t.archived, 'date', t.tournament_date, 'players', coalesce(p.players, '[]'::jsonb)
      )) order by t.sort_order)
      from public.tournaments t
      left join (
        select tournament_id, jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'name', player_name, 'popId', pop_id, 'category', category, 'decklist', decklist, 'wins', wins,
          'ties', ties, 'losses', losses, 'points', points, 'rank', source_rank
        )) order by sort_order) as players
        from public.standings group by tournament_id
      ) p on p.tournament_id = t.id), '[]'::jsonb),
      'uploads', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', u.id, 'tournamentId', u.tournament_id, 'storeId', u.store_id,
        'filename', u.file_name, 'fileHash', u.file_hash, 'mode', u.mode, 'rows', u.row_count,
        'at', to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )) order by u.sort_order) from public.uploads u), '[]'::jsonb)
    )
  )
  from public.poketabla_meta meta where meta.id = 1;
$$;

create or replace function public.poketabla_write_state(p_expected_revision uuid, p_next_revision uuid, p_state jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_expected_revision is null then
    insert into public.poketabla_meta (id, revision) values (1, p_next_revision) on conflict (id) do nothing;
  else
    update public.poketabla_meta set revision = p_next_revision where id = 1 and revision = p_expected_revision;
  end if;
  if not found then return false; end if;

  if jsonb_typeof(p_state->'stores') is distinct from 'array' or
     jsonb_typeof(p_state->'users') is distinct from 'array' or
     jsonb_typeof(p_state->'tournaments') is distinct from 'array' or
     jsonb_typeof(p_state->'uploads') is distinct from 'array' then
    raise exception 'Invalid PokeTabla state';
  end if;

  insert into public.stores as target (id, name, city, access_code, active, sort_order, country, country_code, state, state_code, place, card_image, scoring_config)
    select s->>'id', s->>'name', s->>'city', s->>'code', (s->>'active')::boolean, ord,
      s->>'country', s->>'countryCode', s->>'state', s->>'stateCode', s->>'place', coalesce(s->>'cardImage', ''),
      coalesce(nullif(s->'scoringConfig', 'null'::jsonb), '{"mode":"standard","tiers":[],"participationPoints":0}'::jsonb)
    from jsonb_array_elements(p_state->'stores') with ordinality as entries(s, ord)
  on conflict (id) do update set
    name = excluded.name, city = excluded.city, access_code = excluded.access_code,
    active = excluded.active, sort_order = excluded.sort_order, country = excluded.country, country_code = excluded.country_code,
    state = excluded.state, state_code = excluded.state_code, place = excluded.place, card_image = excluded.card_image,
    scoring_config = excluded.scoring_config
  where (target.name, target.city, target.access_code, target.active, target.sort_order, target.country, target.country_code,
      target.state, target.state_code, target.place, target.card_image, target.scoring_config)
    is distinct from (excluded.name, excluded.city, excluded.access_code, excluded.active, excluded.sort_order, excluded.country,
      excluded.country_code, excluded.state, excluded.state_code, excluded.place, excluded.card_image, excluded.scoring_config);

  insert into public.users as target (id, email, name, password_hash, role, store_id, active, version, sort_order, must_change_password,
    password_reset_token_hash, password_reset_expires_at, password_reset_requested_at)
    select u->>'id', u->>'email', u->>'name', u->>'hash', u->>'role', u->>'storeId', (u->>'active')::boolean,
      (u->>'version')::integer, ord, coalesce((u->>'mustChangePassword')::boolean, false),
      u->>'passwordResetTokenHash', (u->>'passwordResetExpiresAt')::timestamptz, (u->>'passwordResetRequestedAt')::timestamptz
    from jsonb_array_elements(p_state->'users') with ordinality as entries(u, ord)
  on conflict (id) do update set email = excluded.email, name = excluded.name, password_hash = excluded.password_hash,
    role = excluded.role, store_id = excluded.store_id, active = excluded.active, version = excluded.version,
    sort_order = excluded.sort_order, must_change_password = excluded.must_change_password,
    password_reset_token_hash = excluded.password_reset_token_hash, password_reset_expires_at = excluded.password_reset_expires_at,
    password_reset_requested_at = excluded.password_reset_requested_at
  where (target.email, target.name, target.password_hash, target.role, target.store_id, target.active, target.version, target.sort_order,
      target.must_change_password, target.password_reset_token_hash, target.password_reset_expires_at, target.password_reset_requested_at)
    is distinct from (excluded.email, excluded.name, excluded.password_hash, excluded.role, excluded.store_id,
      excluded.active, excluded.version, excluded.sort_order, excluded.must_change_password, excluded.password_reset_token_hash,
      excluded.password_reset_expires_at, excluded.password_reset_requested_at);

  insert into public.tournaments as target (id, store_id, name, format, season, tournament_date, archived, active, sort_order)
    select t->>'id', t->>'storeId', t->>'name', t->>'format', coalesce(t->>'season', ''), coalesce(t->>'date', ''),
      coalesce((t->>'archived')::boolean, false), (t->>'active')::boolean, ord
    from jsonb_array_elements(p_state->'tournaments') with ordinality as entries(t, ord)
  on conflict (id) do update set store_id = excluded.store_id, name = excluded.name, format = excluded.format,
    season = excluded.season, tournament_date = excluded.tournament_date, archived = excluded.archived, active = excluded.active,
    sort_order = excluded.sort_order, updated_at = now()
  where (target.store_id, target.name, target.format, target.season, target.tournament_date, target.archived, target.active, target.sort_order)
    is distinct from (excluded.store_id, excluded.name, excluded.format, excluded.season, excluded.tournament_date, excluded.archived,
      excluded.active, excluded.sort_order);

  with players as (
    select (t->>'id') || ':' || ord as id, t->>'id' as tournament_id, p->>'name' as player_name,
      coalesce(p->>'popId', '') as pop_id, coalesce(p->>'category', '') as category,
      coalesce(p->>'decklist', '') as decklist,
      (p->>'wins')::bigint as wins, (p->>'ties')::bigint as ties, (p->>'losses')::bigint as losses,
      (p->>'points')::bigint as points, (p->>'rank')::integer as source_rank, ord
    from jsonb_array_elements(p_state->'tournaments') as tournaments(t)
    cross join lateral jsonb_array_elements(t->'players') with ordinality as entries(p, ord)
  ), removed as (
    delete from public.standings s where not exists (select from players where players.id = s.id)
  )
  insert into public.standings as target (id, tournament_id, player_name, pop_id, category, decklist, wins, ties, losses, points, position, sort_order, source_rank)
    select id, tournament_id, player_name, pop_id, category, decklist, wins, ties, losses, points,
      coalesce(source_rank, row_number() over (partition by tournament_id order by points desc, wins desc, player_name collate public.poketabla_es, ord)),
      ord, source_rank
    from players
  on conflict (id) do update set player_name = excluded.player_name, pop_id = excluded.pop_id, category = excluded.category,
    decklist = excluded.decklist, wins = excluded.wins, ties = excluded.ties, losses = excluded.losses,
    points = excluded.points, position = excluded.position, source_rank = excluded.source_rank
  where (target.player_name, target.pop_id, target.category, target.decklist, target.wins, target.ties, target.losses, target.points, target.position, target.source_rank)
    is distinct from (excluded.player_name, excluded.pop_id, excluded.category, excluded.decklist, excluded.wins, excluded.ties,
      excluded.losses, excluded.points, excluded.position, excluded.source_rank);

  insert into public.uploads as target (id, tournament_id, store_id, file_name, file_hash, mode, row_count, created_at, sort_order)
    select u->>'id', u->>'tournamentId', u->>'storeId', u->>'filename', u->>'fileHash', u->>'mode', (u->>'rows')::integer,
      (u->>'at')::timestamptz, ord
    from jsonb_array_elements(p_state->'uploads') with ordinality as entries(u, ord)
  on conflict (id) do update set sort_order = excluded.sort_order where target.sort_order <> excluded.sort_order;

  insert into public.audit_logs (id, created_at, actor_user_id, actor_email, action, target_type, target_id, ip, details)
    select a->>'id', (a->>'createdAt')::timestamptz, a->>'actorUserId', a->>'actorEmail', a->>'action',
      a->>'targetType', a->>'targetId', a->>'ip', coalesce(a->'details', '{}'::jsonb)
    from jsonb_array_elements(coalesce(p_state->'auditLogs', '[]'::jsonb)) as logs(a)
  on conflict (id) do nothing;

  delete from public.uploads u where not exists (select from jsonb_array_elements(p_state->'uploads') e where e->>'id' = u.id);
  delete from public.tournaments t where not exists (select from jsonb_array_elements(p_state->'tournaments') e where e->>'id' = t.id);
  delete from public.users u where not exists (select from jsonb_array_elements(p_state->'users') e where e->>'id' = u.id);
  delete from public.stores s where not exists (select from jsonb_array_elements(p_state->'stores') e where e->>'id' = s.id);
  return true;
end;
$$;

revoke all on function public.poketabla_read_state(), public.poketabla_write_state(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.poketabla_read_state(), public.poketabla_write_state(uuid, uuid, jsonb) to service_role;

do $$
declare
  legacy_state jsonb;
begin
  if to_regclass('public.poketabla_state') is not null then
    lock table public.poketabla_state in access exclusive mode;
    if not exists (select from public.poketabla_meta where id = 1) then
      select state into legacy_state from public.poketabla_state where id = 1;
      if found then
        perform public.poketabla_write_state(null, gen_random_uuid(), legacy_state);
      end if;
    end if;
    revoke insert, update, delete, truncate on public.poketabla_state from service_role;
  end if;
end;
$$;

notify pgrst, 'reload schema';

commit;
