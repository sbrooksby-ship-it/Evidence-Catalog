\set ON_ERROR_STOP on

create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;
grant usage on schema auth to authenticated;

create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create table public.review_team_memberships (email text, team text);
create table public.claim_submissions (id uuid primary key, created_by_email text, created_at timestamptz default now());
create table public.claim_chat_messages (id uuid primary key, submission_id uuid references public.claim_submissions(id), content text);
create function public.set_claim_created_by() returns trigger language plpgsql as $$ begin return new; end $$;
create trigger claim_submissions_created_by before insert on public.claim_submissions
  for each row execute function public.set_claim_created_by();
grant select, insert, update, delete on public.claim_submissions, public.claim_chat_messages to authenticated;
alter table public.claim_submissions enable row level security;
alter table public.claim_chat_messages enable row level security;
create policy old_claim_access on public.claim_submissions for all to authenticated using (true) with check (true);
create policy old_chat_access on public.claim_chat_messages for all to authenticated using (true) with check (true);

insert into auth.users values
  ('11111111-1111-4111-8111-111111111111', 'one@example.test', now()),
  ('22222222-2222-4222-8222-222222222222', 'two@example.test', now()),
  ('33333333-3333-4333-8333-333333333333', 'admin@example.test', now());
insert into public.review_team_memberships values ('admin@example.test', 'Admin');
insert into public.claim_submissions (id, created_by_email) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'one@example.test'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'two@example.test'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', null);
insert into public.claim_chat_messages values
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'private');

\ir ../supabase/migrations/20261216190000_private_claim_drafts.sql
\ir ../supabase/migrations/20261218100000_claim_draft_email_privacy.sql

set role authenticated;
set request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
set request.jwt.claims = '{"email":"one@example.test"}';
do $$ begin
  if (select count(*) from public.claim_submissions) <> 1 then raise exception 'Owner cannot see exactly their own legacy draft'; end if;
  if (select count(*) from public.claim_chat_messages) <> 0 then raise exception 'Other user chat is visible'; end if;
  begin
    insert into public.claim_chat_messages values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'forged');
    raise exception 'Cross-user chat insert succeeded';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
update public.claim_submissions set user_id = '22222222-2222-4222-8222-222222222222'
where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
set role authenticated;
do $$ begin
  if (select count(*) from public.claim_submissions) <> 1 then raise exception 'Draft ownership must follow email, not user_id'; end if;
end $$;
set request.jwt.claims = '{"email":"admin@example.test"}';
do $$ begin
  if (select count(*) from public.claim_submissions) <> 1 then raise exception 'Forged admin email expanded access'; end if;
end $$;
set request.jwt.claims = '{"email":"one@example.test"}';
insert into public.claim_submissions (id, user_id, created_by_email)
  values ('ffffffff-ffff-4fff-8fff-ffffffffffff', '22222222-2222-4222-8222-222222222222', 'two@example.test');
do $$ begin
  if not exists (select 1 from public.claim_submissions where id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    and user_id = auth.uid() and created_by_email = 'one@example.test') then raise exception 'Creator was not set from the session'; end if;
end $$;

set request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
set request.jwt.claims = '{"email":"two@example.test"}';
do $$ begin
  if (select count(*) from public.claim_submissions) <> 1 then raise exception 'Second owner sees incorrect drafts'; end if;
  if (select count(*) from public.claim_chat_messages) <> 1 then raise exception 'Owner cannot see own chat'; end if;
end $$;

set request.jwt.claim.sub = '33333333-3333-4333-8333-333333333333';
set request.jwt.claims = '{"email":"admin@example.test"}';
do $$ begin
  if (select count(*) from public.claim_submissions) <> 4 then raise exception 'Admin cannot see all drafts including unassigned legacy drafts'; end if;
  if (select count(*) from public.claim_chat_messages) <> 1 then raise exception 'Admin cannot see draft chat'; end if;
end $$;
reset role;
