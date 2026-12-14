-- =============================================================================
-- Finance Tracker — core schema (TRD §10)
-- Amounts: non-negative bigint minor units. Direction comes from `kind`.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------
create type public.account_type as enum ('bank', 'credit_card', 'wallet', 'cash', 'unknown');
create type public.txn_kind as enum ('expense', 'income', 'refund', 'transfer');
create type public.txn_status as enum ('confirmed', 'needs_review', 'excluded');
create type public.txn_source as enum ('sms', 'manual', 'csv');
create type public.date_precision as enum ('exact', 'date_only', 'received_fallback', 'unknown');
create type public.date_source as enum ('message', 'user', 'received_time');
create type public.processing_status as enum ('processed', 'review', 'ignored', 'duplicate', 'failed');
create type public.confidence_level as enum ('high', 'medium', 'low');
create type public.review_state as enum ('open', 'resolved', 'dismissed');
create type public.alias_match_type as enum ('exact', 'normalized_exact', 'regex');
create type public.actor_type as enum ('user', 'parser', 'system');

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create or replace function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function private.forbid_owner_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'ownership cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- profiles
-- -----------------------------------------------------------------------------
create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 80),
  default_currency char(3) not null default 'INR' check (default_currency ~ '^[A-Z]{3}$'),
  reporting_timezone text not null default 'Asia/Kolkata',
  persistent_cache_enabled boolean not null default false,
  retain_message_text boolean not null default true,
  message_retention_days int not null default 30 check (message_retention_days between 0 and 365),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function private.validate_timezone() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform now() at time zone new.reporting_timezone;
  return new;
exception when others then
  raise exception 'invalid reporting_timezone: %', new.reporting_timezone using errcode = '22023';
end $$;

create trigger profiles_tz before insert or update of reporting_timezone on public.profiles
  for each row execute function private.validate_timezone();

-- -----------------------------------------------------------------------------
-- accounts
-- -----------------------------------------------------------------------------
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  account_type public.account_type not null default 'unknown',
  institution text check (char_length(institution) <= 60),
  -- Partial identifier only (last 4 digits at most).
  masked_identifier text check (masked_identifier ~ '^[0-9]{3,4}$'),
  currency char(3) not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create unique index accounts_identity on public.accounts (user_id, coalesce(institution, ''), masked_identifier, account_type)
  where masked_identifier is not null and archived_at is null;

-- -----------------------------------------------------------------------------
-- merchants (global registry) and aliases
-- -----------------------------------------------------------------------------
create table public.merchants (
  id uuid primary key default gen_random_uuid(),
  canonical_name text not null unique,
  -- 'commerce' | 'food_delivery' | 'quick_commerce' | 'bill_payment' ...
  platform_type text not null default 'commerce',
  -- Name of the user category suggested for this merchant (matched by name).
  category_hint text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.merchant_aliases (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants (id) on delete cascade,
  user_id uuid references auth.users (id) on delete cascade,
  match_type public.alias_match_type not null,
  pattern text not null check (char_length(pattern) between 1 and 120),
  priority int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Users may only create normalized exact mappings (no user-supplied regex).
  constraint user_alias_no_regex check (user_id is null or match_type <> 'regex')
);
create unique index merchant_aliases_unique on public.merchant_aliases (coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid), match_type, lower(pattern));

-- -----------------------------------------------------------------------------
-- categories
-- -----------------------------------------------------------------------------
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  parent_id uuid,
  color text check (color ~ '^#[0-9a-fA-F]{6}$'),
  icon text check (char_length(icon) <= 30),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (parent_id, user_id) references public.categories (id, user_id)
);
create unique index categories_name on public.categories (user_id, lower(name)) where archived_at is null;

-- -----------------------------------------------------------------------------
-- transactions
-- -----------------------------------------------------------------------------
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind public.txn_kind not null,
  amount_minor bigint not null check (amount_minor >= 0),
  currency char(3) not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  occurred_at timestamptz,
  date_precision public.date_precision not null default 'unknown',
  date_source public.date_source not null default 'user',
  account_id uuid,
  counterparty_account_id uuid,
  merchant_id uuid references public.merchants (id),
  merchant_label text check (char_length(merchant_label) <= 120),
  category_id uuid,
  status public.txn_status not null default 'confirmed',
  source public.txn_source not null,
  original_transaction_id uuid,
  external_reference_hash text,
  dedupe_key text,
  import_batch_id uuid,
  notes text check (char_length(notes) <= 1000),
  revision int not null default 1,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (account_id, user_id) references public.accounts (id, user_id),
  foreign key (counterparty_account_id, user_id) references public.accounts (id, user_id),
  foreign key (category_id, user_id) references public.categories (id, user_id),
  foreign key (original_transaction_id, user_id) references public.transactions (id, user_id),
  constraint confirmed_amount_positive check (status <> 'confirmed' or kind = 'transfer' or amount_minor > 0),
  constraint transfer_accounts_differ check (account_id is null or counterparty_account_id is null or account_id <> counterparty_account_id),
  constraint counterparty_only_transfer check (counterparty_account_id is null or kind = 'transfer'),
  constraint refund_link_only_refund check (original_transaction_id is null or kind = 'refund'),
  constraint confirmed_needs_date check (status <> 'confirmed' or occurred_at is not null)
);

create unique index transactions_dedupe on public.transactions (user_id, dedupe_key) where dedupe_key is not null;
create index transactions_by_time on public.transactions (user_id, occurred_at desc, id desc);
create index transactions_by_status on public.transactions (user_id, status);
create index transactions_by_merchant on public.transactions (user_id, merchant_id, occurred_at);
create index transactions_by_category on public.transactions (user_id, category_id, occurred_at);
create index transactions_refunds on public.transactions (original_transaction_id) where original_transaction_id is not null;

-- Refunds may only link to expenses (composite FK already enforces same owner).
create or replace function private.check_refund_link() returns trigger
language plpgsql set search_path = '' as $$
declare v_kind public.txn_kind;
begin
  if new.original_transaction_id is not null then
    select kind into v_kind from public.transactions where id = new.original_transaction_id and user_id = new.user_id;
    if v_kind is distinct from 'expense' then
      raise exception 'refunds must link to an expense owned by the same user' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

create trigger transactions_refund_link before insert or update of original_transaction_id on public.transactions
  for each row execute function private.check_refund_link();

-- -----------------------------------------------------------------------------
-- ingestion
-- -----------------------------------------------------------------------------
create table public.ingestion_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id text not null check (char_length(device_id) between 1 and 64),
  source_type text not null,
  sender_label text check (char_length(sender_label) <= 60),
  sender_verified boolean not null default false,
  captured_at timestamptz not null,
  received_at timestamptz not null default now(),
  message_time timestamptz,
  sanitized_body text check (char_length(sanitized_body) <= 8000),
  message_fingerprint text not null,
  parser_id text,
  parser_version text,
  processing_status public.processing_status not null,
  reason_code text,
  confidence_level public.confidence_level,
  parse_snapshot jsonb not null default '{}'::jsonb,
  request_id uuid not null,
  shortcut_version text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index ingestion_events_by_received on public.ingestion_events (user_id, received_at desc);
create index ingestion_events_by_fingerprint on public.ingestion_events (user_id, message_fingerprint);
create index ingestion_events_by_device on public.ingestion_events (user_id, device_id, received_at desc);

create table public.ingestion_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id text not null,
  token_id uuid not null,
  client_event_id uuid not null,
  payload_hash text not null,
  ingestion_event_id uuid,
  stored_response jsonb not null,
  received_at timestamptz not null default now(),
  unique (device_id, client_event_id),
  foreign key (ingestion_event_id, user_id) references public.ingestion_events (id, user_id) on delete set null (ingestion_event_id)
);
create index ingestion_deliveries_token_day on public.ingestion_deliveries (token_id, received_at desc);

-- Every parse ever produced for an event (reprocessing preserves history).
create table public.ingestion_parse_results (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  ingestion_event_id uuid not null,
  parser_id text not null,
  parser_version text not null,
  result jsonb not null,
  actor_type public.actor_type not null default 'parser',
  created_at timestamptz not null default now(),
  foreign key (ingestion_event_id, user_id) references public.ingestion_events (id, user_id) on delete cascade
);
create index ingestion_parse_results_event on public.ingestion_parse_results (ingestion_event_id, created_at desc);

create table public.transaction_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  transaction_id uuid not null,
  ingestion_event_id uuid not null,
  created_at timestamptz not null default now(),
  unique (transaction_id, ingestion_event_id),
  foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete cascade,
  foreign key (ingestion_event_id, user_id) references public.ingestion_events (id, user_id) on delete cascade
);
create index transaction_sources_event on public.transaction_sources (ingestion_event_id);

create table public.review_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  ingestion_event_id uuid,
  transaction_id uuid,
  reason_code text not null,
  candidate_transaction_ids uuid[] not null default '{}',
  state public.review_state not null default 'open',
  resolution text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (ingestion_event_id, user_id) references public.ingestion_events (id, user_id) on delete cascade,
  foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete set null (transaction_id)
);
create index review_items_by_state on public.review_items (user_id, state, created_at);

-- Token secrets live in a non-exposed schema (TRD §10.12).
create table private.ingestion_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id text not null check (device_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  label text not null check (char_length(label) between 1 and 60),
  token_prefix text not null unique,
  token_hash text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz
);
create index ingestion_tokens_user on private.ingestion_tokens (user_id);

-- Shared persisted rate-limit state (not process-local memory).
create table private.rate_counters (
  token_id uuid not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (token_id, window_start)
);

-- -----------------------------------------------------------------------------
-- budgets and audit
-- -----------------------------------------------------------------------------
create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  category_id uuid not null,
  month_start date not null check (extract(day from month_start) = 1),
  currency char(3) not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint not null check (amount_minor > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, category_id, month_start, currency),
  foreign key (category_id, user_id) references public.categories (id, user_id) on delete cascade
);

create table public.transaction_audit (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  transaction_id uuid not null,
  actor_type public.actor_type not null,
  action text not null,
  changed_fields jsonb not null default '{}'::jsonb,
  request_id uuid,
  created_at timestamptz not null default now(),
  foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete cascade
);
create index transaction_audit_txn on public.transaction_audit (transaction_id, created_at);

-- -----------------------------------------------------------------------------
-- Triggers: updated_at + immutable ownership
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['profiles','accounts','merchants','merchant_aliases','categories','transactions',
                           'ingestion_events','review_items','budgets'] loop
    execute format('create trigger %I_touch before update on public.%I for each row execute function private.touch_updated_at()', t, t);
  end loop;
  foreach t in array array['accounts','merchant_aliases','categories','transactions','ingestion_events',
                           'review_items','budgets','transaction_sources','transaction_audit','ingestion_parse_results'] loop
    execute format('create trigger %I_owner before update on public.%I for each row execute function private.forbid_owner_change()', t, t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- New user bootstrap: profile + default categories
-- -----------------------------------------------------------------------------
create or replace function private.bootstrap_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)))
  on conflict do nothing;

  insert into public.categories (user_id, name, color, icon)
  select new.id, c.name, c.color, c.icon
  from (values
    -- Colors follow the validated categorical order (dataviz reference palette);
    -- identity is always also carried by name + icon, never color alone.
    ('Food delivery', '#2a78d6', 'bag'),
    ('Groceries',     '#eb6834', 'cart'),
    ('Shopping',      '#1baf7a', 'shirt'),
    ('Transport',     '#eda100', 'bus'),
    ('Bills',         '#e87ba4', 'bolt'),
    ('Entertainment', '#008300', 'film'),
    ('Other',         '#6250d6', 'dots'),
    ('Uncategorized', '#8a8f98', 'question')
  ) as c(name, color, icon)
  on conflict do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.bootstrap_user();
