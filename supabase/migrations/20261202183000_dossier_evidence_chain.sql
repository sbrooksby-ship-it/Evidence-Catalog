alter table public.prototype_claim_graphs
  add column study_sources jsonb;

create or replace function public.prototype_review_graph_item(
  p_run_id uuid, p_target_type text, p_target_id uuid, p_decision text, p_reviewer_email text
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_decision not in ('approved', 'rejected') or p_reviewer_email is null or length(trim(p_reviewer_email)) = 0 then
    raise exception 'Invalid review decision or reviewer';
  end if;
  if p_target_type <> 'edge' then
    raise exception 'Only study substantiation links can be reviewed';
  end if;
  update public.prototype_graph_edges set review_status = p_decision
    where run_id = p_run_id and id = p_target_id
      and relation_type in ('MEASURED_OUTCOME', 'TESTED_INGREDIENT');
  if not found then
    raise exception 'Study substantiation link not found';
  end if;
  insert into public.prototype_review_log (run_id, target_type, target_id, decision, reviewer_email)
    values (p_run_id, p_target_type, p_target_id, p_decision, p_reviewer_email);
end;
$$;

notify pgrst, 'reload schema';
