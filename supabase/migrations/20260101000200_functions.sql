-- =============================================================================
-- RPCs (TRD §11.3, §13, §15, §19)
--
-- Conventions
--   * security definer functions pin `search_path = ''` and fully qualify names.
--   * user RPCs derive identity from auth.uid(); never from arguments.
--   * svc_* functions are executable by service_role only (Edge Functions).
--   * monetary values cross the API boundary as decimal strings of minor units.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Internal helpers
-- -----------------------------------------------------------------------------
create or replace function private.require_user() returns uuid
language plpgsql stable set search_path = '' as $$
declare v uuid := auth.uid();
begin
  if v is null then raise exception 'authentication required' using errcode = '42501'; end if;
  return v;
end $$;

create or replace function private.uncategorized_id(p_user uuid) returns uuid
language sql stable set search_path = '' as $$
  select id from public.categories
  where user_id = p_user and lower(name) = 'uncategorized' and archived_at is null
  limit 1
$$;

create or replace function private.txn_json(t public.transactions) returns jsonb
language sql immutable set search_path = '' as $$
  select (to_jsonb(t) - 'amount_minor' - 'dedupe_key' - 'external_reference_hash')
         || jsonb_build_object('amount_minor', t.amount_minor::text)
$$;

create or replace function private.audit(p_user uuid, p_txn uuid, p_actor public.actor_type, p_action text,
                                         p_changes jsonb default '{}'::jsonb, p_request uuid default null)
returns void language sql set search_path = '' as $$
  insert into public.transaction_audit (user_id, transaction_id, actor_type, action, changed_fields, request_id)
  values (p_user, p_txn, p_actor, p_action, coalesce(p_changes, '{}'::jsonb), p_request)
$$;

-- -----------------------------------------------------------------------------
-- Ingestion token management (authenticated)
-- Token format: ftk_<12 hex prefix>_<43 char base64url secret>  (256-bit secret)
-- Only SHA-256(secret) is stored. Plaintext is returned exactly once.
-- -----------------------------------------------------------------------------
create or replace function public.create_ingestion_token(p_label text, p_device_id text, p_expires_days int default 180)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_prefix text;
  v_secret text;
  v_row private.ingestion_tokens;
begin
  if p_expires_days is null or p_expires_days < 1 or p_expires_days > 365 then
    raise exception 'expiry must be between 1 and 365 days' using errcode = '22023';
  end if;
  if (select count(*) from private.ingestion_tokens
      where user_id = v_user and revoked_at is null and expires_at > now()) >= 10 then
    raise exception 'active token limit reached (10)' using errcode = '54000';
  end if;
  v_prefix := encode(extensions.gen_random_bytes(6), 'hex');
  v_secret := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into private.ingestion_tokens (user_id, device_id, label, token_prefix, token_hash, expires_at)
  values (v_user, p_device_id, p_label, v_prefix,
          encode(extensions.digest(v_secret, 'sha256'), 'hex'), now() + make_interval(days => p_expires_days))
  returning * into v_row;
  return jsonb_build_object(
    'id', v_row.id, 'token', 'ftk_' || v_prefix || '_' || v_secret, 'token_prefix', v_prefix,
    'device_id', v_row.device_id, 'label', v_row.label, 'created_at', v_row.created_at, 'expires_at', v_row.expires_at);
end $$;

create or replace function public.list_ingestion_tokens()
returns table (id uuid, device_id text, label text, token_prefix text, created_at timestamptz,
               expires_at timestamptz, revoked_at timestamptz, last_used_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select t.id, t.device_id, t.label, t.token_prefix, t.created_at, t.expires_at, t.revoked_at, t.last_used_at
  from private.ingestion_tokens t
  where t.user_id = private.require_user()
  order by t.created_at desc
$$;

create or replace function public.revoke_ingestion_token(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update private.ingestion_tokens set revoked_at = coalesce(revoked_at, now())
  where id = p_id and user_id = private.require_user();
  if not found then raise exception 'token not found' using errcode = 'P0002'; end if;
end $$;

-- -----------------------------------------------------------------------------
-- Service-only ingestion procedures
-- -----------------------------------------------------------------------------
create or replace function public.svc_lookup_ingest_token(p_prefix text)
returns table (id uuid, user_id uuid, device_id text, token_hash text, expires_at timestamptz, revoked_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select t.id, t.user_id, t.device_id, t.token_hash, t.expires_at, t.revoked_at
  from private.ingestion_tokens t where t.token_prefix = p_prefix
$$;

-- Returns 'ok', 'rate_minute', or 'rate_daily'. Shared persisted state.
create or replace function public.svc_rate_limit(p_token_id uuid, p_per_minute int default 30, p_per_day int default 2000)
returns text language plpgsql security definer set search_path = '' as $$
declare v_hits int; v_day int;
begin
  insert into private.rate_counters (token_id, window_start, hits)
  values (p_token_id, date_trunc('minute', now()), 1)
  on conflict (token_id, window_start) do update set hits = private.rate_counters.hits + 1
  returning hits into v_hits;
  if v_hits > p_per_minute then return 'rate_minute'; end if;
  select count(*) into v_day from public.ingestion_deliveries
  where token_id = p_token_id and received_at > now() - interval '24 hours';
  if v_day >= p_per_day then return 'rate_daily'; end if;
  return 'ok';
end $$;

create or replace function public.svc_get_delivery(p_device_id text, p_client_event_id uuid)
returns table (user_id uuid, payload_hash text, stored_response jsonb)
language sql stable security definer set search_path = '' as $$
  select d.user_id, d.payload_hash, d.stored_response from public.ingestion_deliveries d
  where d.device_id = p_device_id and d.client_event_id = p_client_event_id
$$;

/*
 * Atomic ingestion commit (TRD §15.5). Commits together: delivery identity,
 * ingestion event, canonical transaction and/or review item, provenance, parse
 * history, stored response, token usage. Returns {http_status, receipt}.
 */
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
                  coalesce(v_txn -> 'account' ->> 'institution', 'Account') || ' ••' || (v_txn -> 'account' ->> 'last4'),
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

-- -----------------------------------------------------------------------------
-- Transaction mutation RPCs (authenticated)
-- -----------------------------------------------------------------------------
create or replace function public.create_manual_transaction(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_id uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_row public.transactions;
begin
  -- Offline drafts carry a stable UUID: replays return the committed row.
  select * into v_row from public.transactions where id = v_id;
  if found then
    if v_row.user_id <> v_user then raise exception 'id conflict' using errcode = '23505'; end if;
    return private.txn_json(v_row);
  end if;
  insert into public.transactions (
    id, user_id, kind, amount_minor, currency, occurred_at, date_precision, date_source, account_id,
    counterparty_account_id, merchant_id, merchant_label, category_id, status, source, original_transaction_id, notes)
  values (
    v_id, v_user, (p ->> 'kind')::public.txn_kind, (p ->> 'amount_minor')::bigint, coalesce(p ->> 'currency', 'INR'),
    (p ->> 'occurred_at')::timestamptz, coalesce(p ->> 'date_precision', 'exact')::public.date_precision, 'user',
    nullif(p ->> 'account_id', '')::uuid, nullif(p ->> 'counterparty_account_id', '')::uuid,
    nullif(p ->> 'merchant_id', '')::uuid, left(nullif(p ->> 'merchant_label', ''), 120),
    coalesce(nullif(p ->> 'category_id', '')::uuid, case when p ->> 'kind' = 'transfer' then null else private.uncategorized_id(v_user) end),
    'confirmed', 'manual', nullif(p ->> 'original_transaction_id', '')::uuid, nullif(p ->> 'notes', ''))
  returning * into v_row;
  perform private.audit(v_user, v_row.id, 'user', 'created', jsonb_build_object('source', 'manual'));
  return private.txn_json(v_row);
end $$;

create or replace function public.update_transaction(p_id uuid, p_expected_revision int, p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_old public.transactions;
  v_new public.transactions;
  v_allowed text[] := array['kind','amount_minor','currency','occurred_at','date_precision','account_id',
                            'counterparty_account_id','merchant_id','merchant_label','category_id','notes'];
  v_key text;
  v_diff jsonb := '{}'::jsonb;
begin
  for v_key in select jsonb_object_keys(p_changes) loop
    if not v_key = any (v_allowed) then
      raise exception 'field % cannot be changed', v_key using errcode = '42501';
    end if;
  end loop;

  select * into v_old from public.transactions where id = p_id and user_id = v_user for update;
  if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
  if v_old.revision <> p_expected_revision then
    raise exception 'revision_conflict: expected %, current %', p_expected_revision, v_old.revision using errcode = '40001';
  end if;

  update public.transactions t set
    kind = case when p_changes ? 'kind' then (p_changes ->> 'kind')::public.txn_kind else t.kind end,
    amount_minor = case when p_changes ? 'amount_minor' then (p_changes ->> 'amount_minor')::bigint else t.amount_minor end,
    currency = case when p_changes ? 'currency' then p_changes ->> 'currency' else t.currency end,
    occurred_at = case when p_changes ? 'occurred_at' then (p_changes ->> 'occurred_at')::timestamptz else t.occurred_at end,
    date_precision = case when p_changes ? 'date_precision' then (p_changes ->> 'date_precision')::public.date_precision
                          when p_changes ? 'occurred_at' then 'exact' else t.date_precision end,
    date_source = case when p_changes ? 'occurred_at' then 'user' else t.date_source end,
    account_id = case when p_changes ? 'account_id' then nullif(p_changes ->> 'account_id', '')::uuid else t.account_id end,
    counterparty_account_id = case when p_changes ? 'counterparty_account_id' then nullif(p_changes ->> 'counterparty_account_id', '')::uuid else t.counterparty_account_id end,
    merchant_id = case when p_changes ? 'merchant_id' then nullif(p_changes ->> 'merchant_id', '')::uuid else t.merchant_id end,
    merchant_label = case when p_changes ? 'merchant_label' then left(nullif(p_changes ->> 'merchant_label', ''), 120) else t.merchant_label end,
    category_id = case when p_changes ? 'category_id' then nullif(p_changes ->> 'category_id', '')::uuid else t.category_id end,
    notes = case when p_changes ? 'notes' then nullif(p_changes ->> 'notes', '') else t.notes end,
    original_transaction_id = case when p_changes ? 'kind' and p_changes ->> 'kind' <> 'refund' then null else t.original_transaction_id end,
    revision = t.revision + 1
  where t.id = p_id
  returning * into v_new;

  select coalesce(jsonb_object_agg(o.key, jsonb_build_object('from', o.value, 'to', n.value)), '{}'::jsonb) into v_diff
  from jsonb_each(private.txn_json(v_old)) o
  join jsonb_each(private.txn_json(v_new)) n on n.key = o.key
  where o.value is distinct from n.value and o.key not in ('revision', 'updated_at');

  perform private.audit(v_user, p_id, 'user', 'updated', v_diff);
  return private.txn_json(v_new);
end $$;

create or replace function public.delete_transaction(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user(); v_row public.transactions;
begin
  update public.transactions set deleted_at = now(), revision = revision + 1
  where id = p_id and user_id = v_user and deleted_at is null returning * into v_row;
  if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
  perform private.audit(v_user, p_id, 'user', 'deleted');
  return private.txn_json(v_row);
end $$;

create or replace function public.restore_transaction(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user(); v_row public.transactions;
begin
  update public.transactions set deleted_at = null, revision = revision + 1
  where id = p_id and user_id = v_user and deleted_at is not null returning * into v_row;
  if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
  perform private.audit(v_user, p_id, 'user', 'restored');
  return private.txn_json(v_row);
end $$;

create or replace function public.set_transaction_excluded(p_id uuid, p_excluded boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user(); v_row public.transactions;
begin
  update public.transactions
  set status = case when p_excluded then 'excluded'::public.txn_status else 'confirmed'::public.txn_status end,
      revision = revision + 1
  where id = p_id and user_id = v_user and status in ('confirmed', 'excluded')
  returning * into v_row;
  if not found then raise exception 'transaction not found or under review' using errcode = 'P0002'; end if;
  perform private.audit(v_user, p_id, 'user', case when p_excluded then 'excluded' else 'included' end);
  return private.txn_json(v_row);
end $$;

-- Link (or unlink with null) a refund to its original expense.
create or replace function public.link_refund(p_refund_id uuid, p_original_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_row public.transactions;
  v_orig_amount bigint;
  v_refunded bigint;
begin
  update public.transactions set original_transaction_id = p_original_id, revision = revision + 1
  where id = p_refund_id and user_id = v_user and kind = 'refund' returning * into v_row;
  if not found then raise exception 'refund not found' using errcode = 'P0002'; end if;
  perform private.audit(v_user, p_refund_id, 'user', 'refund_linked', jsonb_build_object('original_transaction_id', p_original_id));
  if p_original_id is null then
    return jsonb_build_object('transaction', private.txn_json(v_row), 'over_refunded', false);
  end if;
  select amount_minor into v_orig_amount from public.transactions where id = p_original_id and user_id = v_user;
  select coalesce(sum(amount_minor), 0) into v_refunded from public.transactions
  where original_transaction_id = p_original_id and user_id = v_user and deleted_at is null and status <> 'excluded';
  return jsonb_build_object('transaction', private.txn_json(v_row), 'over_refunded', v_refunded > v_orig_amount,
                            'refunded_total', v_refunded::text, 'original_amount', v_orig_amount::text);
end $$;

-- Merge a duplicate into the canonical transaction (explicit user confirmation only).
create or replace function public.merge_duplicate(p_duplicate_id uuid, p_canonical_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user();
begin
  if p_duplicate_id = p_canonical_id then raise exception 'cannot merge into itself' using errcode = '22023'; end if;
  perform 1 from public.transactions where id = p_canonical_id and user_id = v_user and deleted_at is null;
  if not found then raise exception 'canonical transaction not found' using errcode = 'P0002'; end if;
  insert into public.transaction_sources (user_id, transaction_id, ingestion_event_id)
  select v_user, p_canonical_id, ingestion_event_id from public.transaction_sources
  where transaction_id = p_duplicate_id and user_id = v_user
  on conflict do nothing;
  update public.transactions set deleted_at = now(), revision = revision + 1
  where id = p_duplicate_id and user_id = v_user;
  if not found then raise exception 'duplicate transaction not found' using errcode = 'P0002'; end if;
  perform private.audit(v_user, p_duplicate_id, 'user', 'merged_into', jsonb_build_object('canonical_id', p_canonical_id));
  perform private.audit(v_user, p_canonical_id, 'user', 'merged_from', jsonb_build_object('duplicate_id', p_duplicate_id));
end $$;

create or replace function public.add_merchant_mapping(p_descriptor text, p_merchant_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user(); v_id uuid;
begin
  if char_length(trim(p_descriptor)) < 2 then raise exception 'descriptor too short' using errcode = '22023'; end if;
  insert into public.merchant_aliases (merchant_id, user_id, match_type, pattern, priority)
  values (p_merchant_id, v_user, 'normalized_exact', trim(p_descriptor), 10)
  on conflict (coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid), match_type, lower(pattern))
  do update set merchant_id = excluded.merchant_id, active = true
  returning id into v_id;
  return v_id;
end $$;

/*
 * Resolve a review item atomically (TRD §18.4).
 *   p_action: 'confirm' | 'mark_duplicate' | 'ignore'
 *   p_fields: { kind, amount_minor, currency, occurred_at, account_id, category_id, merchant_id,
 *               merchant_label, notes, original_transaction_id, duplicate_of,
 *               mapping: { descriptor, merchant_id } }
 */
create or replace function public.resolve_review_item(p_id uuid, p_action text, p_fields jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_item public.review_items;
  v_txn public.transactions;
  v_changes jsonb;
  v_txn_id uuid;
begin
  select * into v_item from public.review_items where id = p_id and user_id = v_user for update;
  if not found then raise exception 'review item not found' using errcode = 'P0002'; end if;
  if v_item.state <> 'open' then raise exception 'review item already resolved' using errcode = '55000'; end if;

  if p_fields ? 'mapping' and p_fields -> 'mapping' ->> 'merchant_id' is not null then
    perform public.add_merchant_mapping(p_fields -> 'mapping' ->> 'descriptor', (p_fields -> 'mapping' ->> 'merchant_id')::uuid);
  end if;

  if p_action = 'confirm' then
    v_changes := p_fields - 'mapping' - 'duplicate_of' - 'original_transaction_id';
    if v_item.transaction_id is not null then
      select * into v_txn from public.transactions where id = v_item.transaction_id for update;
      if v_changes <> '{}'::jsonb then
        perform public.update_transaction(v_txn.id, v_txn.revision, v_changes);
      end if;
      update public.transactions set status = 'confirmed', revision = revision + 1, deleted_at = null,
        category_id = case when kind = 'transfer' then null else category_id end
      where id = v_txn.id returning * into v_txn;
      v_txn_id := v_txn.id;
    else
      if (p_fields ->> 'amount_minor') is null or (p_fields ->> 'kind') is null or (p_fields ->> 'occurred_at') is null then
        raise exception 'kind, amount_minor and occurred_at are required' using errcode = '22023';
      end if;
      insert into public.transactions (user_id, kind, amount_minor, currency, occurred_at, date_precision, date_source,
        account_id, merchant_id, merchant_label, category_id, status, source, notes)
      values (v_user, (p_fields ->> 'kind')::public.txn_kind, (p_fields ->> 'amount_minor')::bigint,
        coalesce(p_fields ->> 'currency', 'INR'), (p_fields ->> 'occurred_at')::timestamptz, 'exact', 'user',
        nullif(p_fields ->> 'account_id', '')::uuid, nullif(p_fields ->> 'merchant_id', '')::uuid,
        left(nullif(p_fields ->> 'merchant_label', ''), 120),
        case when p_fields ->> 'kind' = 'transfer' then null
             else coalesce(nullif(p_fields ->> 'category_id', '')::uuid, private.uncategorized_id(v_user)) end,
        'confirmed', 'sms', nullif(p_fields ->> 'notes', ''))
      returning * into v_txn;
      v_txn_id := v_txn.id;
      if v_item.ingestion_event_id is not null then
        insert into public.transaction_sources (user_id, transaction_id, ingestion_event_id)
        values (v_user, v_txn_id, v_item.ingestion_event_id) on conflict do nothing;
      end if;
    end if;
    if p_fields ? 'original_transaction_id' then
      perform public.link_refund(v_txn_id, nullif(p_fields ->> 'original_transaction_id', '')::uuid);
    end if;
    perform private.audit(v_user, v_txn_id, 'user', 'review_confirmed', jsonb_build_object('review_item_id', p_id));
    update public.review_items set state = 'resolved', resolution = 'confirmed', resolved_at = now(), transaction_id = v_txn_id
    where id = p_id;

  elsif p_action = 'mark_duplicate' then
    if (p_fields ->> 'duplicate_of') is null then
      raise exception 'duplicate_of is required' using errcode = '22023';
    end if;
    perform 1 from public.transactions where id = (p_fields ->> 'duplicate_of')::uuid and user_id = v_user;
    if not found then raise exception 'duplicate target not found' using errcode = 'P0002'; end if;
    if v_item.ingestion_event_id is not null then
      insert into public.transaction_sources (user_id, transaction_id, ingestion_event_id)
      values (v_user, (p_fields ->> 'duplicate_of')::uuid, v_item.ingestion_event_id) on conflict do nothing;
      delete from public.transaction_sources
      where ingestion_event_id = v_item.ingestion_event_id and transaction_id = v_item.transaction_id;
    end if;
    if v_item.transaction_id is not null then
      update public.transactions set deleted_at = now(), revision = revision + 1 where id = v_item.transaction_id;
      perform private.audit(v_user, v_item.transaction_id, 'user', 'marked_duplicate',
                            jsonb_build_object('duplicate_of', p_fields ->> 'duplicate_of'));
    end if;
    update public.review_items set state = 'resolved', resolution = 'duplicate', resolved_at = now() where id = p_id;
    v_txn_id := (p_fields ->> 'duplicate_of')::uuid;

  elsif p_action = 'ignore' then
    if v_item.transaction_id is not null then
      update public.transactions set deleted_at = now(), revision = revision + 1 where id = v_item.transaction_id;
      perform private.audit(v_user, v_item.transaction_id, 'user', 'review_ignored');
    end if;
    update public.review_items set state = 'dismissed', resolution = 'ignored', resolved_at = now() where id = p_id;
  else
    raise exception 'unsupported action %', p_action using errcode = '22023';
  end if;

  return jsonb_build_object('review_item_id', p_id, 'transaction_id', v_txn_id);
end $$;

-- -----------------------------------------------------------------------------
-- Reporting (security invoker → RLS applies; explicit owner filter for indexes)
-- -----------------------------------------------------------------------------
create or replace function public.report_month_summary(p_start timestamptz, p_end timestamptz)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select auth.uid() as uid),
  base as (
    select t.*, o.category_id as orig_category_id, o.merchant_id as orig_merchant_id, o.merchant_label as orig_merchant_label
    from public.transactions t
    left join public.transactions o on o.id = t.original_transaction_id
    where t.user_id = (select uid from me) and t.status = 'confirmed' and t.deleted_at is null
      and t.occurred_at >= p_start and t.occurred_at < p_end
  ),
  totals as (
    select currency,
      sum(amount_minor) filter (where kind = 'expense') as gross_expense,
      sum(amount_minor) filter (where kind = 'refund') as refunds,
      sum(amount_minor) filter (where kind = 'refund' and original_transaction_id is null) as unallocated_refunds,
      sum(amount_minor) filter (where kind = 'income') as income,
      sum(amount_minor) filter (where kind = 'transfer') as transfers,
      count(*) as txn_count
    from base group by currency
  ),
  cat as (
    select b.currency, coalesce(case when b.kind = 'refund' then b.orig_category_id else b.category_id end, null) as category_id,
      sum(case when b.kind = 'expense' then b.amount_minor else -b.amount_minor end) as amount,
      count(*) filter (where b.kind = 'expense') as n
    from base b
    where b.kind = 'expense' or (b.kind = 'refund' and b.original_transaction_id is not null)
    group by 1, 2
  ),
  mer as (
    select b.currency,
      case when b.kind = 'refund' then b.orig_merchant_id else b.merchant_id end as merchant_id,
      case when b.kind = 'refund' then b.orig_merchant_label else b.merchant_label end as merchant_label,
      sum(case when b.kind = 'expense' then b.amount_minor else -b.amount_minor end) as amount,
      count(*) filter (where b.kind = 'expense') as n
    from base b
    where b.kind = 'expense' or (b.kind = 'refund' and b.original_transaction_id is not null)
    group by 1, 2, 3
  )
  select jsonb_build_object(
    'currencies', coalesce((select jsonb_agg(jsonb_build_object(
        'currency', currency,
        'gross_expense', coalesce(gross_expense, 0)::text,
        'refunds', coalesce(refunds, 0)::text,
        'net_spending', (coalesce(gross_expense, 0) - coalesce(refunds, 0))::text,
        'unallocated_refunds', coalesce(unallocated_refunds, 0)::text,
        'income', coalesce(income, 0)::text,
        'transfers', coalesce(transfers, 0)::text,
        'count', txn_count) order by currency) from totals), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object(
        'currency', c.currency, 'category_id', c.category_id, 'name', coalesce(cg.name, 'Uncategorized'),
        'color', cg.color, 'icon', cg.icon, 'amount', c.amount::text, 'count', c.n) order by c.amount desc)
        from cat c left join public.categories cg on cg.id = c.category_id), '[]'::jsonb),
    'merchants', coalesce((select jsonb_agg(x order by (x ->> 'amount')::bigint desc) from (
        select jsonb_build_object(
          'currency', m.currency, 'merchant_id', m.merchant_id,
          'name', coalesce(mc.canonical_name, m.merchant_label, 'Unknown merchant'),
          'resolved', m.merchant_id is not null, 'amount', m.amount::text, 'count', m.n) as x
        from mer m left join public.merchants mc on mc.id = m.merchant_id
        order by m.amount desc limit 10) s), '[]'::jsonb),
    'open_reviews', (select count(*) from public.review_items r where r.user_id = (select uid from me) and r.state = 'open')
  )
$$;

-- Time series for charts: buckets of 'day' or 'month' in the given timezone.
create or replace function public.report_series(p_start timestamptz, p_end timestamptz, p_bucket text, p_tz text, p_currency text default 'INR')
returns jsonb language sql stable security invoker set search_path = '' as $$
  with buckets as (
    select g as local_start
    from generate_series(
      date_trunc(p_bucket, p_start at time zone p_tz),
      date_trunc(p_bucket, (p_end - interval '1 microsecond') at time zone p_tz),
      case when p_bucket = 'month' then interval '1 month' else interval '1 day' end) g
  ),
  agg as (
    select date_trunc(p_bucket, t.occurred_at at time zone p_tz) as local_start,
      sum(t.amount_minor) filter (where t.kind = 'expense') as expense,
      sum(t.amount_minor) filter (where t.kind = 'refund') as refunds,
      sum(t.amount_minor) filter (where t.kind = 'income') as income
    from public.transactions t
    where t.user_id = auth.uid() and t.status = 'confirmed' and t.deleted_at is null and t.currency = p_currency
      and t.occurred_at >= p_start and t.occurred_at < p_end
    group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'bucket', to_char(b.local_start, 'YYYY-MM-DD'),
    'expense', coalesce(a.expense, 0)::text,
    'refunds', coalesce(a.refunds, 0)::text,
    'net_spending', (coalesce(a.expense, 0) - coalesce(a.refunds, 0))::text,
    'income', coalesce(a.income, 0)::text) order by b.local_start), '[]'::jsonb)
  from buckets b left join agg a using (local_start)
  where p_bucket in ('day', 'month')
$$;

-- Budget progress using the same net-spending rule (linked refunds reduce the
-- original category; unlinked refunds remain unallocated).
create or replace function public.budget_status(p_month_start date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (
    select p.user_id, p.reporting_timezone as tz from public.profiles p where p.user_id = auth.uid()
  ),
  range as (
    select (p_month_start::timestamp at time zone (select tz from me)) as s,
           ((p_month_start + interval '1 month')::timestamp at time zone (select tz from me)) as e
  ),
  spend as (
    select t.currency, case when t.kind = 'refund' then o.category_id else t.category_id end as category_id,
      sum(case when t.kind = 'expense' then t.amount_minor else -t.amount_minor end) as spent
    from public.transactions t left join public.transactions o on o.id = t.original_transaction_id
    where t.user_id = (select user_id from me) and t.status = 'confirmed' and t.deleted_at is null
      and (t.kind = 'expense' or (t.kind = 'refund' and t.original_transaction_id is not null))
      and t.occurred_at >= (select s from range) and t.occurred_at < (select e from range)
    group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'budget_id', b.id, 'category_id', b.category_id, 'name', c.name, 'color', c.color, 'icon', c.icon,
    'currency', b.currency, 'budget', b.amount_minor::text, 'spent', coalesce(s.spent, 0)::text,
    'remaining', (b.amount_minor - coalesce(s.spent, 0))::text) order by c.name), '[]'::jsonb)
  from public.budgets b
  join public.categories c on c.id = b.category_id
  left join spend s on s.category_id = b.category_id and s.currency = b.currency
  where b.user_id = (select user_id from me) and b.month_start = p_month_start
$$;

-- Integration status: token metadata + last accepted capture per device.
create or replace function public.integration_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid)
  select jsonb_build_object(
    'tokens', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'device_id', t.device_id, 'label', t.label, 'token_prefix', t.token_prefix,
        'created_at', t.created_at, 'expires_at', t.expires_at, 'revoked_at', t.revoked_at,
        'last_used_at', t.last_used_at) order by t.created_at desc)
      from private.ingestion_tokens t where t.user_id = (select uid from me)), '[]'::jsonb),
    'devices', coalesce((select jsonb_agg(d order by d ->> 'last_received_at' desc) from (
        select jsonb_build_object(
          'device_id', e.device_id,
          'last_received_at', max(e.received_at),
          'last_status', (array_agg(e.processing_status order by e.received_at desc))[1],
          'last_reason', (array_agg(e.reason_code order by e.received_at desc))[1],
          'total', count(*)) as d
        from public.ingestion_events e where e.user_id = (select uid from me)
        group by e.device_id) x), '[]'::jsonb),
    'open_reviews', (select count(*) from public.review_items r where r.user_id = (select uid from me) and r.state = 'open')
  )
$$;

-- -----------------------------------------------------------------------------
-- Portability (TRD §6.6). Never exports token hashes or credentials.
-- -----------------------------------------------------------------------------
create or replace function public.export_data()
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.require_user();
  select jsonb_build_object(
    'format', 'finance-tracker-export', 'version', 1, 'exported_at', now(),
    'profile', (select to_jsonb(p) - 'user_id' from public.profiles p where p.user_id = auth.uid()),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a) - 'user_id') from public.accounts a where a.user_id = auth.uid()), '[]'),
    'categories', coalesce((select jsonb_agg(to_jsonb(c) - 'user_id') from public.categories c where c.user_id = auth.uid()), '[]'),
    'budgets', coalesce((select jsonb_agg((to_jsonb(b) - 'user_id' - 'amount_minor') || jsonb_build_object('amount_minor', b.amount_minor::text))
                         from public.budgets b where b.user_id = auth.uid()), '[]'),
    'merchant_mappings', coalesce((select jsonb_agg(jsonb_build_object('merchant', m.canonical_name, 'pattern', a.pattern, 'active', a.active))
                         from public.merchant_aliases a join public.merchants m on m.id = a.merchant_id where a.user_id = auth.uid()), '[]'),
    'transactions', coalesce((select jsonb_agg(private.txn_json(t) - 'user_id' order by t.occurred_at)
                         from public.transactions t where t.user_id = auth.uid()), '[]'),
    'corrections', coalesce((select jsonb_agg(to_jsonb(x) - 'user_id' order by x.created_at)
                         from public.transaction_audit x where x.user_id = auth.uid() and x.actor_type = 'user'), '[]')
  )
$$;

/*
 * CSV import (validated + previewed client-side). Each row carries `row_hash`
 * (content hash + occurrence index) so re-importing a file does not duplicate.
 */
create or replace function public.import_transactions(p_batch_id uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_row jsonb;
  v_inserted int := 0;
  v_skipped int := 0;
  v_id uuid;
begin
  if jsonb_array_length(p_rows) > 5000 then raise exception 'too many rows (max 5000)' using errcode = '54000'; end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    insert into public.transactions (user_id, kind, amount_minor, currency, occurred_at, date_precision, date_source,
      account_id, merchant_label, category_id, status, source, notes, import_batch_id, dedupe_key)
    values (v_user, (v_row ->> 'kind')::public.txn_kind, (v_row ->> 'amount_minor')::bigint,
      coalesce(v_row ->> 'currency', 'INR'), (v_row ->> 'occurred_at')::timestamptz,
      coalesce(v_row ->> 'date_precision', 'date_only')::public.date_precision, 'user',
      nullif(v_row ->> 'account_id', '')::uuid, left(nullif(v_row ->> 'merchant_label', ''), 120),
      case when v_row ->> 'kind' = 'transfer' then null
           else coalesce(nullif(v_row ->> 'category_id', '')::uuid, private.uncategorized_id(v_user)) end,
      'confirmed', 'csv', left(nullif(v_row ->> 'notes', ''), 1000), p_batch_id, 'csv:' || (v_row ->> 'row_hash'))
    on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
    returning id into v_id;
    if v_id is null then v_skipped := v_skipped + 1;
    else
      v_inserted := v_inserted + 1;
      perform private.audit(v_user, v_id, 'user', 'imported', jsonb_build_object('batch_id', p_batch_id));
    end if;
    v_id := null;
  end loop;
  return jsonb_build_object('batch_id', p_batch_id, 'inserted', v_inserted, 'skipped', v_skipped);
end $$;

-- -----------------------------------------------------------------------------
-- Retention maintenance (TRD §22.4). Run via scheduled job / operator action.
-- -----------------------------------------------------------------------------
create or replace function public.svc_purge_retention()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_bodies int; v_deliveries int;
begin
  update public.ingestion_events e set sanitized_body = null
  from public.profiles p
  where p.user_id = e.user_id and e.sanitized_body is not null
    and (not p.retain_message_text or e.received_at < now() - make_interval(days => p.message_retention_days));
  get diagnostics v_bodies = row_count;
  delete from public.ingestion_deliveries where received_at < now() - interval '90 days';
  get diagnostics v_deliveries = row_count;
  delete from private.rate_counters where window_start < now() - interval '2 days';
  return jsonb_build_object('bodies_cleared', v_bodies, 'deliveries_deleted', v_deliveries);
end $$;

-- -----------------------------------------------------------------------------
-- Grants: explicit per function.
-- -----------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;


grant execute on function
  public.create_ingestion_token(text, text, int),
  public.list_ingestion_tokens(),
  public.revoke_ingestion_token(uuid),
  public.create_manual_transaction(jsonb),
  public.update_transaction(uuid, int, jsonb),
  public.delete_transaction(uuid),
  public.restore_transaction(uuid),
  public.set_transaction_excluded(uuid, boolean),
  public.link_refund(uuid, uuid),
  public.merge_duplicate(uuid, uuid),
  public.add_merchant_mapping(text, uuid),
  public.resolve_review_item(uuid, text, jsonb),
  public.report_month_summary(timestamptz, timestamptz),
  public.report_series(timestamptz, timestamptz, text, text, text),
  public.budget_status(date),
  public.integration_status(),
  public.export_data(),
  public.import_transactions(uuid, jsonb)
to authenticated;

grant execute on function
  public.svc_lookup_ingest_token(text),
  public.svc_rate_limit(uuid, int, int),
  public.svc_get_delivery(text, uuid),
  public.svc_ingest_commit(jsonb),
  public.svc_purge_retention()
to service_role;

grant usage on schema private to service_role;
grant execute on all functions in schema private to service_role;
