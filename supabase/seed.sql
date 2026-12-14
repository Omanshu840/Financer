-- =============================================================================
-- LOCAL ONLY synthetic seed. Never copy production users or data here.
-- Test users (synthetic credentials, local stack only):
--   owner@example.test / local-dev-password
--   other@example.test / local-dev-password   (RLS isolation + shared expenses)
--   third@example.test / local-dev-password   (shared expenses / groups)
-- Signup is disabled; these stand in for accounts the admin creates.
-- =============================================================================
do $$
declare
  v_a uuid := '11111111-1111-4111-8111-111111111111';
  v_b uuid := '22222222-2222-4222-8222-222222222222';
  v_c uuid := '33333333-3333-4333-8333-333333333333';
  u record;
begin
  for u in select * from (values (v_a, 'owner@example.test', 'Owner'), (v_b, 'other@example.test', 'Other'), (v_c, 'third@example.test', 'Third')) as x(id, email, name) loop
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token,
      email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email,
      extensions.crypt('local-dev-password', extensions.gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}', jsonb_build_object('display_name', u.name), now(), now(), '', '', '', '')
    on conflict (id) do nothing;
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), u.id, u.id::text, jsonb_build_object('sub', u.id::text, 'email', u.email), 'email', now(), now(), now())
    on conflict do nothing;
  end loop;
end $$;

-- Synthetic history for the owner: ~6 months of plausible activity.
do $$
declare
  v_user uuid := '11111111-1111-4111-8111-111111111111';
  v_acct uuid;
  v_card uuid;
  v_cat jsonb;
  v_merch jsonb;
  m int; i int;
  v_month timestamptz;
  v_id uuid;
begin
  insert into public.accounts (user_id, name, account_type, institution, masked_identifier)
  values (v_user, 'Demo Bank ••1234', 'bank', 'DEMOBK', '1234') returning id into v_acct;
  insert into public.accounts (user_id, name, account_type, institution, masked_identifier)
  values (v_user, 'Demo Card ••9876', 'credit_card', 'DEMOCC', '9876') returning id into v_card;

  select jsonb_object_agg(name, id) into v_cat from public.categories where user_id = v_user;
  select jsonb_object_agg(canonical_name, id) into v_merch from public.merchants;

  for m in 0..5 loop
    v_month := date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata' - make_interval(months => m);
    insert into public.transactions (user_id, kind, amount_minor, occurred_at, date_precision, date_source, account_id, category_id, status, source, merchant_label)
    values (v_user, 'income', 8500000, v_month + interval '1 day 10 hours', 'exact', 'user', v_acct, null, 'confirmed', 'manual', 'Salary');
    for i in 1..(8 + m) loop
      insert into public.transactions (user_id, kind, amount_minor, occurred_at, date_precision, date_source, account_id, merchant_id, category_id, status, source)
      values (v_user, 'expense', (20000 + ((i * 7919 + m * 104729) % 90000))::bigint,
        least(now() - interval '1 hour', v_month + make_interval(days => (i * 3) % 27, hours => 9 + i % 12)),
        'exact', 'user',
        case when i % 2 = 0 then v_card else v_acct end,
        (v_merch ->> (array['Swiggy','Zomato','Amazon','Flipkart','Zepto'])[1 + i % 5])::uuid,
        (v_cat ->> (array['Food delivery','Food delivery','Shopping','Shopping','Groceries'])[1 + i % 5])::uuid,
        'confirmed', 'manual');
    end loop;
    insert into public.transactions (user_id, kind, amount_minor, occurred_at, date_precision, date_source, account_id, merchant_label, category_id, status, source)
    values (v_user, 'expense', 49900 + m * 1000, least(now() - interval '2 hours', v_month + interval '12 days'), 'date_only', 'user', v_acct, 'Metro Card', (v_cat ->> 'Transport')::uuid, 'confirmed', 'manual'),
           (v_user, 'expense', 149900, least(now() - interval '3 hours', v_month + interval '5 days'), 'date_only', 'user', v_card, 'Electricity', (v_cat ->> 'Bills')::uuid, 'confirmed', 'manual'),
           (v_user, 'expense', 64900, least(now() - interval '4 hours', v_month + interval '18 days'), 'exact', 'user', v_card, 'Cinema', (v_cat ->> 'Entertainment')::uuid, 'confirmed', 'manual');
    -- Credit card repayment (transfer; excluded from spending).
    insert into public.transactions (user_id, kind, amount_minor, occurred_at, date_precision, date_source, account_id, counterparty_account_id, merchant_id, status, source)
    values (v_user, 'transfer', 2500000, least(now() - interval '5 hours', v_month + interval '20 days'), 'date_only', 'user', v_acct, v_card, (v_merch ->> 'CRED')::uuid, 'confirmed', 'manual');
  end loop;

  -- A partial refund linked to the latest Amazon purchase.
  select id into v_id from public.transactions where user_id = v_user and merchant_id = (v_merch ->> 'Amazon')::uuid order by occurred_at desc limit 1;
  insert into public.transactions (user_id, kind, amount_minor, occurred_at, date_precision, date_source, account_id, merchant_id, status, source, original_transaction_id)
  values (v_user, 'refund', 12000, now() - interval '30 minutes', 'exact', 'user', v_card, (v_merch ->> 'Amazon')::uuid, 'confirmed', 'manual', v_id);

  -- Budgets for the current month.
  insert into public.budgets (user_id, category_id, month_start, amount_minor)
  select v_user, (v_cat ->> b.name)::uuid, date_trunc('month', now() at time zone 'Asia/Kolkata')::date, b.amt
  from (values ('Food delivery', 500000::bigint), ('Groceries', 300000), ('Shopping', 800000), ('Transport', 100000)) as b(name, amt);

  -- One record for the other user (must never be visible to the owner).
  insert into public.transactions (user_id, kind, amount_minor, occurred_at, date_precision, date_source, status, source, merchant_label, category_id)
  values ('22222222-2222-4222-8222-222222222222', 'expense', 99999, now() - interval '1 day', 'exact', 'user', 'confirmed', 'manual', 'Other user secret',
          private.uncategorized_id('22222222-2222-4222-8222-222222222222'));
end $$;
