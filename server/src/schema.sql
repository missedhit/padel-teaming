-- Idempotent: runs at every boot.
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  pass_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists auth_tokens (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
create index if not exists auth_tokens_user on auth_tokens(user_id);

create table if not exists groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  invite_code text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists memberships (
  group_id uuid not null references groups(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index if not exists memberships_user on memberships(user_id);

create table if not exists roster_players (
  group_id uuid not null references groups(id) on delete cascade,
  key text not null,
  name text not null,
  rating real,
  primary key (group_id, key)
);

-- A live session holds the whole plan document; an ended one keeps the compact record.
create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references groups(id) on delete cascade,
  status text not null check (status in ('live', 'ended')),
  doc jsonb,
  rev integer not null default 1,
  share_token text not null unique,
  record jsonb,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create unique index if not exists sessions_one_live on sessions(group_id) where status = 'live';
create unique index if not exists sessions_record_id on sessions(group_id, (record->>'id')) where record is not null;

-- Players linked to accounts: a stable id (survives a rename), the linked member, former names.
alter table roster_players add column if not exists id uuid not null default gen_random_uuid();
alter table roster_players add column if not exists user_id uuid references users(id) on delete set null;
alter table roster_players add column if not exists aliases text[] not null default '{}';
create unique index if not exists roster_players_id on roster_players(id);
create unique index if not exists roster_players_user on roster_players(group_id, user_id) where user_id is not null;
