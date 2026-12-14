-- =============================================================================
-- Splitting with friends (Splitwise-style)
--
-- Model
--   * friends: contacts owned by the user. They have no login and see nothing.
--   * splits: one per transaction. Either YOU paid (an existing expense, e.g.
--     from SMS) or a FRIEND paid (the transaction then holds only YOUR share).
--   * split_shares: who consumed how much. friend_id NULL = you.
--   * settlements: repayments between you and a friend, optionally linked to the
--     bank transaction that moved the money (so it isn't counted as income/spend).
--
-- Reporting rule: spending counts only YOUR share.
--   you paid, split   → spending = amount − friends' shares
--   friend paid       → spending = transaction amount (= your share)
--   settlement-linked → excluded from income and spending
--
-- Balances are tracked only between you and each friend (no friend↔friend debts).
-- =============================================================================

create table public.friends (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 60),
  contact text check (char_length(contact) <= 120),
  color text check (color ~ '^#[0-9a-fA-F]{6}$'),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create unique index friends_name on public.friends (user_id, lower(name)) where archived_at is null;

create type public.split_method as enum ('equal', 'exact', 'percent', 'shares');
create type public.settlement_direction as enum ('friend_paid_me', 'i_paid_friend');

create table public.splits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  transaction_id uuid not null unique,
  -- NULL = you paid the whole bill; otherwise this friend paid it.
  paid_by_friend_id uuid,
  total_minor bigint not null check (total_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  method public.split_method not null default 'equal',
  description text check (char_length(description) <= 120),
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete cascade,
  foreign key (paid_by_friend_id, user_id) references public.friends (id, user_id)
);
create index splits_payer on public.splits (user_id, paid_by_friend_id);

create table public.split_shares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  split_id uuid not null,
  friend_id uuid, -- NULL = you
  share_minor bigint not null check (share_minor >= 0),
  -- What the user typed for exact/percent/shares methods (display only).
  input text check (char_length(input) <= 20),
  foreign key (split_id, user_id) references public.splits (id, user_id) on delete cascade,
  foreign key (friend_id, user_id) references public.friends (id, user_id)
);
create unique index split_shares_unique on public.split_shares (split_id, coalesce(friend_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index split_shares_friend on public.split_shares (user_id, friend_id);

create table public.settlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  friend_id uuid not null,
  direction public.settlement_direction not null,
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  occurred_at timestamptz not null,
  -- Optional: the bank transaction that moved this money.
  transaction_id uuid,
  notes text check (char_length(notes) <= 500),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (friend_id, user_id) references public.friends (id, user_id),
  foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete set null (transaction_id)
);
create unique index settlements_txn on public.settlements (transaction_id) where transaction_id is not null and deleted_at is null;
create index settlements_friend on public.settlements (user_id, friend_id, occurred_at desc);

do $$
declare t text;
begin
  foreach t in array array['friends', 'splits', 'settlements'] loop
    execute format('create trigger %I_touch before update on public.%I for each row execute function private.touch_updated_at()', t, t);
  end loop;
  foreach t in array array['friends', 'splits', 'split_shares', 'settlements'] loop
    execute format('create trigger %I_owner before update on public.%I for each row execute function private.forbid_owner_change()', t, t);
  end loop;
end $$;

-- A split transaction's amount must stay consistent with its split.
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

create trigger transactions_split_guard before update of amount_minor, kind, currency on public.transactions
  for each row execute function private.guard_split_transaction();

-- -----------------------------------------------------------------------------
-- Access control
-- -----------------------------------------------------------------------------
revoke all on public.friends, public.splits, public.split_shares, public.settlements from anon, authenticated;
grant select, insert, update, delete on public.friends, public.splits, public.split_shares, public.settlements to service_role;

alter table public.friends enable row level security;
alter table public.splits enable row level security;
alter table public.split_shares enable row level security;
alter table public.settlements enable row level security;

grant select, insert on public.friends to authenticated;
grant update (name, contact, color, archived_at) on public.friends to authenticated;
create policy friends_select on public.friends for select to authenticated using (user_id = (select auth.uid()));
create policy friends_insert on public.friends for insert to authenticated with check (user_id = (select auth.uid()));
create policy friends_update on public.friends for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Splits, shares and settlements: read own; writes only through RPCs below.
grant select on public.splits, public.split_shares, public.settlements to authenticated;
create policy splits_select on public.splits for select to authenticated using (user_id = (select auth.uid()));
create policy split_shares_select on public.split_shares for select to authenticated using (user_id = (select auth.uid()));
create policy settlements_select on public.settlements for select to authenticated using (user_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- RPCs
-- -----------------------------------------------------------------------------

/*
 * Create or replace the split for a transaction.
 *   p: {
 *     transaction_id?        existing expense you paid (required unless a friend paid)
 *     paid_by_friend_id?     set when a friend paid; omit/null when you paid
 *     total_minor            full bill (text)
 *     currency?, method, description?
 *     shares: [{ friend_id|null, share_minor, input? }]   friend_id null = you
 *     -- only when a friend paid and no transaction exists yet:
 *     occurred_at, category_id?, notes?
 *   }
 * Returns { split_id, transaction_id }.
 */
create or replace function public.save_split(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_txn public.transactions;
  v_payer uuid := nullif(p ->> 'paid_by_friend_id', '')::uuid;
  v_total bigint := (p ->> 'total_minor')::bigint;
  v_currency text;
  v_sum bigint;
  v_mine bigint;
  v_friends int;
  v_split_id uuid;
  v_share jsonb;
  v_existing public.splits;
begin
  if v_total is null or v_total <= 0 then raise exception 'total must be greater than zero' using errcode = '22023'; end if;
  if jsonb_typeof(p -> 'shares') <> 'array' or jsonb_array_length(p -> 'shares') = 0 then
    raise exception 'at least one share is required' using errcode = '22023';
  end if;

  select coalesce(sum((s ->> 'share_minor')::bigint), 0),
         count(*) filter (where nullif(s ->> 'friend_id', '') is not null),
         coalesce(sum((s ->> 'share_minor')::bigint) filter (where nullif(s ->> 'friend_id', '') is null), 0)
    into v_sum, v_friends, v_mine
  from jsonb_array_elements(p -> 'shares') s;
  if v_sum <> v_total then
    raise exception 'shares add up to %, but the total is %', v_sum, v_total using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p -> 'shares') s where (s ->> 'share_minor')::bigint < 0) then
    raise exception 'shares cannot be negative' using errcode = '22023';
  end if;
  if v_friends = 0 then raise exception 'choose at least one friend to split with' using errcode = '22023'; end if;
  if (select count(*) from jsonb_array_elements(p -> 'shares') s) <>
     (select count(distinct coalesce(nullif(s ->> 'friend_id', ''), 'me')) from jsonb_array_elements(p -> 'shares') s) then
    raise exception 'each person can appear only once' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p -> 'shares') s
    left join public.friends f on f.id = nullif(s ->> 'friend_id', '')::uuid and f.user_id = v_user
    where nullif(s ->> 'friend_id', '') is not null and f.id is null
  ) then
    raise exception 'friend not found' using errcode = 'P0002';
  end if;

  if v_payer is null then
    -- You paid: split an existing expense.
    select * into v_txn from public.transactions
    where id = nullif(p ->> 'transaction_id', '')::uuid and user_id = v_user for update;
    if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
    if v_txn.kind <> 'expense' or v_txn.deleted_at is not null then
      raise exception 'only active expenses can be split' using errcode = '22023';
    end if;
    if v_txn.amount_minor <> v_total then
      raise exception 'split total must equal the transaction amount' using errcode = '22023';
    end if;
    v_currency := v_txn.currency;
    select * into v_existing from public.splits where transaction_id = v_txn.id;
    if found and v_existing.paid_by_friend_id is not null then
      raise exception 'this expense was recorded as paid by a friend' using errcode = '22023';
    end if;
  else
    -- A friend paid: your share becomes (or updates) your expense.
    perform 1 from public.friends where id = v_payer and user_id = v_user;
    if not found then raise exception 'friend not found' using errcode = 'P0002'; end if;
    if v_mine <= 0 then raise exception 'your share must be greater than zero when a friend paid' using errcode = '22023'; end if;
    v_currency := coalesce(nullif(p ->> 'currency', ''), 'INR');
    if nullif(p ->> 'transaction_id', '') is not null then
      select * into v_txn from public.transactions
      where id = (p ->> 'transaction_id')::uuid and user_id = v_user for update;
      if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
      select * into v_existing from public.splits where transaction_id = v_txn.id;
      if not found or v_existing.paid_by_friend_id is null then
        raise exception 'only expenses created as "paid by a friend" can change payer' using errcode = '22023';
      end if;
      v_currency := v_txn.currency;
    else
      if (p ->> 'occurred_at') is null then raise exception 'date is required' using errcode = '22023'; end if;
      insert into public.transactions (user_id, kind, amount_minor, currency, occurred_at, date_precision, date_source,
        merchant_label, category_id, status, source, notes)
      values (v_user, 'expense', v_mine, v_currency, (p ->> 'occurred_at')::timestamptz, 'exact', 'user',
        left(nullif(p ->> 'description', ''), 120),
        coalesce(nullif(p ->> 'category_id', '')::uuid, private.uncategorized_id(v_user)),
        'confirmed', 'manual', nullif(p ->> 'notes', ''))
      returning * into v_txn;
      perform private.audit(v_user, v_txn.id, 'user', 'created', jsonb_build_object('source', 'paid_by_friend'));
    end if;
  end if;

  insert into public.splits (user_id, transaction_id, paid_by_friend_id, total_minor, currency, method, description)
  values (v_user, v_txn.id, v_payer, v_total, v_currency,
          coalesce(nullif(p ->> 'method', ''), 'equal')::public.split_method, left(nullif(p ->> 'description', ''), 120))
  on conflict (transaction_id) do update set
    paid_by_friend_id = excluded.paid_by_friend_id, total_minor = excluded.total_minor, method = excluded.method,
    description = excluded.description, revision = public.splits.revision + 1
  returning id into v_split_id;

  delete from public.split_shares where split_id = v_split_id;
  for v_share in select * from jsonb_array_elements(p -> 'shares') loop
    insert into public.split_shares (user_id, split_id, friend_id, share_minor, input)
    values (v_user, v_split_id, nullif(v_share ->> 'friend_id', '')::uuid, (v_share ->> 'share_minor')::bigint,
            left(nullif(v_share ->> 'input', ''), 20));
  end loop;

  -- Friend paid: keep the transaction equal to your share (guard trigger checks this).
  if v_payer is not null and v_txn.amount_minor <> v_mine then
    update public.transactions set amount_minor = v_mine, revision = revision + 1 where id = v_txn.id;
  end if;

  perform private.audit(v_user, v_txn.id, 'user', 'split_saved',
    jsonb_build_object('split_id', v_split_id, 'paid_by_friend_id', v_payer, 'total_minor', v_total::text, 'your_share', v_mine::text));
  return jsonb_build_object('split_id', v_split_id, 'transaction_id', v_txn.id);
end $$;

-- Remove a split. If a friend paid, the transaction holding your share is deleted too (soft, undoable).
create or replace function public.delete_split(p_split_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user(); v_split public.splits;
begin
  select * into v_split from public.splits where id = p_split_id and user_id = v_user;
  if not found then raise exception 'split not found' using errcode = 'P0002'; end if;
  delete from public.splits where id = p_split_id;
  if v_split.paid_by_friend_id is not null then
    update public.transactions set deleted_at = now(), revision = revision + 1 where id = v_split.transaction_id;
  end if;
  perform private.audit(v_user, v_split.transaction_id, 'user', 'split_removed', jsonb_build_object('split_id', p_split_id));
end $$;

/*
 * Record a repayment.
 *   p: { friend_id, direction ('friend_paid_me'|'i_paid_friend'), amount_minor, currency?, occurred_at,
 *        transaction_id?, notes? }
 * Linking a transaction excludes it from income/spending: a friend's UPI credit
 * must be an income/refund/transfer; your payment to a friend an expense/transfer.
 */
create or replace function public.record_settlement(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_dir public.settlement_direction := (p ->> 'direction')::public.settlement_direction;
  v_txn public.transactions;
  v_currency text := coalesce(nullif(p ->> 'currency', ''), 'INR');
  v_id uuid;
begin
  perform 1 from public.friends where id = (p ->> 'friend_id')::uuid and user_id = v_user;
  if not found then raise exception 'friend not found' using errcode = 'P0002'; end if;
  if nullif(p ->> 'transaction_id', '') is not null then
    select * into v_txn from public.transactions where id = (p ->> 'transaction_id')::uuid and user_id = v_user;
    if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
    if v_dir = 'friend_paid_me' and v_txn.kind not in ('income', 'refund', 'transfer') then
      raise exception 'link a money-in transaction for a repayment you received' using errcode = '22023';
    end if;
    if v_dir = 'i_paid_friend' and v_txn.kind not in ('expense', 'transfer') then
      raise exception 'link a money-out transaction for a repayment you made' using errcode = '22023';
    end if;
    if exists (select 1 from public.splits where transaction_id = v_txn.id) then
      raise exception 'a split expense cannot also be a repayment' using errcode = '22023';
    end if;
    v_currency := v_txn.currency;
  end if;
  insert into public.settlements (user_id, friend_id, direction, amount_minor, currency, occurred_at, transaction_id, notes)
  values (v_user, (p ->> 'friend_id')::uuid, v_dir, (p ->> 'amount_minor')::bigint, v_currency,
          coalesce((p ->> 'occurred_at')::timestamptz, now()), nullif(p ->> 'transaction_id', '')::uuid,
          left(nullif(p ->> 'notes', ''), 500))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.delete_settlement(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.settlements set deleted_at = now()
  where id = p_id and user_id = private.require_user() and deleted_at is null;
  if not found then raise exception 'settlement not found' using errcode = 'P0002'; end if;
end $$;

-- Per-friend, per-currency balances. net > 0: the friend owes you.
create or replace function public.friend_balances()
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select auth.uid() as uid),
  movements as (
    -- You paid: each friend owes you their share.
    select ss.friend_id, sp.currency, ss.share_minor as amount
    from public.splits sp
    join public.split_shares ss on ss.split_id = sp.id and ss.friend_id is not null
    join public.transactions t on t.id = sp.transaction_id and t.deleted_at is null
    where sp.user_id = (select uid from me) and sp.paid_by_friend_id is null
    union all
    -- A friend paid: you owe them your share.
    select sp.paid_by_friend_id, sp.currency, -ss.share_minor
    from public.splits sp
    join public.split_shares ss on ss.split_id = sp.id and ss.friend_id is null
    join public.transactions t on t.id = sp.transaction_id and t.deleted_at is null
    where sp.user_id = (select uid from me) and sp.paid_by_friend_id is not null
    union all
    select s.friend_id, s.currency, case when s.direction = 'friend_paid_me' then -s.amount_minor else s.amount_minor end
    from public.settlements s
    where s.user_id = (select uid from me) and s.deleted_at is null
  ),
  per as (
    select friend_id, currency, sum(amount) as net from movements group by 1, 2
  ),
  tot as (
    select currency,
      coalesce(sum(net) filter (where net > 0), 0) as owed_to_you,
      coalesce(-sum(net) filter (where net < 0), 0) as you_owe,
      sum(net) as net
    from per group by currency
  )
  select jsonb_build_object(
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
        'friend_id', f.id, 'name', f.name, 'color', f.color, 'contact', f.contact, 'archived', f.archived_at is not null,
        'balances', coalesce((select jsonb_agg(jsonb_build_object('currency', p.currency, 'net', p.net::text) order by p.currency)
                              from per p where p.friend_id = f.id and p.net <> 0), '[]'::jsonb))
        order by f.archived_at nulls first, lower(f.name))
      from public.friends f where f.user_id = (select uid from me)), '[]'::jsonb),
    'totals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'currency', currency, 'owed_to_you', owed_to_you::text, 'you_owe', you_owe::text, 'net', net::text)
        order by currency)
      from tot), '[]'::jsonb)
  )
$$;

-- Chronological shared activity with one friend.
create or replace function public.friend_activity(p_friend_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select auth.uid() as uid),
  items as (
    select 'expense' as type, t.occurred_at, sp.id as split_id, t.id as transaction_id, null::uuid as settlement_id,
      coalesce(sp.description, t.merchant_label, m.canonical_name, 'Shared expense') as title,
      sp.total_minor, sp.currency,
      case when sp.paid_by_friend_id is null then 'you' else 'friend' end as paid_by,
      case when sp.paid_by_friend_id is null
           then (select share_minor from public.split_shares where split_id = sp.id and friend_id = p_friend_id)
           else -(select share_minor from public.split_shares where split_id = sp.id and friend_id is null) end as effect,
      null::text as notes
    from public.splits sp
    join public.transactions t on t.id = sp.transaction_id and t.deleted_at is null
    left join public.merchants m on m.id = t.merchant_id
    where sp.user_id = (select uid from me)
      and (sp.paid_by_friend_id = p_friend_id
           or (sp.paid_by_friend_id is null and exists (select 1 from public.split_shares x where x.split_id = sp.id and x.friend_id = p_friend_id)))
    union all
    select 'settlement', s.occurred_at, null, s.transaction_id, s.id,
      case when s.direction = 'friend_paid_me' then 'Paid you' else 'You paid' end,
      s.amount_minor, s.currency, case when s.direction = 'friend_paid_me' then 'friend' else 'you' end,
      case when s.direction = 'friend_paid_me' then -s.amount_minor else s.amount_minor end, s.notes
    from public.settlements s
    where s.user_id = (select uid from me) and s.friend_id = p_friend_id and s.deleted_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'type', type, 'occurred_at', occurred_at, 'split_id', split_id, 'transaction_id', transaction_id,
    'settlement_id', settlement_id, 'title', title, 'total', total_minor::text, 'currency', currency,
    'paid_by', paid_by, 'effect', coalesce(effect, 0)::text, 'notes', notes) order by occurred_at desc), '[]'::jsonb)
  from items
$$;

-- -----------------------------------------------------------------------------
-- Reports: count only YOUR share; exclude settlement-linked transactions.
-- -----------------------------------------------------------------------------
create or replace function public.report_month_summary(p_start timestamptz, p_end timestamptz)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select auth.uid() as uid),
  base as (
    select t.id, t.kind, t.currency, t.category_id, t.merchant_id, t.merchant_label, t.original_transaction_id,
      case when t.kind = 'expense' then t.amount_minor - coalesce(lent.amount, 0) else t.amount_minor end as amount_minor,
      case when t.kind = 'expense' then coalesce(lent.amount, 0) else 0 end as lent_minor,
      o.category_id as orig_category_id, o.merchant_id as orig_merchant_id, o.merchant_label as orig_merchant_label
    from public.transactions t
    left join public.transactions o on o.id = t.original_transaction_id
    left join lateral (
      select sum(ss.share_minor) as amount from public.splits sp
      join public.split_shares ss on ss.split_id = sp.id and ss.friend_id is not null
      where sp.transaction_id = t.id and sp.paid_by_friend_id is null
    ) lent on true
    where t.user_id = (select uid from me) and t.status = 'confirmed' and t.deleted_at is null
      and t.occurred_at >= p_start and t.occurred_at < p_end
      and not exists (select 1 from public.settlements s where s.transaction_id = t.id and s.deleted_at is null)
  ),
  totals as (
    select currency,
      sum(amount_minor) filter (where kind = 'expense') as gross_expense,
      sum(lent_minor) filter (where kind = 'expense') as lent,
      sum(amount_minor) filter (where kind = 'refund') as refunds,
      sum(amount_minor) filter (where kind = 'refund' and original_transaction_id is null) as unallocated_refunds,
      sum(amount_minor) filter (where kind = 'income') as income,
      sum(amount_minor) filter (where kind = 'transfer') as transfers,
      count(*) as txn_count
    from base group by currency
  ),
  cat as (
    select b.currency, case when b.kind = 'refund' then b.orig_category_id else b.category_id end as category_id,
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
        'paid_for_friends', coalesce(lent, 0)::text,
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

create or replace function public.report_series(p_start timestamptz, p_end timestamptz, p_bucket text, p_tz text, p_currency text default 'INR')
returns jsonb language sql stable security invoker set search_path = '' as $$
  with buckets as (
    select g as local_start
    from generate_series(
      date_trunc(p_bucket, p_start at time zone p_tz),
      date_trunc(p_bucket, (p_end - interval '1 microsecond') at time zone p_tz),
      case when p_bucket = 'month' then interval '1 month' else interval '1 day' end) g
  ),
  eff as (
    select t.occurred_at, t.kind,
      case when t.kind = 'expense' then t.amount_minor - coalesce((
        select sum(ss.share_minor) from public.splits sp
        join public.split_shares ss on ss.split_id = sp.id and ss.friend_id is not null
        where sp.transaction_id = t.id and sp.paid_by_friend_id is null), 0) else t.amount_minor end as amount_minor
    from public.transactions t
    where t.user_id = auth.uid() and t.status = 'confirmed' and t.deleted_at is null and t.currency = p_currency
      and t.occurred_at >= p_start and t.occurred_at < p_end
      and not exists (select 1 from public.settlements s where s.transaction_id = t.id and s.deleted_at is null)
  ),
  agg as (
    select date_trunc(p_bucket, e.occurred_at at time zone p_tz) as local_start,
      sum(e.amount_minor) filter (where e.kind = 'expense') as expense,
      sum(e.amount_minor) filter (where e.kind = 'refund') as refunds,
      sum(e.amount_minor) filter (where e.kind = 'income') as income
    from eff e group by 1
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
      sum(case when t.kind = 'expense' then t.amount_minor - coalesce((
            select sum(ss.share_minor) from public.splits sp
            join public.split_shares ss on ss.split_id = sp.id and ss.friend_id is not null
            where sp.transaction_id = t.id and sp.paid_by_friend_id is null), 0)
          else -t.amount_minor end) as spent
    from public.transactions t left join public.transactions o on o.id = t.original_transaction_id
    where t.user_id = (select user_id from me) and t.status = 'confirmed' and t.deleted_at is null
      and (t.kind = 'expense' or (t.kind = 'refund' and t.original_transaction_id is not null))
      and t.occurred_at >= (select s from range) and t.occurred_at < (select e from range)
      and not exists (select 1 from public.settlements st where st.transaction_id = t.id and st.deleted_at is null)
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

-- Export now includes friends, splits and settlements.
create or replace function public.export_data()
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.require_user();
  select jsonb_build_object(
    'format', 'finance-tracker-export', 'version', 2, 'exported_at', now(),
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
    'splits', coalesce((select jsonb_agg((to_jsonb(s) - 'user_id' - 'total_minor')
                          || jsonb_build_object('total_minor', s.total_minor::text,
                               'shares', (select jsonb_agg(jsonb_build_object('friend_id', x.friend_id, 'share_minor', x.share_minor::text, 'input', x.input))
                                          from public.split_shares x where x.split_id = s.id)))
                         from public.splits s where s.user_id = auth.uid()), '[]'),
    'settlements', coalesce((select jsonb_agg((to_jsonb(s) - 'user_id' - 'amount_minor') || jsonb_build_object('amount_minor', s.amount_minor::text))
                         from public.settlements s where s.user_id = auth.uid()), '[]')
  )
$$;

revoke execute on function public.save_split(jsonb), public.delete_split(uuid), public.record_settlement(jsonb),
  public.delete_settlement(uuid), public.friend_balances(), public.friend_activity(uuid) from public, anon;
grant execute on function public.save_split(jsonb), public.delete_split(uuid), public.record_settlement(jsonb),
  public.delete_settlement(uuid), public.friend_balances(), public.friend_activity(uuid) to authenticated;
-- create or replace keeps existing grants for the redefined report/export functions.
