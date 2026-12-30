-- Example schema: a small agency base (Clients, People, Projects, Tasks)
-- redesigned for Postgres. Safe to run more than once.
--
-- Airtable concept            -> what it becomes here
-- Record ID (rec...)          -> uuid primary key + legacy_id (the upsert key)
-- Linked record, one to many  -> foreign key            (projects.client_id)
-- Linked record, many to many -> join table             (project_members)
-- Single select               -> enum                   (project_status)
-- Multiple select             -> text[]                 (projects.tags)
-- Lookup                      -> join in a view         (project_summary.client_name)
-- Rollup / count              -> aggregate in a view    (hours_logged, project_count)
-- Formula                     -> SQL expression         (hours_remaining)
-- Attachment                  -> Storage + files table  (project_files)

do $$ begin
  create type client_status as enum ('active', 'paused', 'former');
exception when duplicate_object then null; end $$;

do $$ begin
  create type project_status as enum ('planned', 'in_progress', 'done');
exception when duplicate_object then null; end $$;

do $$ begin
  create type task_status as enum ('todo', 'doing', 'done');
exception when duplicate_object then null; end $$;

create table if not exists clients (
  id          uuid primary key default gen_random_uuid(),
  legacy_id   text not null unique,          -- the Airtable record ID
  name        text not null,
  email       text,
  website     text,
  status      client_status not null default 'active',
  created_at  timestamptz not null default now()
);

create table if not exists people (
  id          uuid primary key default gen_random_uuid(),
  legacy_id   text not null unique,
  name        text not null,
  email       text,
  role        text,
  created_at  timestamptz not null default now()
);

create table if not exists projects (
  id            uuid primary key default gen_random_uuid(),
  legacy_id     text not null unique,
  name          text not null,
  client_id     uuid references clients (id),   -- was: linked record "Client"
  status        project_status not null default 'planned',
  start_date    date,
  budget_hours  numeric(10, 2),
  tags          text[] not null default '{}',   -- was: multiple select "Tags"
  created_at    timestamptz not null default now()
);
create index if not exists projects_client_id_idx on projects (client_id);

-- was: linked record "Team" (allow multiple) on Projects
create table if not exists project_members (
  project_id  uuid not null references projects (id) on delete cascade,
  person_id   uuid not null references people (id) on delete cascade,
  primary key (project_id, person_id)
);

create table if not exists tasks (
  id           uuid primary key default gen_random_uuid(),
  legacy_id    text not null unique,
  title        text not null,
  project_id   uuid references projects (id),   -- was: linked record "Project"
  assignee_id  uuid references people (id),     -- was: linked record "Assignee"
  status       task_status not null default 'todo',
  hours        numeric(10, 2) not null default 0,
  due_date     date,
  done         boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists tasks_project_id_idx on tasks (project_id);
create index if not exists tasks_assignee_id_idx on tasks (assignee_id);

-- was: attachment field "Brief" on Projects. The bytes live in Supabase
-- Storage; this table records where, and which project they belong to.
create table if not exists project_files (
  id            uuid primary key default gen_random_uuid(),
  legacy_id     text not null unique,           -- the Airtable attachment ID (att...)
  project_id    uuid not null references projects (id) on delete cascade,
  bucket        text not null,
  path          text not null,
  filename      text not null,
  content_type  text,
  size_bytes    bigint,
  created_at    timestamptz not null default now()
);

-- Lookups, rollups and formulas are derived, never copied.
-- security_invoker makes the views respect the caller's row-level security.
create or replace view project_summary with (security_invoker = true) as
select
  p.id,
  p.legacy_id,
  p.name,
  c.name                                           as client_name,     -- lookup
  count(t.id)                                      as task_count,      -- count
  coalesce(sum(t.hours), 0)                        as hours_logged,    -- rollup
  p.budget_hours - coalesce(sum(t.hours), 0)       as hours_remaining  -- formula
from projects p
left join clients c on c.id = p.client_id
left join tasks t on t.project_id = p.id
group by p.id, c.name;

create or replace view client_summary with (security_invoker = true) as
select
  c.id,
  c.legacy_id,
  c.name,
  count(p.id) as project_count                                         -- count
from clients c
left join projects p on p.client_id = c.id
group by c.id;

-- On Supabase every table in the public schema is reachable through the API.
-- Turn row-level security on now, with no policies, so nothing is exposed
-- until you write the access model down. The migration connects directly to
-- Postgres as the owner, which is not affected.
alter table clients         enable row level security;
alter table people          enable row level security;
alter table projects        enable row level security;
alter table project_members enable row level security;
alter table tasks           enable row level security;
alter table project_files   enable row level security;
