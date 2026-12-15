-- Lets an Admin move a claim item to any board column, not only out of draft.
alter table public.claim_reviews drop constraint claim_reviews_decision_check;
alter table public.claim_reviews add constraint claim_reviews_decision_check
  check (decision in ('approved', 'revisions_requested', 'rejected', 'routed_to_rd', 'routed_to_compliance', 'routed_to_ia', 'admin_moved'));

create or replace function public.admin_move_claim_item(p_item_id uuid, p_request_id uuid, p_email text, p_target_status text, p_expected_stage timestamptz)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
  v_review uuid;
  v_now timestamptz := clock_timestamp();
  v_team text := case p_target_status when 'draft' then 'Submitter' when 'rd_review' then 'R&D' when 'compliance_review' then 'Compliance'
    when 'ia_review' then 'IA' when 'revisions_requested' then 'Submitter' when 'approved' then 'IA' else null end;
begin
  select id into v_review from public.claim_reviews where request_id = p_request_id and claim_item_id = p_item_id
    and reviewer_email = lower(p_email) and decision = 'admin_moved';
  if found then return v_review; end if;
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  if v_team is null
    or not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team = 'Admin')
    or v_item.status = 'rejected' or v_item.status = p_target_status or v_item.stage_entered_at <> p_expected_stage
    or (p_target_status = 'rd_review' and v_item.path_type <> 'Path A') then
    raise exception 'Not authorized, wrong team for this path, or the item has changed';
  end if;
  insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, feedback_notes, source, created_at)
    values (p_request_id, p_item_id, 'Admin', lower(p_email), 'admin_moved', v_item.proposed_copy,
      'Moved from ' || v_item.status || ' to ' || p_target_status || ' by an Admin.', 'portal', v_now)
    returning id into v_review;
  update public.claim_items set status = p_target_status, assigned_team = v_team, stage_entered_at = v_now where id = p_item_id;
  delete from public.claim_review_drafts where claim_item_id = p_item_id;
  insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds, changed_at)
    values (p_item_id, v_item.status, p_target_status, greatest(0, extract(epoch from v_now - v_item.stage_entered_at)), v_now);
  insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id, claim_review_id)
    values ('item_sheet', 'item:move:' || v_review, v_item.package_id, p_item_id, v_review);
  return v_review;
end;
$$;
revoke all on function public.admin_move_claim_item(uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.admin_move_claim_item(uuid, uuid, text, text, timestamptz) to service_role;
