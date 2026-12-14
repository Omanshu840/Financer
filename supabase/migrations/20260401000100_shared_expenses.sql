-- =============================================================================
-- Shared expenses between registered users (replaces contact-style friends)
--
-- Friends are now other accounts on this app (created by the admin; public
-- signup stays off). Anything you share is one record that everyone involved
-- can see in their own login.
--
--   friendships            mutual; added by the friend's account email
--   groups, group_members  shared by every member
--   shared_expenses        one record per expense: description, total, payer,
--                          date, optional group. Visible to the payer, everyone
--                          with a share, and (for group expenses) all members.
--   shared_expense_shares  who owes how much (user ids)
--   payments               repayments between two people (optionally in a group)
--   payment_links          PRIVATE: links a payment to YOUR bank transaction so
--                          it isn't counted as income/spending
--
-- Your ledger stays private. Nobody else ever sees your transactions, merchants,
-- accounts or SMS. What friends see is only what's on the shared expense.
--
-- Reporting rule (unchanged): spending counts only your share.
--   * Every participant with a share gets a transaction for that share in their
--     own ledger (source 'shared'). It follows the expense: amount and date are
--     locked, category/notes are theirs to change.
--   * The payer may instead link their own bank/SMS transaction
--     (payer_transaction_id). That transaction then counts as
--     amount − what others owe, and no separate share transaction is created.
--   * Transactions linked to a payment are excluded from income and spending.
--
-- WARNING: drops the earlier contact-based friends/splits/groups tables. That
-- data can't be mapped to accounts automatically. Export first if you had any.
-- =============================================================================

-- ---- Remove the contact-based model ----------------------------------------
drop trigger if exists transactions_split_guard on public.transactions;
drop function if exists public.save_split(jsonb);
drop function if exists public.delete_split(uuid);
drop function if exists public.record_settlement(jsonb);
drop function if exists public.delete_settlement(uuid);
drop function if exists public.friend_balances();
drop function if exists public.friend_activity(uuid);
drop function if exists public.save_group(jsonb);
drop function if exists public.record_group_payment(jsonb);
drop function if exists public.delete_group_payment(uuid);
drop function if exists public.group_summary(uuid);
drop function if exists public.group_list();
drop function if exists public.group_activity(uuid);
drop function if exists private.group_moves(uuid);
drop function if exists private.guard_split_transaction();
-- Transactions created by the old splits (your share of a friend-paid bill)
-- stay as ordinary manual transactions, so your past spending is unchanged.
drop table if exists public.group_payments, public.settlements, public.split_shares, public.splits,
  public.group_members, public.groups, public.friends cascade;
drop type if exists public.settlement_direction;

-- ---- Tables ------------------------------------------------------------------
create table public.friendships (
  user_id uuid not null references auth.users (id) on delete cascade,
  friend_user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, friend_user_id),
  check (user_id <> friend_user_id)
);

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users (id) on delete set null,
  name text not null check (char_length(trim(name)) between 1 and 60),
  kind public.group_kind not null default 'other',
  simplify_debts boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_members_user on public.group_members (user_id);

create table public.shared_expenses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid references public.groups (id),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  payer_user_id uuid not null references auth.users (id),
  -- The payer's own bank/SMS transaction (private to the payer).
  payer_transaction_id uuid,
  total_minor bigint not null check (total_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  method public.split_method not null default 'equal',
  description text not null check (char_length(trim(description)) between 1 and 120),
  occurred_at timestamptz not null,
  revision int not null default 1,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shared_expenses_payer_txn_fk foreign key (payer_transaction_id) references public.transactions (id) on delete set null
);
create unique index shared_expenses_payer_txn on public.shared_expenses (payer_transaction_id)
  where payer_transaction_id is not null and deleted_at is null;
create index shared_expenses_group on public.shared_expenses (group_id, occurred_at desc) where group_id is not null;
create index shared_expenses_payer on public.shared_expenses (payer_user_id);

create table public.shared_expense_shares (
  expense_id uuid not null references public.shared_expenses (id) on delete cascade,
  user_id uuid not null references auth.users (id),
  share_minor bigint not null check (share_minor >= 0),
  -- What was typed for exact/percent/shares (display only).
  input text check (char_length(input) <= 20),
  primary key (expense_id, user_id)
);
create index shared_expense_shares_user on public.shared_expense_shares (user_id);

alter table public.transactions add column shared_expense_id uuid
  constraint transactions_shared_expense_fk references public.shared_expenses (id) on delete set null;
create unique index transactions_shared_expense on public.transactions (shared_expense_id, user_id) where shared_expense_id is not null;

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  group_id uuid references public.groups (id),
  created_by uuid references auth.users (id) on delete set null,
  from_user_id uuid not null references auth.users (id),
  to_user_id uuid not null references auth.users (id),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  occurred_at timestamptz not null,
  notes text check (char_length(notes) <= 500),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_user_id <> to_user_id)
);
create index payments_from on public.payments (from_user_id, occurred_at desc);
create index payments_to on public.payments (to_user_id, occurred_at desc);
create index payments_group on public.payments (group_id, occurred_at desc) where group_id is not null;

create table public.payment_links (
  payment_id uuid not null references public.payments (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  transaction_id uuid not null unique,
  created_at timestamptz not null default now(),
  primary key (payment_id, user_id),
  foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['groups', 'shared_expenses', 'payments'] loop
    execute format('create trigger %I_touch before update on public.%I for each row execute function private.touch_updated_at()', t, t);
  end loop;
end $$;

-- ---- Visibility helpers (used by RLS, so they live in public) ---------------
create or replace function public.ft_is_group_member(p_group uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.group_members where group_id = p_group and user_id = auth.uid())
$$;

create or replace function public.ft_can_see_expense(p_expense uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.shared_expenses e
    where e.id = p_expense and (
      e.payer_user_id = auth.uid()
      or exists (select 1 from public.shared_expense_shares s where s.expense_id = e.id and s.user_id = auth.uid())
      or (e.group_id is not null and exists (select 1 from public.group_members m where m.group_id = e.group_id and m.user_id = auth.uid()))))
$$;

create or replace function public.ft_can_see_payment(p_payment uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.payments p
    where p.id = p_payment and (
      auth.uid() in (p.from_user_id, p.to_user_id)
      or (p.group_id is not null and exists (select 1 from public.group_members m where m.group_id = p.group_id and m.user_id = auth.uid()))))
$$;

revoke execute on function public.ft_is_group_member(uuid), public.ft_can_see_expense(uuid), public.ft_can_see_payment(uuid) from public, anon;
grant execute on function public.ft_is_group_member(uuid), public.ft_can_see_expense(uuid), public.ft_can_see_payment(uuid) to authenticated;

-- ---- Grants & RLS (read-only for clients; writes go through the RPCs) -------
revoke all on public.friendships, public.groups, public.group_members, public.shared_expenses,
  public.shared_expense_shares, public.payments, public.payment_links from anon, authenticated;
grant select, insert, update, delete on public.friendships, public.groups, public.group_members, public.shared_expenses,
  public.shared_expense_shares, public.payments, public.payment_links to service_role;
grant select on public.friendships, public.groups, public.group_members, public.shared_expenses,
  public.shared_expense_shares, public.payments, public.payment_links to authenticated;

alter table public.friendships enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.shared_expenses enable row level security;
alter table public.shared_expense_shares enable row level security;
alter table public.payments enable row level security;
alter table public.payment_links enable row level security;

create policy friendships_select on public.friendships for select to authenticated using (user_id = (select auth.uid()));
create policy groups_select on public.groups for select to authenticated using (public.ft_is_group_member(id));
create policy group_members_select on public.group_members for select to authenticated using (public.ft_is_group_member(group_id));
create policy shared_expenses_select on public.shared_expenses for select to authenticated using (public.ft_can_see_expense(id));
create policy shared_expense_shares_select on public.shared_expense_shares for select to authenticated using (public.ft_can_see_expense(expense_id));
create policy payments_select on public.payments for select to authenticated using (public.ft_can_see_payment(id));
create policy payment_links_select on public.payment_links for select to authenticated using (user_id = (select auth.uid()));

-- ---- Internal helpers ---------------------------------------------------------
-- Name other people see: your display name, else the part of your email before '@'.
create or replace function private.person_name(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(trim(p.display_name), ''), split_part(u.email, '@', 1), 'Someone')
  from auth.users u left join public.profiles p on p.user_id = u.id where u.id = p_user
$$;

create or replace function private.person(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('user_id', p_user, 'name', private.person_name(p_user))
$$;

create or replace function private.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friendships where user_id = a and friend_user_id = b)
$$;

-- Every debt as (debtor owes creditor amount). A payment from X to Y means Y now
-- owes X that amount back (cancelling X's earlier debt).
create or replace function private.debts(p_group uuid default null, p_user uuid default null)
returns table (debtor uuid, creditor uuid, currency text, amount bigint, group_id uuid)
language sql stable security definer set search_path = '' as $$
  select s.user_id, e.payer_user_id, e.currency::text, s.share_minor, e.group_id
  from public.shared_expenses e join public.shared_expense_shares s on s.expense_id = e.id
  where e.deleted_at is null and s.user_id <> e.payer_user_id and s.share_minor > 0
    and (p_group is null or e.group_id = p_group)
    and (p_user is null or p_user in (s.user_id, e.payer_user_id))
  union all
  select p.to_user_id, p.from_user_id, p.currency::text, p.amount_minor, p.group_id
  from public.payments p
  where p.deleted_at is null
    and (p_group is null or p.group_id = p_group)
    and (p_user is null or p_user in (p.from_user_id, p.to_user_id))
$$;

-- Keep everyone's ledger in step with a shared expense. Runs with a flag that
-- lets it change share transactions (users can't change amount/date directly).
create or replace function private.sync_expense_ledgers(p_expense uuid, p_actor uuid, p_actor_category uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  e public.shared_expenses;
  r record;
  v_txn public.transactions;
  v_found boolean;
  v_need boolean;
begin
  perform set_config('ft.shared_sync', 'on', true);
  select * into e from public.shared_expenses where id = p_expense;
  for r in
    select u.user_id, coalesce(sh.share_minor, 0) as share
    from (select user_id from public.shared_expense_shares where expense_id = p_expense
          union select user_id from public.transactions where shared_expense_id = p_expense) u
    left join public.shared_expense_shares sh on sh.expense_id = p_expense and sh.user_id = u.user_id
  loop
    v_need := e.deleted_at is null and r.share > 0
              and not (r.user_id = e.payer_user_id and e.payer_transaction_id is not null);
    select * into v_txn from public.transactions where shared_expense_id = p_expense and user_id = r.user_id for update;
    v_found := found;
    if v_need and v_found then
      update public.transactions set amount_minor = r.share, currency = e.currency, occurred_at = e.occurred_at,
        merchant_label = e.description, kind = 'expense', deleted_at = null, revision = revision + 1
      where id = v_txn.id
        and (amount_minor, currency, occurred_at, coalesce(merchant_label, ''), kind, deleted_at is null)
            is distinct from (r.share, e.currency, e.occurred_at, e.description, 'expense'::public.txn_kind, true);
      if found then
        perform private.audit(r.user_id, v_txn.id, 'system', 'shared_expense_updated',
          jsonb_build_object('expense_id', p_expense, 'by', private.person_name(p_actor), 'share', r.share::text));
      end if;
    elsif v_need then
      insert into public.transactions (user_id, kind, amount_minor, currency, occurred_at, date_precision, date_source,
        merchant_label, category_id, status, source, shared_expense_id)
      values (r.user_id, 'expense', r.share, e.currency, e.occurred_at, 'exact', 'user', e.description,
        coalesce(case when r.user_id = p_actor then p_actor_category end, private.uncategorized_id(r.user_id)),
        'confirmed', 'shared', p_expense)
      returning * into v_txn;
      perform private.audit(r.user_id, v_txn.id, 'system', 'created',
        jsonb_build_object('source', 'shared_expense', 'expense_id', p_expense, 'by', private.person_name(p_actor)));
    elsif v_found and v_txn.deleted_at is null then
      update public.transactions set deleted_at = now(), revision = revision + 1 where id = v_txn.id;
      perform private.audit(r.user_id, v_txn.id, 'system', 'deleted',
        jsonb_build_object('reason', case when e.deleted_at is not null then 'shared_expense_deleted' else 'no_longer_your_share' end,
                           'expense_id', p_expense, 'by', private.person_name(p_actor)));
    end if;
  end loop;
  perform set_config('ft.shared_sync', 'off', true);
end $$;

-- Share transactions follow their expense; a payer's linked transaction keeps
-- the amount the expense was split on.
create or replace function private.guard_shared_transaction() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('ft.shared_sync', true), '') = 'on' then return new; end if;
  if old.shared_expense_id is not null then
    if new.amount_minor is distinct from old.amount_minor or new.kind is distinct from old.kind
       or new.currency is distinct from old.currency or new.occurred_at is distinct from old.occurred_at
       or new.deleted_at is distinct from old.deleted_at or new.shared_expense_id is distinct from old.shared_expense_id then
      raise exception 'This is your share of a shared expense. Edit or delete the shared expense instead.' using errcode = '23514';
    end if;
  elsif (new.amount_minor is distinct from old.amount_minor or new.kind is distinct from old.kind
         or new.currency is distinct from old.currency or (new.deleted_at is not null and old.deleted_at is null))
        and exists (select 1 from public.shared_expenses se where se.payer_transaction_id = old.id and se.deleted_at is null) then
    raise exception 'This transaction is linked to a shared expense you paid. Edit the shared expense or unlink it first.' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger transactions_shared_guard before update on public.transactions
  for each row execute function private.guard_shared_transaction();

-- ---- Friends -------------------------------------------------------------------
-- Add a friend by the email of their account. Both of you see each other.
create or replace function public.add_friend(p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_target uuid;
begin
  select id into v_target from auth.users where lower(email) = lower(trim(p_email)) and deleted_at is null;
  if v_target is null then
    raise exception 'No account uses that email. Friends need an account on this app first — ask the admin to create one.' using errcode = 'P0002';
  end if;
  if v_target = v_user then raise exception 'That''s your own email.' using errcode = '22023'; end if;
  insert into public.friendships (user_id, friend_user_id) values (v_user, v_target), (v_target, v_user)
  on conflict do nothing;
  return jsonb_build_object('user_id', v_target, 'name', private.person_name(v_target),
    'email', (select email from auth.users where id = v_target));
end $$;

create or replace function public.remove_friend(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user();
begin
  if exists (
    select 1 from (
      select currency, sum(case when creditor = v_user then amount else -amount end) as net
      from private.debts(null, v_user) where p_user in (debtor, creditor) group by currency) x
    where x.net <> 0) then
    raise exception 'Settle up first: you still have a balance with this friend.' using errcode = '23503';
  end if;
  delete from public.friendships where (user_id = v_user and friend_user_id = p_user) or (user_id = p_user and friend_user_id = v_user);
end $$;

-- Friends plus anyone you still have a balance with. net > 0: they owe you.
create or replace function public.friend_balances()
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid),
  per as (
    select case when d.creditor = (select uid from me) then d.debtor else d.creditor end as other, d.currency,
      sum(case when d.creditor = (select uid from me) then d.amount else -d.amount end) as net
    from private.debts(null, (select uid from me)) d group by 1, 2
  ),
  people as (
    select friend_user_id as uid, true as is_friend from public.friendships where user_id = (select uid from me)
    union
    select other, false from per where net <> 0
      and not exists (select 1 from public.friendships f where f.user_id = (select uid from me) and f.friend_user_id = per.other)
  ),
  tot as (
    select currency,
      coalesce(sum(net) filter (where net > 0), 0) as owed_to_you,
      coalesce(-sum(net) filter (where net < 0), 0) as you_owe,
      sum(net) as net
    from per group by currency
  )
  select jsonb_build_object(
    'me', (select uid from me),
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
        'friend_id', pe.uid, 'name', private.person_name(pe.uid),
        'email', case when pe.is_friend then (select email from auth.users where id = pe.uid) end,
        'is_friend', pe.is_friend,
        'balances', coalesce((select jsonb_agg(jsonb_build_object('currency', p.currency, 'net', p.net::text) order by p.currency)
                              from per p where p.other = pe.uid and p.net <> 0), '[]'::jsonb))
        order by not pe.is_friend, lower(private.person_name(pe.uid)))
      from people pe), '[]'::jsonb),
    'totals', coalesce((
      select jsonb_agg(jsonb_build_object('currency', currency, 'owed_to_you', owed_to_you::text, 'you_owe', you_owe::text, 'net', net::text)
        order by currency) from tot where owed_to_you <> 0 or you_owe <> 0), '[]'::jsonb)
  )
$$;

-- ---- Groups ----------------------------------------------------------------------
/* p: { id?, name, kind, simplify_debts, member_ids: [user uuid] (everyone except you), archived? } */
create or replace function public.save_group(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_members uuid[] := coalesce((select array_agg(distinct x::uuid) from jsonb_array_elements_text(coalesce(p -> 'member_ids', '[]'::jsonb)) x), '{}');
  v_blocked text;
begin
  v_members := array_remove(v_members, v_user);
  if v_id is not null and not exists (select 1 from public.group_members where group_id = v_id and user_id = v_user) then
    raise exception 'group not found' using errcode = 'P0002';
  end if;
  -- New members must be your friends (existing members can stay).
  if exists (select 1 from unnest(v_members) m
             where not private.are_friends(v_user, m)
               and (v_id is null or not exists (select 1 from public.group_members gm where gm.group_id = v_id and gm.user_id = m)))
  then
    raise exception 'You can only add your friends to a group.' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.groups (created_by, name, kind, simplify_debts)
    values (v_user, trim(p ->> 'name'), coalesce(nullif(p ->> 'kind', ''), 'other')::public.group_kind, coalesce((p ->> 'simplify_debts')::boolean, true))
    returning id into v_id;
    insert into public.group_members (group_id, user_id, added_by) values (v_id, v_user, v_user);
  else
    update public.groups set
      name = coalesce(nullif(trim(p ->> 'name'), ''), name),
      kind = coalesce(nullif(p ->> 'kind', ''), kind::text)::public.group_kind,
      simplify_debts = coalesce((p ->> 'simplify_debts')::boolean, simplify_debts),
      archived_at = case when p ? 'archived' then (case when (p ->> 'archived')::boolean then coalesce(archived_at, now()) else null end) else archived_at end
    where id = v_id;
    -- People who appear in this group's expenses or payments can't be removed.
    select string_agg(private.person_name(gm.user_id), ', ') into v_blocked
    from public.group_members gm
    where gm.group_id = v_id and gm.user_id <> v_user and not gm.user_id = any (v_members) and (
      exists (select 1 from public.shared_expenses e where e.group_id = v_id and e.deleted_at is null
              and (e.payer_user_id = gm.user_id or exists (select 1 from public.shared_expense_shares s where s.expense_id = e.id and s.user_id = gm.user_id)))
      or exists (select 1 from public.payments pm where pm.group_id = v_id and pm.deleted_at is null and gm.user_id in (pm.from_user_id, pm.to_user_id)));
    if v_blocked is not null then
      raise exception '% can''t be removed: they''re part of expenses or payments in this group', v_blocked using errcode = '23503';
    end if;
    delete from public.group_members where group_id = v_id and user_id <> v_user and not user_id = any (v_members);
  end if;
  insert into public.group_members (group_id, user_id, added_by)
  select v_id, m, v_user from unnest(v_members) m on conflict do nothing;
  return v_id;
end $$;

create or replace function public.group_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid)
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id, 'name', g.name, 'kind', g.kind, 'archived', g.archived_at is not null,
    'member_count', (select count(*) from public.group_members gm where gm.group_id = g.id),
    'member_names', (select coalesce(jsonb_agg(private.person_name(gm.user_id) order by lower(private.person_name(gm.user_id))), '[]'::jsonb)
                     from public.group_members gm where gm.group_id = g.id and gm.user_id <> (select uid from me)),
    'my_balances', (select coalesce(jsonb_agg(jsonb_build_object('currency', x.currency, 'net', x.net::text)), '[]'::jsonb)
                    from (select d.currency, sum(case when d.creditor = (select uid from me) then d.amount else -d.amount end) as net
                          from private.debts(g.id, (select uid from me)) d group by 1) x where x.net <> 0)
  ) order by g.archived_at nulls first, g.updated_at desc), '[]'::jsonb)
  from public.groups g
  where exists (select 1 from public.group_members gm where gm.group_id = g.id and gm.user_id = (select uid from me))
$$;

/* Nets: > 0 that member gets money back. Pairwise: who owes whom (unsimplified). */
create or replace function public.group_summary(p_group_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid),
  g as (select * from public.groups where id = p_group_id
        and exists (select 1 from public.group_members gm where gm.group_id = p_group_id and gm.user_id = (select uid from me))),
  d as (select * from private.debts(p_group_id, null) where exists (select 1 from g)),
  nets as (
    select member, currency, sum(amount) as net from (
      select creditor as member, currency, amount from d
      union all select debtor, currency, -amount from d) x
    group by 1, 2
  ),
  pairs as (
    -- Normalise each pair so a < b; amt > 0 means a owes b.
    select least(debtor::text, creditor::text)::uuid as a, greatest(debtor::text, creditor::text)::uuid as b, currency,
      sum(case when debtor::text < creditor::text then amount else -amount end) as amt
    from d group by 1, 2, 3
  ),
  spend as (
    select e.currency, sum(e.total_minor) as total, count(*) as n from public.shared_expenses e
    where e.group_id = p_group_id and e.deleted_at is null and exists (select 1 from g) group by 1
  )
  select case when not exists (select 1 from g) then null else jsonb_build_object(
    'me', (select uid from me),
    'group', (select jsonb_build_object('id', id, 'name', name, 'kind', kind, 'simplify_debts', simplify_debts,
               'archived', archived_at is not null, 'created_by', private.person(created_by)) from g),
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', gm.user_id, 'name', private.person_name(gm.user_id),
                           'is_friend', private.are_friends((select uid from me), gm.user_id))
                         order by gm.user_id <> (select uid from me), lower(private.person_name(gm.user_id)))
                         from public.group_members gm where gm.group_id = p_group_id), '[]'::jsonb),
    'nets', coalesce((select jsonb_agg(jsonb_build_object('member', member, 'currency', currency, 'net', net::text)) from nets where net <> 0), '[]'::jsonb),
    'pairwise', coalesce((select jsonb_agg(jsonb_build_object(
        'from', case when amt > 0 then a else b end, 'to', case when amt > 0 then b else a end,
        'currency', currency, 'amount', abs(amt)::text)) from pairs where amt <> 0), '[]'::jsonb),
    'spend', coalesce((select jsonb_agg(jsonb_build_object('currency', currency, 'total', total::text, 'count', n)) from spend), '[]'::jsonb)
  ) end
$$;

-- ---- Shared expenses ---------------------------------------------------------------
/*
 p: { id?, expected_revision?, group_id?, payer_user_id?, total_minor, currency?, method, description,
      occurred_at?, shares: [{ user_id, share_minor, input? }],
      payer_transaction_id? (only the payer, only their own transaction; null unlinks),
      category_id? (the caller's category for their own share) }
 Returns { expense_id, transaction_id (the caller's own transaction for it, if any), revision }.
*/
create or replace function public.save_shared_expense(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_old public.shared_expenses;
  v_has_old boolean := false;
  v_payer uuid := nullif(p ->> 'payer_user_id', '')::uuid; -- default: unchanged when editing, else you
  v_group uuid;
  v_total bigint := (p ->> 'total_minor')::bigint;
  v_currency text := coalesce(nullif(p ->> 'currency', ''), 'INR');
  v_when timestamptz := nullif(p ->> 'occurred_at', '')::timestamptz;
  v_desc text := left(nullif(trim(p ->> 'description'), ''), 120);
  v_link uuid;
  v_txn public.transactions;
  v_sum bigint;
  v_people uuid[];
  v_old_people uuid[] := '{}';
  v_id uuid;
  v_rev int;
  v_share jsonb;
  v_mine uuid;
begin
  if v_total is null or v_total <= 0 then raise exception 'total must be greater than zero' using errcode = '22023'; end if;
  if jsonb_typeof(p -> 'shares') <> 'array' or jsonb_array_length(p -> 'shares') = 0 then
    raise exception 'at least one share is required' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p -> 'shares') s where nullif(s ->> 'user_id', '') is null or (s ->> 'share_minor')::bigint < 0) then
    raise exception 'each share needs a person and a non-negative amount' using errcode = '22023';
  end if;
  select coalesce(sum((s ->> 'share_minor')::bigint), 0) into v_sum from jsonb_array_elements(p -> 'shares') s;
  if v_sum <> v_total then raise exception 'shares add up to %, but the total is %', v_sum, v_total using errcode = '22023'; end if;
  if (select count(*) from jsonb_array_elements(p -> 'shares')) <> (select count(distinct s ->> 'user_id') from jsonb_array_elements(p -> 'shares') s) then
    raise exception 'each person can appear only once' using errcode = '22023';
  end if;

  if nullif(p ->> 'id', '') is not null then
    select * into v_old from public.shared_expenses where id = (p ->> 'id')::uuid for update;
    if not found or not public.ft_can_see_expense(v_old.id) or v_old.deleted_at is not null then
      raise exception 'shared expense not found' using errcode = 'P0002';
    end if;
    if nullif(p ->> 'expected_revision', '') is not null and (p ->> 'expected_revision')::int <> v_old.revision then
      raise exception 'Someone else changed this expense. Reload to see their changes.' using errcode = '40001';
    end if;
    v_has_old := true;
    select array_agg(user_id) || v_old.payer_user_id into v_old_people from public.shared_expense_shares where expense_id = v_old.id;
  end if;
  v_payer := coalesce(v_payer, case when v_has_old then v_old.payer_user_id end, v_user);
  if not exists (select 1 from jsonb_array_elements(p -> 'shares') s
                 where (s ->> 'user_id')::uuid <> v_payer and (s ->> 'share_minor')::bigint > 0) then
    raise exception 'split with at least one other person' using errcode = '22023';
  end if;

  v_group := case when p ? 'group_id' then nullif(p ->> 'group_id', '')::uuid when v_has_old then v_old.group_id end;
  select array_agg(distinct x) into v_people from (
    select (s ->> 'user_id')::uuid as x from jsonb_array_elements(p -> 'shares') s union select v_payer) y;

  if v_group is not null then
    if not exists (select 1 from public.group_members where group_id = v_group and user_id = v_user) then
      raise exception 'group not found' using errcode = 'P0002';
    end if;
    if exists (select 1 from unnest(v_people) x where not exists (select 1 from public.group_members gm where gm.group_id = v_group and gm.user_id = x)) then
      raise exception 'everyone in the expense must be a member of the group' using errcode = '22023';
    end if;
  else
    if not v_user = any (v_people) then
      raise exception 'an expense that doesn''t involve you can only be added inside a group' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(v_people) x where x <> v_user and not private.are_friends(v_user, x) and not x = any (v_old_people)) then
      raise exception 'You can only split with your friends.' using errcode = '22023';
    end if;
  end if;

  -- The payer's own transaction (private to the payer).
  v_link := case when v_has_old and v_old.payer_user_id = v_payer then v_old.payer_transaction_id end;
  if p ? 'payer_transaction_id' then
    if v_user = v_payer then
      v_link := nullif(p ->> 'payer_transaction_id', '')::uuid;
    elsif nullif(p ->> 'payer_transaction_id', '') is not null then
      raise exception 'only the person who paid can link their own transaction' using errcode = '42501';
    end if;
  end if;
  if v_link is not null then
    select * into v_txn from public.transactions where id = v_link and user_id = v_payer for update;
    if not found then raise exception 'transaction not found' using errcode = 'P0002'; end if;
    if v_txn.kind <> 'expense' or v_txn.deleted_at is not null or v_txn.shared_expense_id is not null then
      raise exception 'only your own active expenses can be split' using errcode = '22023';
    end if;
    if exists (select 1 from public.shared_expenses where payer_transaction_id = v_link and deleted_at is null
               and id is distinct from v_old.id) then
      raise exception 'this transaction is already split' using errcode = '23505';
    end if;
    if exists (select 1 from public.payment_links where transaction_id = v_link) then
      raise exception 'a repayment can''t also be a shared expense' using errcode = '22023';
    end if;
    if v_txn.amount_minor <> v_total then
      if v_user = v_payer then
        raise exception 'split total must equal the transaction amount' using errcode = '22023';
      end if;
      raise exception '% linked this expense to their own payment, so only they can change the total.', private.person_name(v_payer) using errcode = '42501';
    end if;
    v_currency := v_txn.currency;
    v_when := coalesce(v_when, case when v_has_old then v_old.occurred_at end, v_txn.occurred_at);
    v_desc := coalesce(v_desc, case when v_has_old then v_old.description end, left(v_txn.merchant_label, 120));
  end if;
  if v_has_old then
    v_when := coalesce(v_when, v_old.occurred_at);
    v_desc := coalesce(v_desc, v_old.description);
    if nullif(p ->> 'currency', '') is null and v_link is null then v_currency := v_old.currency; end if;
  end if;
  if v_when is null then raise exception 'date is required' using errcode = '22023'; end if;
  if v_desc is null then raise exception 'add a description' using errcode = '22023'; end if;

  if v_has_old then
    update public.shared_expenses set group_id = v_group, updated_by = v_user, payer_user_id = v_payer,
      payer_transaction_id = v_link, total_minor = v_total, currency = v_currency,
      method = coalesce(nullif(p ->> 'method', ''), 'equal')::public.split_method,
      description = v_desc, occurred_at = v_when, revision = revision + 1
    where id = v_old.id returning id, revision into v_id, v_rev;
    delete from public.shared_expense_shares where expense_id = v_id;
  else
    insert into public.shared_expenses (group_id, created_by, updated_by, payer_user_id, payer_transaction_id,
      total_minor, currency, method, description, occurred_at)
    values (v_group, v_user, v_user, v_payer, v_link, v_total, v_currency,
      coalesce(nullif(p ->> 'method', ''), 'equal')::public.split_method, v_desc, v_when)
    returning id, revision into v_id, v_rev;
  end if;
  for v_share in select * from jsonb_array_elements(p -> 'shares') loop
    insert into public.shared_expense_shares (expense_id, user_id, share_minor, input)
    values (v_id, (v_share ->> 'user_id')::uuid, (v_share ->> 'share_minor')::bigint, left(nullif(v_share ->> 'input', ''), 20));
  end loop;

  perform private.sync_expense_ledgers(v_id, v_user, nullif(p ->> 'category_id', '')::uuid);
  if v_has_old and v_old.payer_transaction_id is not null and v_old.payer_transaction_id is distinct from v_link then
    perform private.audit(v_old.payer_user_id, v_old.payer_transaction_id, 'system', 'split_removed', jsonb_build_object('expense_id', v_id));
  end if;
  if v_link is not null then
    perform private.audit(v_payer, v_link, 'user', 'split_saved',
      jsonb_build_object('expense_id', v_id, 'total_minor', v_total::text, 'by', private.person_name(v_user)));
  end if;

  v_mine := case when v_user = v_payer and v_link is not null then v_link
                 else (select id from public.transactions where shared_expense_id = v_id and user_id = v_user and deleted_at is null) end;
  return jsonb_build_object('expense_id', v_id, 'transaction_id', v_mine, 'revision', v_rev);
end $$;

create or replace function public.delete_shared_expense(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := private.require_user(); e public.shared_expenses;
begin
  select * into e from public.shared_expenses where id = p_id for update;
  if not found or e.deleted_at is not null or not public.ft_can_see_expense(p_id) then
    raise exception 'shared expense not found' using errcode = 'P0002';
  end if;
  update public.shared_expenses set deleted_at = now(), updated_by = v_user, revision = revision + 1 where id = p_id;
  perform private.sync_expense_ledgers(p_id, v_user);
  if e.payer_transaction_id is not null then
    perform private.audit(e.payer_user_id, e.payer_transaction_id, 'system', 'split_removed',
      jsonb_build_object('expense_id', p_id, 'by', private.person_name(v_user)));
  end if;
end $$;

-- Everything one participant may see about an expense (null if not visible).
create or replace function public.shared_expense(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid)
  select jsonb_build_object(
    'id', e.id, 'revision', e.revision, 'deleted', e.deleted_at is not null,
    'group', case when e.group_id is not null then (select jsonb_build_object('id', g.id, 'name', g.name) from public.groups g where g.id = e.group_id) end,
    'description', e.description, 'total_minor', e.total_minor::text, 'currency', e.currency, 'method', e.method,
    'occurred_at', e.occurred_at, 'payer', private.person(e.payer_user_id),
    'shares', coalesce((select jsonb_agg(jsonb_build_object('user_id', s.user_id, 'name', private.person_name(s.user_id),
                 'share_minor', s.share_minor::text, 'input', s.input) order by s.user_id <> (select uid from me), lower(private.person_name(s.user_id)))
               from public.shared_expense_shares s where s.expense_id = e.id), '[]'::jsonb),
    'created_by', private.person(e.created_by), 'updated_by', private.person(e.updated_by),
    'created_at', e.created_at, 'updated_at', e.updated_at,
    -- Whether the payer linked their own payment; which transaction is only shown to the payer.
    'payer_linked', e.payer_transaction_id is not null,
    'my_transaction_id', case when e.payer_user_id = (select uid from me) and e.payer_transaction_id is not null then e.payer_transaction_id
                              else (select t.id from public.transactions t where t.shared_expense_id = e.id and t.user_id = (select uid from me) and t.deleted_at is null) end
  )
  from public.shared_expenses e
  where e.id = p_id and public.ft_can_see_expense(e.id)
$$;

-- The shared expense behind one of YOUR transactions (your share, or one you paid).
create or replace function public.expense_for_transaction(p_txn uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.shared_expense(coalesce(t.shared_expense_id,
    (select se.id from public.shared_expenses se where se.payer_transaction_id = t.id and se.deleted_at is null)))
  from public.transactions t where t.id = p_txn and t.user_id = private.require_user()
$$;

-- ---- Payments ----------------------------------------------------------------------
create or replace function private.link_payment(p_payment uuid, p_user uuid, p_txn uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare pm public.payments; v_txn public.transactions;
begin
  select * into pm from public.payments where id = p_payment and deleted_at is null;
  if not found then raise exception 'payment not found' using errcode = 'P0002'; end if;
  if p_user not in (pm.from_user_id, pm.to_user_id) then
    raise exception 'only the two people in a payment can link their own transaction' using errcode = '42501';
  end if;
  delete from public.payment_links where payment_id = p_payment and user_id = p_user;
  if p_txn is null then return; end if;
  select * into v_txn from public.transactions where id = p_txn and user_id = p_user;
  if not found or v_txn.deleted_at is not null then raise exception 'transaction not found' using errcode = 'P0002'; end if;
  if p_user = pm.to_user_id and v_txn.kind not in ('income', 'refund', 'transfer') then
    raise exception 'link a money-in transaction for a repayment you received' using errcode = '22023';
  end if;
  if p_user = pm.from_user_id and v_txn.kind not in ('expense', 'transfer') then
    raise exception 'link a money-out transaction for a repayment you made' using errcode = '22023';
  end if;
  if v_txn.shared_expense_id is not null
     or exists (select 1 from public.shared_expenses where payer_transaction_id = p_txn and deleted_at is null) then
    raise exception 'a shared expense can''t also be a repayment' using errcode = '22023';
  end if;
  insert into public.payment_links (payment_id, user_id, transaction_id) values (p_payment, p_user, p_txn);
end $$;

/* p: { group_id?, from_user_id, to_user_id, amount_minor, currency?, occurred_at?, notes?, transaction_id? (yours) } */
create or replace function public.record_payment(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_group uuid := nullif(p ->> 'group_id', '')::uuid;
  v_from uuid := (p ->> 'from_user_id')::uuid;
  v_to uuid := (p ->> 'to_user_id')::uuid;
  v_currency text := coalesce(nullif(p ->> 'currency', ''), 'INR');
  v_id uuid;
begin
  if v_from is null or v_to is null or v_from = v_to then raise exception 'choose who paid whom' using errcode = '22023'; end if;
  if coalesce((p ->> 'amount_minor')::bigint, 0) <= 0 then raise exception 'amount must be greater than zero' using errcode = '22023'; end if;
  if v_group is not null then
    if not exists (select 1 from public.group_members where group_id = v_group and user_id = v_user) then
      raise exception 'group not found' using errcode = 'P0002';
    end if;
    if exists (select 1 from unnest(array[v_from, v_to]) x where not exists (select 1 from public.group_members gm where gm.group_id = v_group and gm.user_id = x)) then
      raise exception 'both people must be members of the group' using errcode = '22023';
    end if;
  else
    if v_user not in (v_from, v_to) then raise exception 'a payment outside a group must involve you' using errcode = '22023'; end if;
    if not private.are_friends(v_user, case when v_from = v_user then v_to else v_from end)
       and not exists (select 1 from private.debts(null, v_user) d where (case when v_from = v_user then v_to else v_from end) in (d.debtor, d.creditor)) then
      raise exception 'You can only record payments with your friends.' using errcode = '22023';
    end if;
  end if;
  if nullif(p ->> 'transaction_id', '') is not null then
    select currency into v_currency from public.transactions where id = (p ->> 'transaction_id')::uuid and user_id = v_user;
    v_currency := coalesce(v_currency, 'INR');
  end if;
  insert into public.payments (group_id, created_by, from_user_id, to_user_id, amount_minor, currency, occurred_at, notes)
  values (v_group, v_user, v_from, v_to, (p ->> 'amount_minor')::bigint, v_currency,
          coalesce(nullif(p ->> 'occurred_at', '')::timestamptz, now()), left(nullif(p ->> 'notes', ''), 500))
  returning id into v_id;
  if nullif(p ->> 'transaction_id', '') is not null then
    perform private.link_payment(v_id, v_user, (p ->> 'transaction_id')::uuid);
  end if;
  return v_id;
end $$;

create or replace function public.link_payment_transaction(p_payment uuid, p_txn uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.link_payment(p_payment, private.require_user(), p_txn);
end $$;

create or replace function public.delete_payment(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not public.ft_can_see_payment(p_id) then raise exception 'payment not found' using errcode = 'P0002'; end if;
  update public.payments set deleted_at = now() where id = p_id and deleted_at is null;
  if not found then raise exception 'payment not found' using errcode = 'P0002'; end if;
  -- Linked bank transactions count normally again.
  delete from public.payment_links where payment_id = p_id;
end $$;

-- The payment one of YOUR transactions is linked to.
create or replace function public.payment_for_transaction(p_txn uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', pm.id, 'from', private.person(pm.from_user_id), 'to', private.person(pm.to_user_id),
    'amount_minor', pm.amount_minor::text, 'currency', pm.currency, 'occurred_at', pm.occurred_at, 'notes', pm.notes,
    'group', case when pm.group_id is not null then (select jsonb_build_object('id', g.id, 'name', g.name) from public.groups g where g.id = pm.group_id) end)
  from public.payment_links pl join public.payments pm on pm.id = pl.payment_id and pm.deleted_at is null
  where pl.transaction_id = p_txn and pl.user_id = private.require_user()
$$;

-- ---- Activity --------------------------------------------------------------------------
-- Between you and one other person. effect > 0: they owe you more.
create or replace function public.friend_activity(p_friend_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid),
  items as (
    select 'expense' as type, e.occurred_at, e.id as expense_id, null::uuid as payment_id, e.description as title,
      e.total_minor as total, e.currency,
      case when e.payer_user_id = (select uid from me) then 'you' else 'friend' end as paid_by,
      case when e.payer_user_id = (select uid from me)
           then (select share_minor from public.shared_expense_shares where expense_id = e.id and user_id = p_friend_id)
           else -(select share_minor from public.shared_expense_shares where expense_id = e.id and user_id = (select uid from me)) end as effect,
      null::text as notes, g.name as group_name, null::uuid as my_link
    from public.shared_expenses e left join public.groups g on g.id = e.group_id
    where e.deleted_at is null and (
      (e.payer_user_id = (select uid from me) and exists (select 1 from public.shared_expense_shares s where s.expense_id = e.id and s.user_id = p_friend_id and s.share_minor > 0))
      or (e.payer_user_id = p_friend_id and exists (select 1 from public.shared_expense_shares s where s.expense_id = e.id and s.user_id = (select uid from me) and s.share_minor > 0)))
    union all
    select 'payment', pm.occurred_at, null, pm.id,
      case when pm.from_user_id = (select uid from me) then 'You paid' else 'Paid you' end,
      pm.amount_minor, pm.currency,
      case when pm.from_user_id = (select uid from me) then 'you' else 'friend' end,
      case when pm.from_user_id = (select uid from me) then pm.amount_minor else -pm.amount_minor end,
      pm.notes, g.name,
      (select pl.transaction_id from public.payment_links pl where pl.payment_id = pm.id and pl.user_id = (select uid from me))
    from public.payments pm left join public.groups g on g.id = pm.group_id
    where pm.deleted_at is null and (
      (pm.from_user_id = (select uid from me) and pm.to_user_id = p_friend_id)
      or (pm.from_user_id = p_friend_id and pm.to_user_id = (select uid from me)))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'type', type, 'occurred_at', occurred_at, 'expense_id', expense_id, 'payment_id', payment_id,
    'title', title, 'total', total::text, 'currency', currency, 'paid_by', paid_by,
    'effect', coalesce(effect, 0)::text, 'notes', notes, 'group_name', group_name, 'my_link', my_link)
    order by occurred_at desc), '[]'::jsonb)
  from items
$$;

-- Everything in a group. effect = your effect (> 0: others owe you more).
create or replace function public.group_activity(p_group_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select private.require_user() as uid),
  ok as (select 1 from public.group_members where group_id = p_group_id and user_id = (select uid from me)),
  items as (
    select 'expense' as type, e.occurred_at, e.id as expense_id, null::uuid as payment_id, e.description as title,
      e.total_minor as total, e.currency, e.payer_user_id as from_id, null::uuid as to_id,
      case when e.payer_user_id = (select uid from me)
           then e.total_minor - coalesce((select share_minor from public.shared_expense_shares where expense_id = e.id and user_id = (select uid from me)), 0)
           else -coalesce((select share_minor from public.shared_expense_shares where expense_id = e.id and user_id = (select uid from me)), 0) end as effect,
      e.payer_user_id = (select uid from me)
        or exists (select 1 from public.shared_expense_shares s where s.expense_id = e.id and s.user_id = (select uid from me) and s.share_minor > 0) as involves_you
    from public.shared_expenses e
    where e.group_id = p_group_id and e.deleted_at is null and exists (select 1 from ok)
    union all
    select 'payment', pm.occurred_at, null, pm.id, 'Payment', pm.amount_minor, pm.currency, pm.from_user_id, pm.to_user_id,
      case when pm.from_user_id = (select uid from me) then pm.amount_minor
           when pm.to_user_id = (select uid from me) then -pm.amount_minor else 0 end,
      (select uid from me) in (pm.from_user_id, pm.to_user_id)
    from public.payments pm
    where pm.group_id = p_group_id and pm.deleted_at is null and exists (select 1 from ok)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'type', type, 'occurred_at', occurred_at, 'expense_id', expense_id, 'payment_id', payment_id,
    'title', title, 'total', total::text, 'currency', currency, 'from_id', from_id, 'to_id', to_id,
    'effect', effect::text, 'involves_you', involves_you) order by occurred_at desc), '[]'::jsonb)
  from items
$$;

-- ---- Reports: your share only; payment-linked transactions excluded ----------------
-- Helpers for the security-invoker report functions (public: authenticated has no
-- access to the private schema). Both only answer for the caller's own rows.
create or replace function public.ft_lent_minor(p_txn uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select e.total_minor - coalesce((select s.share_minor from public.shared_expense_shares s where s.expense_id = e.id and s.user_id = e.payer_user_id), 0)
    from public.shared_expenses e
    where e.payer_transaction_id = p_txn and e.deleted_at is null and e.payer_user_id = auth.uid()), 0)
$$;

create or replace function public.ft_is_payment_linked(p_txn uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payment_links pl join public.payments pm on pm.id = pl.payment_id
                 where pl.transaction_id = p_txn and pl.user_id = auth.uid() and pm.deleted_at is null)
$$;

create or replace function public.report_month_summary(p_start timestamptz, p_end timestamptz)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select auth.uid() as uid),
  base as (
    select t.id, t.kind, t.currency, t.category_id, t.merchant_id, t.merchant_label, t.original_transaction_id,
      case when t.kind = 'expense' then t.amount_minor - public.ft_lent_minor(t.id) else t.amount_minor end as amount_minor,
      case when t.kind = 'expense' then public.ft_lent_minor(t.id) else 0 end as lent_minor,
      o.category_id as orig_category_id, o.merchant_id as orig_merchant_id, o.merchant_label as orig_merchant_label
    from public.transactions t
    left join public.transactions o on o.id = t.original_transaction_id
    where t.user_id = (select uid from me) and t.status = 'confirmed' and t.deleted_at is null
      and t.occurred_at >= p_start and t.occurred_at < p_end
      and not public.ft_is_payment_linked(t.id)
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
      case when t.kind = 'expense' then t.amount_minor - public.ft_lent_minor(t.id) else t.amount_minor end as amount_minor
    from public.transactions t
    where t.user_id = auth.uid() and t.status = 'confirmed' and t.deleted_at is null and t.currency = p_currency
      and t.occurred_at >= p_start and t.occurred_at < p_end
      and not public.ft_is_payment_linked(t.id)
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
      sum(case when t.kind = 'expense' then t.amount_minor - public.ft_lent_minor(t.id) else -t.amount_minor end) as spent
    from public.transactions t left join public.transactions o on o.id = t.original_transaction_id
    where t.user_id = (select user_id from me) and t.status = 'confirmed' and t.deleted_at is null
      and (t.kind = 'expense' or (t.kind = 'refund' and t.original_transaction_id is not null))
      and t.occurred_at >= (select s from range) and t.occurred_at < (select e from range)
      and not public.ft_is_payment_linked(t.id)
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

-- Export v4: shared data you can see (names only for other people).
create or replace function public.export_data()
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.require_user();
  select jsonb_build_object(
    'format', 'finance-tracker-export', 'version', 4, 'exported_at', now(),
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
    'friends', coalesce((select jsonb_agg(private.person(f.friend_user_id)) from public.friendships f where f.user_id = auth.uid()), '[]'),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind, 'archived_at', g.archived_at,
                          'members', (select jsonb_agg(private.person(gm.user_id)) from public.group_members gm where gm.group_id = g.id)))
                         from public.groups g where public.ft_is_group_member(g.id)), '[]'),
    'shared_expenses', coalesce((select jsonb_agg(public.shared_expense(e.id) order by e.occurred_at)
                         from public.shared_expenses e where public.ft_can_see_expense(e.id)), '[]'),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', pm.id, 'group_id', pm.group_id,
                          'from', private.person(pm.from_user_id), 'to', private.person(pm.to_user_id),
                          'amount_minor', pm.amount_minor::text, 'currency', pm.currency, 'occurred_at', pm.occurred_at,
                          'notes', pm.notes, 'deleted_at', pm.deleted_at,
                          'my_transaction_id', (select pl.transaction_id from public.payment_links pl where pl.payment_id = pm.id and pl.user_id = auth.uid())))
                         from public.payments pm where public.ft_can_see_payment(pm.id)), '[]')
  )
$$;

-- ---- Execute grants -----------------------------------------------------------------------
revoke execute on function public.add_friend(text), public.remove_friend(uuid), public.friend_balances(),
  public.save_group(jsonb), public.group_list(), public.group_summary(uuid), public.group_activity(uuid),
  public.save_shared_expense(jsonb), public.delete_shared_expense(uuid), public.shared_expense(uuid),
  public.expense_for_transaction(uuid), public.record_payment(jsonb), public.link_payment_transaction(uuid, uuid),
  public.delete_payment(uuid), public.payment_for_transaction(uuid), public.friend_activity(uuid) from public, anon;
grant execute on function public.add_friend(text), public.remove_friend(uuid), public.friend_balances(),
  public.save_group(jsonb), public.group_list(), public.group_summary(uuid), public.group_activity(uuid),
  public.save_shared_expense(jsonb), public.delete_shared_expense(uuid), public.shared_expense(uuid),
  public.expense_for_transaction(uuid), public.record_payment(jsonb), public.link_payment_transaction(uuid, uuid),
  public.delete_payment(uuid), public.payment_for_transaction(uuid), public.friend_activity(uuid) to authenticated;

-- Internal helpers: definer functions call them; clients can't.
revoke execute on function private.person_name(uuid), private.person(uuid), private.are_friends(uuid, uuid),
  private.debts(uuid, uuid), private.sync_expense_ledgers(uuid, uuid, uuid), private.link_payment(uuid, uuid, uuid)
  from public, anon, authenticated;
-- Used inside the security-invoker report functions, so authenticated needs them.
revoke execute on function public.ft_lent_minor(uuid), public.ft_is_payment_linked(uuid) from public, anon;
grant execute on function public.ft_lent_minor(uuid), public.ft_is_payment_linked(uuid) to authenticated;
