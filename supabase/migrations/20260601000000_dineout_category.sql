-- =============================================================================
-- New default category: Dineout (restaurants, cafés — eating out rather than delivery)
-- =============================================================================

-- New users get it with the other defaults.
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
      ('Dineout',       '#007c89', 'coffee'),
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

-- Existing users: add it unless they already have an active category with that name.
insert into public.categories (user_id, name, color, icon)
select u.id, 'Dineout', '#007c89', 'coffee'
from auth.users u
where not exists (
  select 1 from public.categories c
  where c.user_id = u.id and lower(c.name) = 'dineout' and c.archived_at is null)
on conflict do nothing;
