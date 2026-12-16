-- Unmatched legacy drafts remain visible only to admins; never assign an uncertain owner.
alter table public.claim_submissions add column if not exists user_id uuid references auth.users(id);

with unique_verified_emails as (
  select lower(trim(email)) as email
  from auth.users
  where email_confirmed_at is not null and email is not null
  group by lower(trim(email))
  having count(*) = 1
)
update public.claim_submissions s
set user_id = u.id
from auth.users u
join unique_verified_emails e on e.email = lower(trim(u.email))
where s.user_id is null and lower(trim(s.created_by_email)) = e.email;

create index if not exists claim_submissions_user_created_idx on public.claim_submissions (user_id, created_at desc);

create or replace function public.set_claim_created_by()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
    new.created_by_email := lower(auth.jwt() ->> 'email');
  end if;
  return new;
end $$;

create or replace function public.is_claim_draft_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.users u
    join public.review_team_memberships m on m.email = lower(trim(u.email))
    where u.id = auth.uid() and u.email_confirmed_at is not null and m.team = 'Admin'
  );
$$;
revoke all on function public.is_claim_draft_admin() from public, anon;
grant execute on function public.is_claim_draft_admin() to authenticated;

alter table public.claim_submissions enable row level security;
alter table public.claim_chat_messages enable row level security;

-- Existing permissive policies would otherwise be ORed with the ownership checks.
do $$
declare p record;
begin
  for p in select tablename, policyname from pg_catalog.pg_policies
    where schemaname = 'public' and tablename in ('claim_submissions', 'claim_chat_messages')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

create policy claim_drafts_select on public.claim_submissions for select to authenticated
  using (user_id = auth.uid() or public.is_claim_draft_admin());
create policy claim_drafts_insert on public.claim_submissions for insert to authenticated
  with check (user_id = auth.uid());
create policy claim_chat_select on public.claim_chat_messages for select to authenticated
  using (exists (select 1 from public.claim_submissions s where s.id = submission_id));
create policy claim_chat_insert on public.claim_chat_messages for insert to authenticated
  with check (exists (select 1 from public.claim_submissions s where s.id = submission_id));

notify pgrst, 'reload schema';
