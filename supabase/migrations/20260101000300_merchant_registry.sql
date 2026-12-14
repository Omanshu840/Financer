-- Initial merchant registry (TRD §7.1). Global, read-only for users.
-- Aliases below are ONLY the canonical names (normalized exact). Real-world
-- descriptors must be added from sanitized examples — never from memory.
insert into public.merchants (canonical_name, platform_type, category_hint) values
  ('CRED',     'bill_payment',   null),
  ('Swiggy',   'food_delivery',  'Food delivery'),
  ('Zomato',   'food_delivery',  'Food delivery'),
  ('Amazon',   'commerce',       'Shopping'),
  ('Flipkart', 'commerce',       'Shopping'),
  ('Zepto',    'quick_commerce', 'Groceries')
on conflict (canonical_name) do nothing;

insert into public.merchant_aliases (merchant_id, user_id, match_type, pattern, priority)
select m.id, null, 'normalized_exact', m.canonical_name, 0 from public.merchants m
on conflict do nothing;
