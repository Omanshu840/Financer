-- =============================================================================
-- Access control (TRD §11). RLS on every exposed table + explicit grants.
-- Supabase grants broad default privileges in `public`; we revoke everything
-- first and grant back only what the access matrix allows.
-- =============================================================================

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all tables in schema private from anon, authenticated, public;

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema private revoke execute on functions from public, anon, authenticated;

-- service_role (Edge Functions) uses RPCs; give it table access for its own reads.
grant select, insert, update, delete on all tables in schema public to service_role;
grant select, insert, update, delete on all tables in schema private to service_role;

alter table public.profiles enable row level security;
alter table public.accounts enable row level security;
alter table public.merchants enable row level security;
alter table public.merchant_aliases enable row level security;
alter table public.categories enable row level security;
alter table public.transactions enable row level security;
alter table public.ingestion_events enable row level security;
alter table public.ingestion_deliveries enable row level security;
alter table public.ingestion_parse_results enable row level security;
alter table public.transaction_sources enable row level security;
alter table public.review_items enable row level security;
alter table public.budgets enable row level security;
alter table public.transaction_audit enable row level security;
alter table private.ingestion_tokens enable row level security;
alter table private.rate_counters enable row level security;

-- Profiles: read own; update restricted settings only (column grants).
grant select on public.profiles to authenticated;
grant update (display_name, default_currency, reporting_timezone, persistent_cache_enabled,
              retain_message_text, message_retention_days) on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated using (user_id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Accounts: own CRUD (no hard delete — archive instead).
grant select, insert on public.accounts to authenticated;
grant update (name, account_type, institution, masked_identifier, currency, archived_at) on public.accounts to authenticated;
create policy accounts_select on public.accounts for select to authenticated using (user_id = (select auth.uid()));
create policy accounts_insert on public.accounts for insert to authenticated with check (user_id = (select auth.uid()));
create policy accounts_update on public.accounts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Merchants: global read-only registry.
grant select on public.merchants to authenticated;
create policy merchants_select on public.merchants for select to authenticated using (active);

-- Merchant aliases: read global + own; write own normalized-exact only.
grant select, insert, delete on public.merchant_aliases to authenticated;
grant update (active, priority) on public.merchant_aliases to authenticated;
create policy aliases_select on public.merchant_aliases for select to authenticated
  using (user_id is null or user_id = (select auth.uid()));
create policy aliases_insert on public.merchant_aliases for insert to authenticated
  with check (user_id = (select auth.uid()) and match_type = 'normalized_exact');
create policy aliases_update on public.merchant_aliases for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy aliases_delete on public.merchant_aliases for delete to authenticated using (user_id = (select auth.uid()));

-- Categories: own CRUD (archive instead of delete).
grant select, insert on public.categories to authenticated;
grant update (name, parent_id, color, icon, archived_at) on public.categories to authenticated;
create policy categories_select on public.categories for select to authenticated using (user_id = (select auth.uid()));
create policy categories_insert on public.categories for insert to authenticated with check (user_id = (select auth.uid()));
create policy categories_update on public.categories for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Transactions: read own; writes only through controlled mutation RPCs.
grant select on public.transactions to authenticated;
create policy transactions_select on public.transactions for select to authenticated using (user_id = (select auth.uid()));

-- Ingestion events: own sanitized records, read-only.
grant select on public.ingestion_events to authenticated;
create policy ingestion_events_select on public.ingestion_events for select to authenticated using (user_id = (select auth.uid()));

-- Parse history: read-only.
grant select on public.ingestion_parse_results to authenticated;
create policy parse_results_select on public.ingestion_parse_results for select to authenticated using (user_id = (select auth.uid()));

-- Ingestion deliveries: no browser access at all (RLS on, no policies, no grants).

-- Transaction sources: read own.
grant select on public.transaction_sources to authenticated;
create policy transaction_sources_select on public.transaction_sources for select to authenticated using (user_id = (select auth.uid()));

-- Review items: read own; writes through resolution RPC.
grant select on public.review_items to authenticated;
create policy review_items_select on public.review_items for select to authenticated using (user_id = (select auth.uid()));

-- Budgets: own CRUD.
grant select, insert, delete on public.budgets to authenticated;
grant update (amount_minor) on public.budgets to authenticated;
create policy budgets_select on public.budgets for select to authenticated using (user_id = (select auth.uid()));
create policy budgets_insert on public.budgets for insert to authenticated with check (user_id = (select auth.uid()));
create policy budgets_update on public.budgets for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy budgets_delete on public.budgets for delete to authenticated using (user_id = (select auth.uid()));

-- Audit: read own.
grant select on public.transaction_audit to authenticated;
create policy audit_select on public.transaction_audit for select to authenticated using (user_id = (select auth.uid()));
