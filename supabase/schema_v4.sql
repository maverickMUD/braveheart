-- Wallace Mazda Intelligence — Schema v4
-- Automotive Mastermind equity & private-incentive prospects + outreach cadence.
-- Run AFTER schema.sql / v2 / v3, via Supabase Dashboard → SQL Editor.
--
-- Design note: this is a SEPARATE table from `leads` on purpose. The Mastermind
-- data model (BPS, equity, private incentives, replacement payments, cadence) is
-- materially different from the VinSolutions pipeline, and we don't want to risk
-- the live pipeline view. Dedupe against leads/emails happens by email/phone in
-- the importer, but storage stays isolated.

create table if not exists equity_prospects (
  id                    uuid primary key default gen_random_uuid(),
  list_type             text not null,          -- 'loyalty' | 'incentive' | 'both'
  -- identity
  first_name            text,
  last_name             text,
  full_name             text,
  email                 text,
  phone_home            text,
  phone_mobile          text,
  city                  text,
  state                 text,
  zip                   text,
  -- assignment
  mastermind_assignee   text,                   -- raw CSV value (e.g. 'Orphan Mastermind')
  is_orphan             boolean default false,
  assigned_to           text,                   -- our salesperson once claimed
  sold_by               text,                   -- original 'Sold By' (incentive list)
  -- current vehicle
  current_year          int,
  current_make          text,
  current_model         text,
  current_trim          text,
  current_vin           text,
  current_payment       numeric,
  -- target / replacement vehicle
  target_year           int,
  target_make           text,
  target_model          text,
  target_trim           text,
  target_vin            text,
  replacement_payment   numeric,
  payment_delta         numeric,                -- replacement_payment - current_payment (negative = cheaper)
  -- mastermind signals
  bps                   int,                    -- 0-100 Behavior Prediction Score
  deal_type             text,                   -- Lease | Finance | Cash
  deal_status           text,                   -- loyalty list: Attempted | Contacted | Negotiating | Not Contacted
  contract_end_date     date,
  -- private incentive
  incentive_amount      numeric,
  incentive_start_date  date,
  incentive_expiration  date,
  redemption_code       text,
  showroom_link         text,
  -- derived scoring / segmentation
  segment               text,                   -- incentive_expiring | payment_down | upgrade_cx5_cx50 | loyalty_rebuy | incentive_upgrade | equity_upgrade
  priority_score        numeric default 0,
  priority_tier         text,                   -- NOW | HOT | WARM | NURTURE
  spanish_candidate     boolean default false,  -- St. Lucie / Fort Pierce / Okeechobee heuristic
  -- compliance
  email_consent         boolean default true,   -- existing-customer relationship; suppress to opt out
  sms_consent           boolean default false,  -- TCPA: false until express written consent recorded
  do_not_contact        boolean default false,
  -- cadence lifecycle
  cadence_step          int default 0,          -- index into the cadence sequence
  next_touch_at         timestamptz,
  last_touch_at         timestamptz,
  status                text default 'new',     -- new | working | appointment | sold | lost | expired
  -- bookkeeping
  source_file           text,
  dedupe_key            text not null,
  raw_json              jsonb,
  created_at            timestamptz default now(),
  updated_at            timestamptz default now()
);

create unique index if not exists equity_prospects_dedupe   on equity_prospects (dedupe_key);
create index if not exists equity_prospects_tier            on equity_prospects (priority_tier);
create index if not exists equity_prospects_segment         on equity_prospects (segment);
create index if not exists equity_prospects_expiration      on equity_prospects (incentive_expiration);
create index if not exists equity_prospects_next_touch      on equity_prospects (next_touch_at);
create index if not exists equity_prospects_orphan          on equity_prospects (is_orphan);
create index if not exists equity_prospects_status          on equity_prospects (status);
create index if not exists equity_prospects_score           on equity_prospects (priority_score desc);

create table if not exists outreach_touches (
  id            uuid primary key default gen_random_uuid(),
  prospect_id   uuid references equity_prospects(id) on delete cascade,
  channel       text,                           -- call | text | email | mail
  step          int,                            -- cadence step number at time of touch
  status        text default 'completed',       -- planned | completed | skipped | failed
  outcome       text,                           -- no_answer | left_vm | connected | replied | appointment | opt_out | sent
  notes         text,
  scheduled_for timestamptz,
  completed_at  timestamptz default now(),
  created_by    text default 'user',
  created_at    timestamptz default now()
);

create index if not exists outreach_touches_prospect on outreach_touches (prospect_id, created_at desc);
