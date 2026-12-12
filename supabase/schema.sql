-- AlgoMetis v11: the two tables for STORAGE=supabase (hosted Postgres on Supabase's free tier).
-- Run this once in your Supabase project: Dashboard → SQL Editor → New query → paste → Run.
-- It is safe to run again (every statement is "if not exists").

-- One row per student: their whole profile (plan, calendar, preferences, quiz history…) as JSON.
create table if not exists public.profiles (
  id         text primary key,
  data       jsonb not null,
  updated_at timestamptz not null default now()
);

-- Small documents: paused conversations and quiz answer keys (ns = 'checkpoints'),
-- agent run traces (ns = 'runs'). The server prunes old ones.
create table if not exists public.docs (
  ns       text   not null,
  k        text   not null,
  saved_at bigint not null,
  data     jsonb  not null,
  primary key (ns, k)
);
create index if not exists docs_by_age on public.docs (ns, saved_at);

-- Row level security ON with no policies: the public "anon" key can read or write nothing.
-- Only the server, using a secret key (SUPABASE_SECRET_KEY = sb_secret_…, or the legacy service_role
-- key), can. Never put that key in the browser or in a public repository.
alter table public.profiles enable row level security;
alter table public.docs enable row level security;

-- v13: AI-generated algorithms from the Algorithm Builder agent. Kept apart from the 22 verified
-- built-ins (shared/registry.js). Every row passed the verification gate; status is
--   pending  (visible only to the student who triggered it; created_by is a salted hash, not their id)
--   approved (visible to everyone, after an admin approves it: POST /api/admin/generated/:id/approve)
--   rejected (hidden, kept so the same request is not rebuilt in a loop)
-- data holds the spec (including the generator source), the verification results and a sample run.
create table if not exists public.generated_algorithms (
  id         text   primary key,
  canonical  text   not null,
  status     text   not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_by text,
  saved_at   bigint not null,
  data       jsonb  not null
);
-- one live algorithm per canonical name (duplicates are removed by name)
create unique index if not exists generated_algorithms_canonical on public.generated_algorithms (canonical) where status <> 'rejected';
create index if not exists generated_algorithms_by_status on public.generated_algorithms (status, saved_at);
alter table public.generated_algorithms enable row level security;
