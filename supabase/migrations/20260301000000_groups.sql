-- =============================================================================
-- Groups (Splitwise-style)
--
--   * groups + group_members (friends; you are always an implicit member).
--   * splits.group_id ties an expense to a group. Group expenses may be paid by
--     anyone in the group and may not involve you at all.
--   * splits.transaction_id is now optional: an expense that doesn't involve you
--     (your share 0, a friend paid) has no transaction in your ledger.
--   * splits.owns_transaction marks transactions created *by* a split (e.g.
--     "You paid ₹900 for dinner" typed in a group). Those follow the split;
--     transactions from SMS/manual entry keep their own amount.
--   * group_payments: payments between two friends inside a group. Payments
--     involving you stay in `settlements` (now with an optional group_id).
--
-- Your Friends tab (friend_balances) still shows only you ↔ friend amounts.
-- Group screens show everyone's net position and suggested payments.
-- =============================================================================

create type public.group_kind as enum ('trip', 'home', 'couple', 'other');

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 60),
  kind public.group_kind not null default 'other',
  simplify_debts boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.group_members (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  group_id uuid not null,
  friend_id uuid not null,
  created_at timestamptz not null default now(),
  unique (group_id, friend_id),
  foreign key (group_id, user_id) references public.groups (id, user_id) on delete cascade,
  foreign key (friend_id, user_id) references public.friends (id, user_id)
);

alter table public.splits alter column transaction_id drop not null;
alter table public.splits add column group_id uuid;
alter table public.splits add constraint splits_group_fk foreign key (group_id, user_id) references public.groups (id, user_id) on delete cascade;
alter table public.splits add column owns_transaction boolean not null default false;
alter table public.splits add column occurred_at timestamptz;
-- Existing friend-paid splits created their own transaction.
update public.splits set owns_transaction = true where paid_by_friend_id is not null;
update public.splits sp set occurred_at = t.occurred_at from public.transactions t where t.id = sp.transaction_id;
alter table public.splits alter column occurred_at set not null;
alter table public.splits add constraint splits_txn_or_desc check (transaction_id is not null or description is not null);
create index splits_group on public.splits (group_id, occurred_at desc) where group_id is not null;

alter table public.settlements add column group_id uuid;
alter table public.settlements add constraint settlements_group_fk foreign key (group_id, user_id) references public.groups (id, user_id) on delete set null (group_id);

create table public.group_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  group_id uuid not null,
  from_friend_id uuid not null,
  to_friend_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  occurred_at timestamptz not null,
  notes text check (char_length(notes) <= 500),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_friend_id <> to_friend_id),
  foreign key (group_id, user_id) references public.groups (id, user_id) on delete cascade,
  foreign key (from_friend_id, user_id) references public.friends (id, user_id),
  foreign key (to_friend_id, user_id) references public.friends (id, user_id)
);
create index group_payments_group on public.group_payments (group_id, occurred_at desc);

do $$
declare t text;
begin
  foreach t in array array['groups', 'group_payments'] loop
    execute format('create trigger %I_touch before update on public.%I for each row execute function private.touch_updated_at()', t, t);
  end loop;
  foreach t in array array['groups', 'group_members', 'group_payments'] loop
    execute format('create trigger %I_owner before update on public.%I for each row execute function private.forbid_owner_change()', t, t);
  end loop;
end $$;

revoke all on public.groups, public.group_members, public.group_payments from anon, authenticated;
grant select, insert, update, delete on public.groups, public.group_members, public.group_payments to service_role;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_payments enable row level security;
grant select on public.groups, public.group_members, public.group_payments to authenticated;
create policy groups_select on public.groups for select to authenticated using (user_id = (select auth.uid()));
create policy group_members_select on public.group_members for select to authenticated using (user_id = (select auth.uid()));
create policy group_payments_select on public.group_payments for select to authenticated using (user_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- Groups
-- -----------------------------------------------------------------------------
/* p: { id?, name, kind, simplify_debts, member_ids: [friend uuid], archived? } */
create or replace function public.save_group(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_members uuid[] := coalesce((select array_agg(distinct x::uuid) from jsonb_array_elements_text(coalesce(p -> 'member_ids', '[]'::jsonb)) x), '{}');
  v_blocked text;
begin
  if exists (select 1 from unnest(v_members) m left join public.friends f on f.id = m and f.user_id = v_user where f.id is null) then
    raise exception 'friend not found' using errcode = 'P0002';
  end if;
  if v_id is null then
    insert into public.groups (user_id, name, kind, simplify_debts)
    values (v_user, trim(p ->> 'name'), coalesce(nullif(p ->> 'kind', ''), 'other')::public.group_kind, coalesce((p ->> 'simplify_debts')::boolean, true))
    returning id into v_id;
  else
    update public.groups set
      name = coalesce(nullif(trim(p ->> 'name'), ''), name),
      kind = coalesce(nullif(p ->> 'kind', ''), kind::text)::public.group_kind,
      simplify_debts = coalesce((p ->> 'simplify_debts')::boolean, simplify_debts),
      archived_at = case when p ? 'archived' then (case when (p ->> 'archived')::boolean then coalesce(archived_at, now()) else null end) else archived_at end
    where id = v_id and user_id = v_user;
    if not found then raise exception 'group not found' using errcode = 'P0002'; end if;
    -- Members who appear in group expenses or payments can't be removed.
    select string_agg(distinct f.name, ', ') into v_blocked
    from public.group_members gm join public.friends f on f.id = gm.friend_id
    where gm.group_id = v_id and not gm.friend_id = any (v_members) and (
      exists (select 1 from public.splits sp join public.split_shares ss on ss.split_id = sp.id
              where sp.group_id = v_id and (ss.friend_id = gm.friend_id or sp.paid_by_friend_id = gm.friend_id))
      or exists (select 1 from public.group_payments gp where gp.group_id = v_id and gp.deleted_at is null
                 and gm.friend_id in (gp.from_friend_id, gp.to_friend_id))
      or exists (select 1 from public.settlements s where s.group_id = v_id and s.deleted_at is null and s.friend_id = gm.friend_id));
    if v_blocked is not null then
      raise exception '% can''t be removed: they''re part of expenses or payments in this group', v_blocked using errcode = '23503';
    end if;
    delete from public.group_members where group_id = v_id and not friend_id = any (v_members);
  end if;
  insert into public.group_members (user_id, group_id, friend_id)
  select v_user, v_id, m from unnest(v_members) m
  on conflict (group_id, friend_id) do nothing;
  return v_id;
end $$;

-- -----------------------------------------------------------------------------
-- Splits (replaces the previous version; adds groups, "you paid" new expenses,
-- and expenses that don't involve you)
--
-- p: { split_id?, transaction_id?, group_id?, paid_by_friend_id?, total_minor, currency?, method,
--      description?, occurred_at?, category_id?, notes?, shares: [{ friend_id|null, share_minor, input? }] }
-- -----------------------------------------------------------------------------
create or replace function public.save_split(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_payer uuid := nullif(p ->> 'paid_by_friend_id', '')::uuid;
  v_group uuid := nullif(p ->> 'group_id', '')::uuid;
  v_total bigint := (p ->> 'total_minor')::bigint;
  v_existing public.splits;
  v_has_existing boolean := false;
  v_txn public.transactions;
  v_has_txn boolean := false;
  v_owns boolean := false;
  v_currency text;
  v_when timestamptz;
  v_sum bigint; v_mine bigint; v_friends int; v_me_listed boolean;
  v_split_id uuid;
  v_share jsonb;
begin
  if v_total is null or v_total <= 0 then raise exception 'total must be greater than zero' using errcode = '22023'; end if;
  if jsonb_typeof(p -> 'shares') <> 'array' or jsonb_array_length(p -> 'shares') = 0 then
    raise exception 'at least one share is required' using errcode = '22023';
  end if;

  -- Load the split being edited (by id, or by its transaction).
  if nullif(p ->> 'split_id', '') is not null then
    select * into v_existing from public.splits where id = (p ->> 'split_id')::uuid and user_id = v_user for update;
    if not found then raise exception 'split not found' using errcode = 'P0002'; end if;
    v_has_existing := true;
  elsif nullif(p ->> 'transaction_id', '') is not null then
    select * into v_existing from public.splits where transaction_id = (p ->> 'transaction_id')::uuid and user_id = v_user for update;
    v_has_existing := found;
  end if;

  -- Shares
  select coalesce(sum((s ->> 'share_minor')::bigint), 0),
         count(*) filter (where nullif(s ->> 'friend_id', '') is not null),
         coalesce(sum((s ->> 'share_minor')::bigint) filter (where nullif(s ->> 'friend_id', '') is null), 0),
         bool_or(nullif(s ->> 'friend_id', '') is null)
    into v_sum, v_friends, v_mine, v_me_listed
  from jsonb_array_elements(p -> 'shares') s;
  if v_sum <> v_total then raise exception 'shares add up to %, but the total is %', v_sum, v_total using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p -> 'shares') s where (s ->> 'share_minor')::bigint < 0) then
    raise exception 'shares cannot be negative' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_array_elements(p -> 'shares') s) <>
     (select count(distinct coalesce(nullif(s ->> 'friend_id', ''), 'me')) from jsonb_array_elements(p -> 'shares') s) then
    raise exception 'each person can appear only once' using errcode = '22023';
  end if;
  if v_friends = 0 and v_payer is null then raise exception 'choose at least one friend to split with' using errcode = '22023'; end if;
  if exists (
    select 1 from jsonb_array_elements(p -> 'shares') s
    left join public.friends f on f.id = nullif(s ->> 'friend_id', '')::uuid and f.user_id = v_user
    where nullif(s ->> 'friend_id', '') is not null and f.id is null
  ) or (v_payer is not null and not exists (select 1 from public.friends where id = v_payer and user_id = v_user)) then
    raise exception 'friend not found' using errcode = 'P0002';
  end if;

  -- Group membership (you are always a member).
  if v_group is not null then
    perform 1 from public.groups where id = v_group and user_id = v_user;
    if not found then raise exception 'group not found' using errcode = 'P0002'; end if;
    if exists (
      select 1 from (
        select nullif(s ->> 'friend_id', '')::uuid as fid from jsonb_array_elements(p -> 'shares') s
        union select v_payer) x
      where x.fid is not null and not exists (select 1 from public.group_members gm where gm.group_id = v_group and gm.friend_id = x.fid)
    ) then
      raise exception 'everyone in the split must be a member of the group' using errcode = '22023';
    end if;
  elsif v_payer is not null and v_mine = 0 then
    raise exception 'an expense that doesn''t involve you can only be added inside a group' using errcode = '22023';
  end if;

  -- Resolve the transaction this split is attached to.
  if v_has_existing and v_existing.transaction_id is not null then
    select * into v_txn from public.transactions where id = v_existing.transaction_id for update;
    v_has_txn := found;
    v_owns := v_existing.owns_transaction;
  elsif nullif(p ->> 'transaction_id', '') is not null then
    select * into v_txn from public.transactions where id = (p ->> 'transaction_id')::uuid and user_id = v_user for update;
    if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
    v_has_txn := true;
    v_owns := false;
  end if;

  if v_has_txn and not v_owns then
    -- An existing (SMS/manual) expense you paid: its amount is fixed.
    if v_payer is not null then raise exception 'this expense came from your own transaction, so you paid it' using errcode = '22023'; end if;
    if v_txn.kind <> 'expense' or v_txn.deleted_at is not null then raise exception 'only active expenses can be split' using errcode = '22023'; end if;
    if v_txn.amount_minor <> v_total then raise exception 'split total must equal the transaction amount' using errcode = '22023'; end if;
  end if;
  if v_has_txn then
    v_currency := v_txn.currency;
    v_when := coalesce(nullif(p ->> 'occurred_at', '')::timestamptz, v_txn.occurred_at);
  else
    v_currency := coalesce(nullif(p ->> 'currency', ''), case when v_has_existing then v_existing.currency end, 'INR');
    v_when := coalesce(nullif(p ->> 'occurred_at', '')::timestamptz, case when v_has_existing then v_existing.occurred_at end);
    if v_when is null then raise exception 'date is required' using errcode = '22023'; end if;
  end if;
  if not v_has_txn and coalesce(nullif(trim(p ->> 'description'), ''), case when v_has_existing then v_existing.description end) is null then
    raise exception 'add a description' using errcode = '22023';
  end if;

  -- Upsert the split and its shares first (the guard trigger reads them).
  if v_has_existing then
    update public.splits set paid_by_friend_id = v_payer, total_minor = v_total, currency = v_currency,
      method = coalesce(nullif(p ->> 'method', ''), 'equal')::public.split_method,
      description = left(coalesce(nullif(trim(p ->> 'description'), ''), description), 120),
      group_id = v_group, occurred_at = v_when, revision = revision + 1
    where id = v_existing.id returning id into v_split_id;
  else
    insert into public.splits (user_id, transaction_id, group_id, paid_by_friend_id, total_minor, currency, method, description, occurred_at, owns_transaction)
    values (v_user, case when v_has_txn then v_txn.id end, v_group, v_payer, v_total, v_currency,
            coalesce(nullif(p ->> 'method', ''), 'equal')::public.split_method, left(nullif(trim(p ->> 'description'), ''), 120), v_when, false)
    returning id into v_split_id;
  end if;
  delete from public.split_shares where split_id = v_split_id;
  for v_share in select * from jsonb_array_elements(p -> 'shares') loop
    insert into public.split_shares (user_id, split_id, friend_id, share_minor, input)
    values (v_user, v_split_id, nullif(v_share ->> 'friend_id', '')::uuid, (v_share ->> 'share_minor')::bigint, left(nullif(v_share ->> 'input', ''), 20));
  end loop;

  -- Keep "your" transaction in step with the split.
  --   you paid  → transaction = full bill (what left your account)
  --   friend paid, your share > 0 → transaction = your share
  --   friend paid, your share = 0 → no transaction
  if not v_has_txn or v_owns then
    if v_payer is null or v_mine > 0 then
      if v_has_txn then
        update public.transactions set
          amount_minor = case when v_payer is null then v_total else v_mine end,
          occurred_at = v_when, deleted_at = null,
          merchant_label = left(coalesce(nullif(trim(p ->> 'description'), ''), merchant_label), 120),
          revision = revision + 1
        where id = v_txn.id;
      else
        insert into public.transactions (user_id, kind, amount_minor, currency, occurred_at, date_precision, date_source,
          merchant_label, category_id, status, source, notes)
        values (v_user, 'expense', case when v_payer is null then v_total else v_mine end, v_currency, v_when, 'exact', 'user',
          left(nullif(trim(p ->> 'description'), ''), 120),
          coalesce(nullif(p ->> 'category_id', '')::uuid, private.uncategorized_id(v_user)),
          'confirmed', 'manual', nullif(p ->> 'notes', ''))
        returning * into v_txn;
        v_has_txn := true;
        update public.splits set transaction_id = v_txn.id, owns_transaction = true where id = v_split_id;
        perform private.audit(v_user, v_txn.id, 'user', 'created', jsonb_build_object('source', 'split', 'split_id', v_split_id));
      end if;
    elsif v_has_txn then
      -- Your share dropped to zero: detach and remove the transaction it owned.
      update public.splits set transaction_id = null, owns_transaction = false where id = v_split_id;
      update public.transactions set deleted_at = now(), revision = revision + 1 where id = v_txn.id;
      perform private.audit(v_user, v_txn.id, 'user', 'deleted', jsonb_build_object('reason', 'split_no_longer_involves_you'));
      v_has_txn := false;
    end if;
  end if;

  if v_has_txn then
    perform private.audit(v_user, v_txn.id, 'user', 'split_saved',
      jsonb_build_object('split_id', v_split_id, 'group_id', v_group, 'paid_by_friend_id', v_payer, 'total_minor', v_total::text, 'your_share', v_mine::text));
  end if;
  return jsonb_build_object('split_id', v_split_id, 'transaction_id', case when v_has_txn then v_txn.id end);
end $$;

create or replace function public.delete_split(p_split_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user(); v_split public.splits;
begin
  select * into v_split from public.splits where id = p_split_id and user_id = v_user;
  if not found then raise exception 'split not found' using errcode = 'P0002'; end if;
  delete from public.splits where id = p_split_id;
  if v_split.transaction_id is not null then
    if v_split.owns_transaction then
      update public.transactions set deleted_at = now(), revision = revision + 1 where id = v_split.transaction_id;
    end if;
    perform private.audit(v_user, v_split.transaction_id, 'user', 'split_removed', jsonb_build_object('split_id', p_split_id));
  end if;
end $$;

-- Guard: owned transactions follow their split; others keep a fixed amount.
create or replace function private.guard_split_transaction() returns trigger
language plpgsql set search_path = '' as $$
declare v_split public.splits; v_mine bigint;
begin
  if new.amount_minor is not distinct from old.amount_minor and new.kind is not distinct from old.kind
     and new.currency is not distinct from old.currency then
    return new;
  end if;
  select * into v_split from public.splits where transaction_id = new.id;
  if not found then return new; end if;
  if new.kind <> 'expense' or new.currency <> v_split.currency then
    raise exception 'This transaction is split with friends. Remove the split before changing its type or currency.' using errcode = '23514';
  end if;
  if v_split.paid_by_friend_id is null and new.amount_minor <> v_split.total_minor then
    raise exception 'This transaction is split with friends. Edit the split to change the amount.' using errcode = '23514';
  end if;
  if v_split.paid_by_friend_id is not null then
    select share_minor into v_mine from public.split_shares where split_id = v_split.id and friend_id is null;
    if new.amount_minor <> coalesce(v_mine, -1) then
      raise exception 'This expense was paid by a friend. Edit the split to change your share.' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- Payments inside a group (any two members). Involving you → settlements.
-- p: { group_id, from_friend_id|null (null = you), to_friend_id|null, amount_minor, currency?, occurred_at?, notes?, transaction_id? }
-- -----------------------------------------------------------------------------
create or replace function public.record_group_payment(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_group uuid := (p ->> 'group_id')::uuid;
  v_from uuid := nullif(p ->> 'from_friend_id', '')::uuid;
  v_to uuid := nullif(p ->> 'to_friend_id', '')::uuid;
  v_id uuid;
begin
  perform 1 from public.groups where id = v_group and user_id = v_user;
  if not found then raise exception 'group not found' using errcode = 'P0002'; end if;
  if v_from is null and v_to is null then raise exception 'choose who paid whom' using errcode = '22023'; end if;
  if v_from = v_to then raise exception 'payer and receiver must be different' using errcode = '22023'; end if;
  if exists (select 1 from unnest(array[v_from, v_to]) x where x is not null
             and not exists (select 1 from public.group_members gm where gm.group_id = v_group and gm.friend_id = x)) then
    raise exception 'both people must be members of the group' using errcode = '22023';
  end if;
  if v_from is null or v_to is null then
    v_id := public.record_settlement(jsonb_build_object(
      'friend_id', coalesce(v_from, v_to),
      'direction', case when v_from is null then 'i_paid_friend' else 'friend_paid_me' end,
      'amount_minor', p ->> 'amount_minor', 'currency', p ->> 'currency', 'occurred_at', p ->> 'occurred_at',
      'transaction_id', p ->> 'transaction_id', 'notes', p ->> 'notes'));
    update public.settlements set group_id = v_group where id = v_id;
    return v_id;
  end if;
  insert into public.group_payments (user_id, group_id, from_friend_id, to_friend_id, amount_minor, currency, occurred_at, notes)
  values (v_user, v_group, v_from, v_to, (p ->> 'amount_minor')::bigint, coalesce(nullif(p ->> 'currency', ''), 'INR'),
          coalesce(nullif(p ->> 'occurred_at', '')::timestamptz, now()), left(nullif(p ->> 'notes', ''), 500))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.delete_group_payment(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.group_payments set deleted_at = now()
  where id = p_id and user_id = private.require_user() and deleted_at is null;
  if not found then raise exception 'payment not found' using errcode = 'P0002'; end if;
end $$;

-- -----------------------------------------------------------------------------
-- Group views. Member id null = you. net > 0: that member gets money back.
-- -----------------------------------------------------------------------------
create or replace function private.group_moves(p_group uuid)
returns table (member uuid, counterparty uuid, currency text, amount bigint, kind text)
language sql stable security invoker set search_path = '' as $$
  -- kind 'paid'/'share' feed member nets; kind 'owes' feeds pairwise debts (member owes counterparty).
  with active as (
    select sp.* from public.splits sp
    left join public.transactions t on t.id = sp.transaction_id
    where sp.group_id = p_group and (sp.transaction_id is null or t.deleted_at is null)
  )
  select a.paid_by_friend_id, null::uuid, a.currency::text, a.total_minor, 'paid' from active a
  union all
  select ss.friend_id, null, a.currency::text, -ss.share_minor, 'share'
    from active a join public.split_shares ss on ss.split_id = a.id
  union all
  select ss.friend_id, a.paid_by_friend_id, a.currency::text, ss.share_minor, 'owes'
    from active a join public.split_shares ss on ss.split_id = a.id
    where ss.friend_id is distinct from a.paid_by_friend_id and ss.share_minor > 0
  union all
  -- payments: payer's net goes up, receiver's down; payer's debt to receiver goes down.
  select case when s.direction = 'friend_paid_me' then s.friend_id end, null, s.currency::text, s.amount_minor, 'paid'
    from public.settlements s where s.group_id = p_group and s.deleted_at is null
  union all
  select case when s.direction = 'friend_paid_me' then null else s.friend_id end, null, s.currency::text, -s.amount_minor, 'share'
    from public.settlements s where s.group_id = p_group and s.deleted_at is null
  union all
  select case when s.direction = 'friend_paid_me' then s.friend_id end,
         case when s.direction = 'friend_paid_me' then null else s.friend_id end, s.currency::text, -s.amount_minor, 'owes'
    from public.settlements s where s.group_id = p_group and s.deleted_at is null
  union all
  select g.from_friend_id, null, g.currency::text, g.amount_minor, 'paid'
    from public.group_payments g where g.group_id = p_group and g.deleted_at is null
  union all
  select g.to_friend_id, null, g.currency::text, -g.amount_minor, 'share'
    from public.group_payments g where g.group_id = p_group and g.deleted_at is null
  union all
  select g.from_friend_id, g.to_friend_id, g.currency::text, -g.amount_minor, 'owes'
    from public.group_payments g where g.group_id = p_group and g.deleted_at is null
$$;

create or replace function public.group_summary(p_group_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid),
  g as (select * from public.groups where id = p_group_id and user_id = (select uid from me)),
  moves as (select * from private.group_moves(p_group_id) where exists (select 1 from g)),
  nets as (
    select member, currency, sum(amount) as net from moves where kind in ('paid', 'share') group by 1, 2
  ),
  pairs as (
    -- Normalise each pair so a < b ('me' sorts as an empty string), amount > 0 means a owes b.
    select case when coalesce(member::text, '') < coalesce(counterparty::text, '') then member else counterparty end as a,
           case when coalesce(member::text, '') < coalesce(counterparty::text, '') then counterparty else member end as b,
           currency,
           sum(case when coalesce(member::text, '') < coalesce(counterparty::text, '') then amount else -amount end) as amt
    from moves where kind = 'owes' group by 1, 2, 3
  ),
  spend as (
    select sp.currency, sum(sp.total_minor) as total, count(*) as n from public.splits sp
    left join public.transactions t on t.id = sp.transaction_id
    where sp.group_id = p_group_id and (sp.transaction_id is null or t.deleted_at is null) group by 1
  )
  select case when not exists (select 1 from g) then null else jsonb_build_object(
    'group', (select jsonb_build_object('id', id, 'name', name, 'kind', kind, 'simplify_debts', simplify_debts, 'archived', archived_at is not null) from g),
    'members', coalesce((select jsonb_agg(jsonb_build_object('friend_id', f.id, 'name', f.name, 'color', f.color) order by lower(f.name))
                         from public.group_members gm join public.friends f on f.id = gm.friend_id where gm.group_id = p_group_id), '[]'::jsonb),
    'nets', coalesce((select jsonb_agg(jsonb_build_object('member', member, 'currency', currency, 'net', net::text)) from nets where net <> 0), '[]'::jsonb),
    'pairwise', coalesce((select jsonb_agg(jsonb_build_object(
        'from', case when amt > 0 then a else b end, 'to', case when amt > 0 then b else a end,
        'currency', currency, 'amount', abs(amt)::text)) from pairs where amt <> 0), '[]'::jsonb),
    'spend', coalesce((select jsonb_agg(jsonb_build_object('currency', currency, 'total', total::text, 'count', n)) from spend), '[]'::jsonb)
  ) end
$$;

create or replace function public.group_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid)
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id, 'name', g.name, 'kind', g.kind, 'archived', g.archived_at is not null,
    'member_count', (select count(*) from public.group_members gm where gm.group_id = g.id),
    'member_names', (select coalesce(jsonb_agg(f.name order by lower(f.name)), '[]'::jsonb) from public.group_members gm join public.friends f on f.id = gm.friend_id where gm.group_id = g.id),
    'my_balances', (select coalesce(jsonb_agg(jsonb_build_object('currency', x.currency, 'net', x.net::text)), '[]'::jsonb)
                    from (select m.currency, sum(m.amount) as net from private.group_moves(g.id) m
                          where m.member is null and m.kind in ('paid', 'share') group by 1) x where x.net <> 0)
  ) order by g.archived_at nulls first, g.updated_at desc), '[]'::jsonb)
  from public.groups g where g.user_id = (select uid from me)
$$;

create or replace function public.group_activity(p_group_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid),
  items as (
    select 'expense' as type, sp.occurred_at, sp.id as split_id, sp.transaction_id, null::uuid as payment_id, null::text as payment_table,
      coalesce(sp.description, t.merchant_label, m.canonical_name, 'Shared expense') as title,
      sp.total_minor as total, sp.currency, sp.paid_by_friend_id as from_id, null::uuid as to_id,
      -- your effect: you paid → what others owe you; a friend paid → minus your share; else 0
      case when sp.paid_by_friend_id is null then sp.total_minor - coalesce((select share_minor from public.split_shares where split_id = sp.id and friend_id is null), 0)
           else -coalesce((select share_minor from public.split_shares where split_id = sp.id and friend_id is null), 0) end as effect,
      exists (select 1 from public.split_shares where split_id = sp.id and friend_id is null) or sp.paid_by_friend_id is null as involves_you
    from public.splits sp
    left join public.transactions t on t.id = sp.transaction_id
    left join public.merchants m on m.id = t.merchant_id
    where sp.group_id = p_group_id and sp.user_id = (select uid from me) and (sp.transaction_id is null or t.deleted_at is null)
    union all
    select 'payment', s.occurred_at, null, s.transaction_id, s.id, 'settlement', 'Payment', s.amount_minor, s.currency,
      case when s.direction = 'friend_paid_me' then s.friend_id end, case when s.direction = 'friend_paid_me' then null else s.friend_id end,
      case when s.direction = 'friend_paid_me' then -s.amount_minor else s.amount_minor end, true
    from public.settlements s where s.group_id = p_group_id and s.user_id = (select uid from me) and s.deleted_at is null
    union all
    select 'payment', gp.occurred_at, null, null, gp.id, 'group_payment', 'Payment', gp.amount_minor, gp.currency,
      gp.from_friend_id, gp.to_friend_id, 0, false
    from public.group_payments gp where gp.group_id = p_group_id and gp.user_id = (select uid from me) and gp.deleted_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'type', type, 'occurred_at', occurred_at, 'split_id', split_id, 'transaction_id', transaction_id,
    'payment_id', payment_id, 'payment_table', payment_table, 'title', title, 'total', total::text, 'currency', currency,
    'from_id', from_id, 'to_id', to_id, 'effect', effect::text, 'involves_you', involves_you) order by occurred_at desc), '[]'::jsonb)
  from items
$$;

-- friend_activity: include the group name and use the split's own date.
create or replace function public.friend_activity(p_friend_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select auth.uid() as uid),
  items as (
    select 'expense' as type, sp.occurred_at, sp.id as split_id, t.id as transaction_id, null::uuid as settlement_id,
      coalesce(sp.description, t.merchant_label, m.canonical_name, 'Shared expense') as title,
      sp.total_minor, sp.currency,
      case when sp.paid_by_friend_id is null then 'you' else 'friend' end as paid_by,
      case when sp.paid_by_friend_id is null
           then (select share_minor from public.split_shares where split_id = sp.id and friend_id = p_friend_id)
           else -(select share_minor from public.split_shares where split_id = sp.id and friend_id is null) end as effect,
      null::text as notes, gr.name as group_name
    from public.splits sp
    join public.transactions t on t.id = sp.transaction_id and t.deleted_at is null
    left join public.merchants m on m.id = t.merchant_id
    left join public.groups gr on gr.id = sp.group_id
    where sp.user_id = (select uid from me)
      and ((sp.paid_by_friend_id = p_friend_id and exists (select 1 from public.split_shares x where x.split_id = sp.id and x.friend_id is null))
           or (sp.paid_by_friend_id is null and exists (select 1 from public.split_shares x where x.split_id = sp.id and x.friend_id = p_friend_id)))
    union all
    select 'settlement', s.occurred_at, null, s.transaction_id, s.id,
      case when s.direction = 'friend_paid_me' then 'Paid you' else 'You paid' end,
      s.amount_minor, s.currency, case when s.direction = 'friend_paid_me' then 'friend' else 'you' end,
      case when s.direction = 'friend_paid_me' then -s.amount_minor else s.amount_minor end, s.notes, gr.name
    from public.settlements s left join public.groups gr on gr.id = s.group_id
    where s.user_id = (select uid from me) and s.friend_id = p_friend_id and s.deleted_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'type', type, 'occurred_at', occurred_at, 'split_id', split_id, 'transaction_id', transaction_id,
    'settlement_id', settlement_id, 'title', title, 'total', total_minor::text, 'currency', currency,
    'paid_by', paid_by, 'effect', coalesce(effect, 0)::text, 'notes', notes, 'group_name', group_name) order by occurred_at desc), '[]'::jsonb)
  from items
$$;

-- Export: add groups and group payments.
create or replace function public.export_data()
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.require_user();
  select jsonb_build_object(
    'format', 'finance-tracker-export', 'version', 3, 'exported_at', now(),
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
                         from public.transaction_audit x where x.user_id = auth.uid() and x.actor_type = 'user'), '[]'),
    'friends', coalesce((select jsonb_agg(to_jsonb(f) - 'user_id') from public.friends f where f.user_id = auth.uid()), '[]'),
    'groups', coalesce((select jsonb_agg((to_jsonb(g) - 'user_id') || jsonb_build_object('member_ids',
                          (select coalesce(jsonb_agg(gm.friend_id), '[]'::jsonb) from public.group_members gm where gm.group_id = g.id)))
                         from public.groups g where g.user_id = auth.uid()), '[]'),
    'splits', coalesce((select jsonb_agg((to_jsonb(s) - 'user_id' - 'total_minor')
                          || jsonb_build_object('total_minor', s.total_minor::text,
                               'shares', (select jsonb_agg(jsonb_build_object('friend_id', x.friend_id, 'share_minor', x.share_minor::text, 'input', x.input))
                                          from public.split_shares x where x.split_id = s.id)))
                         from public.splits s where s.user_id = auth.uid()), '[]'),
    'settlements', coalesce((select jsonb_agg((to_jsonb(s) - 'user_id' - 'amount_minor') || jsonb_build_object('amount_minor', s.amount_minor::text))
                         from public.settlements s where s.user_id = auth.uid()), '[]'),
    'group_payments', coalesce((select jsonb_agg((to_jsonb(g) - 'user_id' - 'amount_minor') || jsonb_build_object('amount_minor', g.amount_minor::text))
                         from public.group_payments g where g.user_id = auth.uid()), '[]')
  )
$$;

revoke execute on function public.save_group(jsonb), public.record_group_payment(jsonb), public.delete_group_payment(uuid),
  public.group_summary(uuid), public.group_list(), public.group_activity(uuid) from public, anon;
grant execute on function public.save_group(jsonb), public.record_group_payment(jsonb), public.delete_group_payment(uuid),
  public.group_summary(uuid), public.group_list(), public.group_activity(uuid) to authenticated;
-- group_moves is an internal helper used by the definer functions above.
revoke execute on function private.group_moves(uuid) from public, anon, authenticated;
