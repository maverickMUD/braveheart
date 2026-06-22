-- Wallace Mazda Intelligence — Schema v3
-- Adds full pipeline tracking to the leads table
-- Run via: Supabase Dashboard → SQL Editor

-- ─── Extend leads table ───────────────────────────────────────────────────────

alter table leads
  add column if not exists vin_status       text,           -- Raw VinSolutions status (Working, New, etc.)
  add column if not exists pipeline_stage   text,           -- Normalized: new|contacted|working|appointment|closed_won|closed_lost
  add column if not exists salesperson      text,           -- Assigned salesperson name
  add column if not exists last_activity_at timestamptz,    -- Last activity/note date from VinSolutions
  add column if not exists updated_at       timestamptz default now();

-- Allow updating the status on conflict (pipeline.js upserts by vinsolutions_lead_id)
create index if not exists leads_pipeline_stage   on leads (pipeline_stage);
create index if not exists leads_vin_status       on leads (vin_status);
create index if not exists leads_salesperson      on leads (salesperson);
create index if not exists leads_last_activity_at on leads (last_activity_at desc);
create index if not exists leads_updated_at       on leads (updated_at desc);
create index if not exists leads_created_at       on leads (created_at desc);
