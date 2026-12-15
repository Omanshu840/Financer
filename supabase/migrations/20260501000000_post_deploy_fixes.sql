-- =============================================================================
-- Fixes after the first production deploy
--
-- 1. Accounts created from SMS are named "XX1234" (was "<sender label> ••1234",
--    which showed the Shortcut's generic "iOS message trigger" label).
-- 2. Users created before the migrations ran never got a profile or default
--    categories (the bootstrap trigger didn't exist yet), so every transaction
--    showed category "None". Backfill them, and give the app an idempotent RPC
--    to repair the signed-in user if that ever happens again.
-- =============================================================================

-- ---- 1. Account naming ---------------------------------------------------------
create or replace function public.svc_ingest_commit(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (p ->> 'user_id')::uuid;
  v_device text := p ->> 'device_id';
  v_client_event uuid := (p ->> 'client_event_id')::uuid;
  v_request uuid := (p ->> 'request_id')::uuid;
  v_disposition text := p ->> 'disposition';
  v_txn jsonb := p -> 'txn';
  v_existing record;
  v_event_id uuid;
  v_status public.processing_status;
  v_reason text := p ->> 'reason_code';
  v_txn_id uuid;
  v_txn_ids uuid[] := '{}';
  v_review_id uuid;
  v_account_id uuid;
  v_category_id uuid;
  v_dedupe text;
  v_amount bigint;
  v_kind public.txn_kind;
  v_occurred timestamptz;
  v_candidates uuid[] := '{}';
  v_dup_of uuid;
  v_txn_status public.txn_status;
  v_received timestamptz := now();
  v_response jsonb;
begin
  -- Serialise concurrent deliveries of the same event and the same strong identity.
  perform pg_advisory_xact_lock(hashtextextended(v_device || ':' || v_client_event::text, 0));
  if v_txn ? 'dedupe_key' and v_txn ->> 'dedupe_key' is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_user::text || ':' || (v_txn ->> 'dedupe_key'), 1));
  end if;

  -- Layer 1: exact request retry.
  select d.payload_hash, d.stored_response into v_existing
  from public.ingestion_deliveries d where d.device_id = v_device and d.client_event_id = v_client_event;
  if found then
    if v_existing.payload_hash = p ->> 'payload_hash' then
      return jsonb_build_object('http_status', 200, 'receipt', v_existing.stored_response);
    end if;
    return jsonb_build_object('http_status', 409, 'error', 'client_event_id_reused');
  end if;

  v_status := case v_disposition
                when 'confirmed' then 'processed'
                when 'review' then 'review'
                else 'ignored' end;

  insert into public.ingestion_events (
    user_id, device_id, source_type, sender_label, sender_verified, captured_at, received_at, message_time,
    sanitized_body, message_fingerprint, parser_id, parser_version, processing_status, reason_code,
    confidence_level, parse_snapshot, request_id, shortcut_version)
  values (
    v_user, v_device, p ->> 'source_type', p ->> 'sender_label', coalesce((p ->> 'sender_verified')::boolean, false),
    (p ->> 'captured_at')::timestamptz, v_received, (p ->> 'message_time')::timestamptz,
    case when v_disposition = 'rejected' then null else p ->> 'sanitized_body' end,
    p ->> 'message_fingerprint', p ->> 'parser_id', p ->> 'parser_version', v_status, v_reason,
    (p ->> 'confidence_level')::public.confidence_level,
    case when v_disposition = 'rejected' then jsonb_build_object('rejected', true) else coalesce(p -> 'parse', '{}'::jsonb) end,
    v_request, p ->> 'shortcut_version')
  returning id into v_event_id;

  if v_disposition <> 'rejected' then
    insert into public.ingestion_parse_results (user_id, ingestion_event_id, parser_id, parser_version, result)
    values (v_user, v_event_id, coalesce(p ->> 'parser_id', 'unknown'), coalesce(p ->> 'parser_version', '0'),
            coalesce(p -> 'parse', '{}'::jsonb));
  end if;

  if v_disposition in ('confirmed', 'review') and v_txn is not null then
    v_amount := nullif(v_txn ->> 'amount_minor', '')::bigint;
    v_kind := nullif(v_txn ->> 'kind', '')::public.txn_kind;
    v_occurred := nullif(v_txn ->> 'occurred_at', '')::timestamptz;
    v_dedupe := nullif(v_txn ->> 'dedupe_key', '');

    -- Layer 2: strong identity.
    if v_dedupe is not null then
      select id, kind, amount_minor into v_existing from public.transactions
      where user_id = v_user and dedupe_key = v_dedupe;
      if found then
        insert into public.transaction_sources (user_id, transaction_id, ingestion_event_id)
        values (v_user, v_existing.id, v_event_id) on conflict do nothing;
        if v_existing.kind is distinct from v_kind or v_existing.amount_minor is distinct from v_amount then
          v_status := 'review';
          v_reason := 'dedupe_conflict';
          insert into public.review_items (user_id, ingestion_event_id, reason_code, candidate_transaction_ids)
          values (v_user, v_event_id, v_reason, array[v_existing.id]) returning id into v_review_id;
        else
          v_status := 'duplicate';
          v_reason := 'strong_identity_match';
        end if;
        v_txn_ids := array[v_existing.id];
        v_disposition := 'attached';
      end if;
    end if;

    if v_disposition in ('confirmed', 'review') then
      -- Exact-message fingerprint with the same stable message time → duplicate.
      if (p ->> 'message_time') is not null then
        select ts.transaction_id into v_dup_of
        from public.ingestion_events e
        join public.transaction_sources ts on ts.ingestion_event_id = e.id
        where e.user_id = v_user and e.id <> v_event_id
          and e.message_fingerprint = p ->> 'message_fingerprint'
          and e.message_time = (p ->> 'message_time')::timestamptz
        limit 1;
        if v_dup_of is not null then
          insert into public.transaction_sources (user_id, transaction_id, ingestion_event_id)
          values (v_user, v_dup_of, v_event_id) on conflict do nothing;
          v_status := 'duplicate';
          v_reason := 'fingerprint_and_time_match';
          v_txn_ids := array[v_dup_of];
          v_disposition := 'attached';
        end if;
      end if;
    end if;

    if v_disposition in ('confirmed', 'review') then
      -- Layer 3: heuristic candidates — never auto-merged, only routed to review.
      select coalesce(array_agg(t.id), '{}') into v_candidates from (
        select t.id from public.transactions t
        where t.user_id = v_user and t.deleted_at is null and t.amount_minor = v_amount
          and t.currency = coalesce(v_txn ->> 'currency', 'INR') and t.kind = v_kind
          and v_occurred is not null and t.occurred_at between v_occurred - interval '15 minutes' and v_occurred + interval '15 minutes'
          -- Different strong references prove distinct purchases (e.g. two equal Zepto orders).
          and not (t.external_reference_hash is not null and (v_txn ->> 'external_reference_hash') is not null
                   and t.external_reference_hash <> (v_txn ->> 'external_reference_hash'))
        union
        select ts.transaction_id from public.ingestion_events e
        join public.transaction_sources ts on ts.ingestion_event_id = e.id
        join public.transactions t2 on t2.id = ts.transaction_id and t2.deleted_at is null
        where e.user_id = v_user and e.id <> v_event_id and e.message_fingerprint = p ->> 'message_fingerprint'
          and e.received_at > v_received - interval '30 minutes'
        limit 10
      ) t;
      if array_length(v_candidates, 1) > 0 then
        v_disposition := 'review';
        v_status := 'review';
        v_reason := coalesce(v_reason, 'possible_duplicate');
      end if;

      -- Account: evidence-based partial identifier only.
      if v_txn -> 'account' ->> 'last4' is not null then
        select a.id into v_account_id from public.accounts a
        where a.user_id = v_user and a.archived_at is null and a.masked_identifier = v_txn -> 'account' ->> 'last4'
        order by (coalesce(a.institution, '') = coalesce(v_txn -> 'account' ->> 'institution', '')) desc,
                 a.created_at
        limit 1;
        if v_account_id is null then
          insert into public.accounts (user_id, name, account_type, institution, masked_identifier)
          values (v_user,
                  'XX' || (v_txn -> 'account' ->> 'last4'),
                  coalesce(nullif(v_txn -> 'account' ->> 'type', ''), 'unknown')::public.account_type,
                  v_txn -> 'account' ->> 'institution', v_txn -> 'account' ->> 'last4')
          on conflict do nothing
          returning id into v_account_id;
        end if;
      end if;

      v_category_id := coalesce(
        (select c.id from public.categories c where c.user_id = v_user and c.id = nullif(v_txn ->> 'category_id', '')::uuid),
        private.uncategorized_id(v_user));

      v_txn_status := case when v_disposition = 'confirmed' then 'confirmed' else 'needs_review' end;

      -- A transaction row is created only when amount and kind are known.
      if v_amount is not null and v_kind is not null and (v_txn_status = 'needs_review' or v_amount > 0)
         and (v_txn_status = 'needs_review' or v_occurred is not null) then
        insert into public.transactions (
          user_id, kind, amount_minor, currency, occurred_at, date_precision, date_source, account_id,
          merchant_id, merchant_label, category_id, status, source, external_reference_hash, dedupe_key)
        values (
          v_user, v_kind, v_amount, coalesce(v_txn ->> 'currency', 'INR'), v_occurred,
          coalesce(v_txn ->> 'date_precision', 'unknown')::public.date_precision,
          coalesce(v_txn ->> 'date_source', 'received_time')::public.date_source,
          v_account_id, nullif(v_txn ->> 'merchant_id', '')::uuid, left(v_txn ->> 'merchant_label', 120),
          case when v_kind = 'transfer' then null else v_category_id end,
          v_txn_status, 'sms', v_txn ->> 'external_reference_hash', v_dedupe)
        on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
        returning id into v_txn_id;

        if v_txn_id is not null then
          insert into public.transaction_sources (user_id, transaction_id, ingestion_event_id)
          values (v_user, v_txn_id, v_event_id);
          perform private.audit(v_user, v_txn_id, 'parser', 'created',
                                jsonb_build_object('status', v_txn_status, 'parser_version', p ->> 'parser_version'), v_request);
          v_txn_ids := array[v_txn_id];
        end if;
      end if;

      if v_disposition = 'review' then
        insert into public.review_items (user_id, ingestion_event_id, transaction_id, reason_code, candidate_transaction_ids)
        values (v_user, v_event_id, v_txn_id, coalesce(v_reason, 'needs_review'), v_candidates)
        returning id into v_review_id;
      end if;
    end if;
  elsif v_disposition = 'review' then
    insert into public.review_items (user_id, ingestion_event_id, reason_code)
    values (v_user, v_event_id, coalesce(v_reason, 'needs_review'))
    returning id into v_review_id;
  end if;

  update public.ingestion_events set processing_status = v_status, reason_code = v_reason where id = v_event_id;
  update private.ingestion_tokens set last_used_at = v_received where id = (p ->> 'token_id')::uuid;

  v_response := jsonb_build_object(
    'schema_version', 1,
    'request_id', v_request,
    'receipt_id', v_event_id,
    'client_event_id', v_client_event,
    'status', v_status,
    'transaction_ids', to_jsonb(v_txn_ids),
    'review_item_id', v_review_id,
    'reason_code', v_reason,
    'received_at', v_received);

  insert into public.ingestion_deliveries (user_id, device_id, token_id, client_event_id, payload_hash, ingestion_event_id, stored_response, received_at)
  values (v_user, v_device, (p ->> 'token_id')::uuid, v_client_event, p ->> 'payload_hash', v_event_id, v_response, v_received);

  return jsonb_build_object('http_status', 201, 'receipt', v_response);
end $$;

-- Rename accounts that still carry the old auto-generated name.
update public.accounts
set name = 'XX' || masked_identifier
where masked_identifier is not null
  and name = coalesce(institution, 'Account') || ' ••' || masked_identifier;

-- ---- 2. Profile + default categories ---------------------------------------------
create or replace function private.ensure_user_defaults(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id, display_name)
  select u.id, coalesce(u.raw_user_meta_data ->> 'display_name', split_part(u.email, '@', 1))
  from auth.users u where u.id = p_user
  on conflict do nothing;

  -- Only for users with no categories at all (never re-create ones they archived).
  if not exists (select 1 from public.categories where user_id = p_user) then
    insert into public.categories (user_id, name, color, icon)
    select p_user, c.name, c.color, c.icon
    from (values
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
  end if;

  -- Give uncategorised spending/income a category so it can be edited and charted.
  update public.transactions t
  set category_id = private.uncategorized_id(p_user)
  where t.user_id = p_user and t.category_id is null and t.kind <> 'transfer'
    and private.uncategorized_id(p_user) is not null;
end $$;
revoke execute on function private.ensure_user_defaults(uuid) from public, anon, authenticated;

-- New users: the trigger now uses the same code path.
create or replace function private.bootstrap_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.ensure_user_defaults(new.id);
  return new;
end $$;

-- Existing users.
do $$
declare u uuid;
begin
  for u in select id from auth.users loop
    perform private.ensure_user_defaults(u);
  end loop;
end $$;

-- Self-repair for the signed-in user (the app calls this if it finds no categories).
create or replace function public.ensure_my_defaults() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.ensure_user_defaults(private.require_user());
end $$;
revoke execute on function public.ensure_my_defaults() from public, anon;
grant execute on function public.ensure_my_defaults() to authenticated;
