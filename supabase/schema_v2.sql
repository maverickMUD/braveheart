-- Wallace Mazda Intelligence — Migration v2
-- Run this in the Supabase SQL editor after schema.sql has been applied.

create table if not exists ingestion_runs (
  id                uuid primary key default gen_random_uuid(),
  source            text not null,      -- 'gmail' | 'vinsolutions_lead' | 'vinsolutions_text'
  started_at        timestamptz default now(),
  finished_at       timestamptz,
  status            text not null,      -- 'running' | 'success' | 'failed' | 'partial'
  records_fetched   integer default 0,
  records_new       integer default 0,
  records_existing  integer default 0,
  error_message     text,
  duration_ms       integer
);

create index if not exists ingestion_runs_source_started_at
  on ingestion_runs (source, started_at desc);
