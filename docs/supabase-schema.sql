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
