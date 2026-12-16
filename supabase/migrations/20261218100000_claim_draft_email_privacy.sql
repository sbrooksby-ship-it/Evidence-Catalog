-- Use the verified account email as the draft owner; never trust a client-supplied email.
create function public.current_claim_email()
returns text language sql stable security definer set search_path = '' as $$
  select lower(trim(u.email))
  from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null
    and nullif(trim(u.email), '') is not null
$$;
revoke all on function public.current_claim_email() from public, anon;
grant execute on function public.current_claim_email() to authenticated;

update public.claim_submissions set created_by_email = lower(trim(created_by_email))
where created_by_email is not null;

create or replace function public.set_claim_created_by()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
    new.created_by_email := public.current_claim_email();
  end if;
  return new;
end $$;

drop policy claim_drafts_select on public.claim_submissions;
drop policy claim_drafts_insert on public.claim_submissions;
create policy claim_drafts_select on public.claim_submissions for select to authenticated
  using (created_by_email = public.current_claim_email() or public.is_claim_draft_admin());
create policy claim_drafts_insert on public.claim_submissions for insert to authenticated
  with check (created_by_email = public.current_claim_email());

notify pgrst, 'reload schema';
