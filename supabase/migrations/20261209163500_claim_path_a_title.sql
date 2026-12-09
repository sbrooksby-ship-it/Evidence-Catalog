create or replace function public.set_claim_path_a_title(
  p_claim_id uuid, p_path_a text, p_previous_title text, p_title text
)
returns boolean
language sql
set search_path = ''
as $$
  with updated as (
    update public.claim_submissions
    set topic_title = p_title,
        dual_track = jsonb_set(dual_track, '{path_a_title}', to_jsonb(p_title), true)
    where id = p_claim_id
      and status = 'completed'
      and dual_track -> 'path_a' ->> 'copy' = p_path_a
      and dual_track ->> 'path_a_title' is not distinct from p_previous_title
    returning 1
  )
  select exists (select 1 from updated);
$$;

revoke all on function public.set_claim_path_a_title(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.set_claim_path_a_title(uuid, text, text, text) to service_role;

notify pgrst, 'reload schema';
