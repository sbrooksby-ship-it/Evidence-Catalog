-- Lets a submitter follow an existing claim in their own pipeline without filing a new one.
create or replace function public.track_similar_claims(p_email text, p_ids uuid[])
returns uuid[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(p_email));
  v_ids uuid[];
begin
  if nullif(v_email, '') is null then raise exception 'Email is required'; end if;
  update public.claim_items set watcher_emails = array_append(watcher_emails, v_email)
  where id = any(p_ids) and not v_email = any(watcher_emails);
  select coalesce(array_agg(id), '{}') into v_ids from public.claim_items where id = any(p_ids);
  return v_ids;
end;
$$;

revoke all on function public.track_similar_claims(text, uuid[]) from public, anon, authenticated;
grant execute on function public.track_similar_claims(text, uuid[]) to service_role;
