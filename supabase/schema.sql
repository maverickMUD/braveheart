-- Wallace Mazda Intelligence — Supabase Schema

create table if not exists emails (
  id           uuid primary key default gen_random_uuid(),
  gmail_id     text unique,                 -- null for vinsolutions_lead / vinsolutions_text
  from_address text,
  from_name    text,
  subject      text,
  body_text    text,
  received_at  timestamptz,
  source       text,                        -- 'gmail' | 'vinsolutions_lead' | 'vinsolutions_text'
  raw_json     jsonb,
  created_at   timestamptz default now()
);

-- Index for incremental sync queries (last received_at per source)
create index if not exists emails_source_received_at on emails (source, received_at desc);

create table if not exists leads (
  id                    uuid primary key default gen_random_uuid(),
  email_id              uuid references emails(id),
  vinsolutions_lead_id  text unique,
  customer_name         text,
  customer_email        text,
  customer_phone        text,
  vehicle_interest      text,
  lead_source           text,
  status                text default 'new',  -- new, contacted, working, closed
  created_at            timestamptz default now()
);

create table if not exists rankings (
  id                uuid primary key default gen_random_uuid(),
  email_id          uuid references emails(id),
  importance_score  integer,                 -- 0-100
  urgency_score     integer,                 -- 0-100
  is_sales_lead     boolean default false,
  priority_label    text,                    -- 'HOT', 'HIGH', 'MED', 'LOW'
  ai_summary        text,
  suggested_action  text,
  market_context    text,                    -- Stuart FL market data that influenced score
  ranked_at         timestamptz default now()
);

create table if not exists actions (
  id              uuid primary key default gen_random_uuid(),
  email_id        uuid references emails(id),
  action_type     text,                      -- 'reply_draft', 'crm_update', 'flag', 'dismiss'
  action_payload  jsonb,
  status          text default 'pending',    -- pending, applied, dismissed
  created_by      text default 'ai',
  created_at      timestamptz default now()
);
