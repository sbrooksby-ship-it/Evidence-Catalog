-- Marks claims a user just chose to follow so the pipeline can flag them until opened.
alter table public.claim_items add column if not exists tracked_unseen text[] not null default '{}';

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
  update public.claim_items set watcher_emails = array_append(watcher_emails, v_email),
    tracked_unseen = array_append(tracked_unseen, v_email)
  where id = any(p_ids) and not v_email = any(watcher_emails);
  select coalesce(array_agg(id), '{}') into v_ids from public.claim_items where id = any(p_ids);
  return v_ids;
end;
$$;

create or replace function public.clear_tracked_unseen(p_id uuid, p_email text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.claim_items set tracked_unseen = array_remove(tracked_unseen, lower(trim(p_email))) where id = p_id;
$$;

revoke all on function public.track_similar_claims(text, uuid[]), public.clear_tracked_unseen(uuid, text) from public, anon, authenticated;
grant execute on function public.track_similar_claims(text, uuid[]), public.clear_tracked_unseen(uuid, text) to service_role;
