-- A transaction created for you by a shared expense (your share of something a
-- friend or group added). Kept in its own migration: Postgres cannot use a new
-- enum value inside the transaction that adds it.
alter type public.txn_source add value if not exists 'shared';
