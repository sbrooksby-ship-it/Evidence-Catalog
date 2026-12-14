-- Third review team (IA), sequential stage gates (R&D -> Compliance -> IA), R&D substantiation uploads, submitter revision routing.
alter table public.review_team_memberships drop constraint review_team_memberships_team_check;
alter table public.review_team_memberships add constraint review_team_memberships_team_check
  check (team in ('Marketing', 'R&D', 'Compliance', 'IA', 'Admin'));

do $$
declare c record;
begin
  for c in select conname from pg_constraint
    where conrelid = 'public.claim_items'::regclass and contype = 'c'
      and (pg_get_constraintdef(oid) ilike '%assigned_team%' or pg_get_constraintdef(oid) ilike '%status%') loop
    execute format('alter table public.claim_items drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.claim_items add constraint claim_items_assigned_team_check
  check (assigned_team in ('Admin', 'R&D', 'Compliance', 'IA', 'Submitter'));
alter table public.claim_items add constraint claim_items_status_check
  check (status in ('draft', 'rd_review', 'compliance_review', 'ia_review', 'revisions_requested', 'approved', 'rejected'));
alter table public.claim_items add constraint claim_items_rd_review_path_check
  check (status <> 'rd_review' or path_type = 'Path A');
alter table public.claim_items add column substantiation_attachments jsonb not null default '[]'::jsonb
  check (jsonb_typeof(substantiation_attachments) = 'array');

alter table public.claim_reviews drop constraint claim_reviews_decision_check;
alter table public.claim_reviews add constraint claim_reviews_decision_check
  check (decision in ('approved', 'revisions_requested', 'rejected', 'routed_to_rd', 'routed_to_compliance', 'routed_to_ia'));
alter table public.claim_reviews drop constraint claim_reviews_reviewer_role_check;
alter table public.claim_reviews add constraint claim_reviews_reviewer_role_check check (reviewer_role in ('R&D', 'Compliance', 'IA', 'Admin'));

insert into storage.buckets (id, name, public, file_size_limit)
  values ('claim-substantiation', 'claim-substantiation', false, 10485760)
  on conflict (id) do nothing;

create or replace function public.record_claim_review(p_item_id uuid, p_request_id uuid, p_role text, p_email text,
  p_decision text, p_revised_copy text, p_notes text, p_source text, p_expected_stage timestamptz)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
  v_review uuid;
  v_now timestamptz := clock_timestamp();
  v_stage_role text;
  v_next text;
  v_next_team text;
begin
  select id into v_review from public.claim_reviews where request_id = p_request_id
    and claim_item_id = p_item_id and reviewer_email = lower(p_email) and reviewer_role = p_role
    and decision = p_decision and revised_copy is not distinct from nullif(trim(p_revised_copy), '')
    and feedback_notes = coalesce(trim(p_notes), '') and source = p_source;
  if found then return v_review; end if;
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  select id into v_review from public.claim_reviews where request_id = p_request_id
    and claim_item_id = p_item_id and reviewer_email = lower(p_email) and reviewer_role = p_role
    and decision = p_decision and revised_copy is not distinct from nullif(trim(p_revised_copy), '')
    and feedback_notes = coalesce(trim(p_notes), '') and source = p_source;
  if found then return v_review; end if;
  v_stage_role := case v_item.status when 'rd_review' then 'R&D' when 'compliance_review' then 'Compliance' when 'ia_review' then 'IA' else null end;
  if v_stage_role is null or v_stage_role <> p_role or v_item.assigned_team <> p_role
    or not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team in (p_role, 'Admin'))
    or v_item.stage_entered_at <> p_expected_stage
    or p_decision not in ('approved', 'revisions_requested', 'rejected') then
    raise exception 'Not authorized or item is no longer in this review stage';
  end if;
  if coalesce(length(p_revised_copy), 0) > 500 or coalesce(length(p_notes), 0) > 5000 then
    raise exception 'Review text is too long';
  end if;
  if p_decision = 'approved' and v_item.status = 'rd_review'
    and jsonb_array_length(v_item.substantiation_attachments) = 0 and length(trim(coalesce(p_notes, ''))) = 0 then
    raise exception 'R&D approval requires substantiation files, links or notes';
  end if;
  if p_decision = 'approved' then
    v_next := case v_item.status when 'rd_review' then 'compliance_review' when 'compliance_review' then 'ia_review' else 'approved' end;
    v_next_team := case v_item.status when 'rd_review' then 'Compliance' else 'IA' end;
  else
    v_next := p_decision; v_next_team := 'Submitter';
  end if;
  insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy,
    revised_copy, feedback_notes, source, created_at)
  values (p_request_id, p_item_id, p_role, lower(p_email), p_decision, v_item.proposed_copy,
    nullif(trim(p_revised_copy), ''), coalesce(trim(p_notes), ''), p_source, v_now)
  returning id into v_review;
  update public.claim_items set status = v_next, assigned_team = v_next_team, stage_entered_at = v_now where id = p_item_id;
  delete from public.claim_review_drafts where claim_item_id = p_item_id;
  insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds, changed_at)
    values (p_item_id, v_item.status, v_next, greatest(0, extract(epoch from v_now - v_item.stage_entered_at)), v_now);
  insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id, claim_review_id)
    values ('item_sheet', 'item:review:' || v_review, v_item.package_id, p_item_id, v_review);
  if p_decision = 'revisions_requested' or v_next = 'approved' then
    insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id, claim_review_id)
      values ('decision_rag', 'rag:' || v_review, v_item.package_id, p_item_id, v_review);
  end if;
  return v_review;
end;
$$;

create or replace function public.save_claim_review_draft(p_item_id uuid, p_role text, p_email text,
  p_revised_copy text, p_notes text, p_expected_stage timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
begin
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  if not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team in (p_role, 'Admin'))
    or v_item.assigned_team <> p_role
    or v_item.status <> (case p_role when 'R&D' then 'rd_review' when 'Compliance' then 'compliance_review' when 'IA' then 'ia_review' else '' end)
    or v_item.stage_entered_at <> p_expected_stage then
    raise exception 'Not authorized or item is no longer in this review stage';
  end if;
  if coalesce(length(p_revised_copy), 0) > 500 or coalesce(length(p_notes), 0) > 5000 then
    raise exception 'Review text is too long';
  end if;
  insert into public.claim_review_drafts(claim_item_id, reviewer_email, revised_copy, feedback_notes)
    values (p_item_id, lower(p_email), coalesce(trim(p_revised_copy), ''), coalesce(trim(p_notes), ''))
  on conflict (claim_item_id) do update set reviewer_email = excluded.reviewer_email,
    revised_copy = excluded.revised_copy, feedback_notes = excluded.feedback_notes, updated_at = clock_timestamp();
end;
$$;

-- A resubmitted item returns to the stage whose reviewer requested the revision.
create or replace function public.resubmit_claim_item(p_item_id uuid, p_request_id uuid, p_email text, p_copy text,
  p_notes text, p_expected_stage timestamptz)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
  v_revision uuid;
  v_now timestamptz := clock_timestamp();
  v_status text;
  v_team text;
  v_role text;
begin
  select id into v_revision from public.claim_item_revisions where request_id = p_request_id
    and claim_item_id = p_item_id and actor_email = lower(p_email) and revised_copy = trim(p_copy)
    and notes = coalesce(trim(p_notes), '');
  if found then return v_revision; end if;
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  select id into v_revision from public.claim_item_revisions where request_id = p_request_id
    and claim_item_id = p_item_id and actor_email = lower(p_email) and revised_copy = trim(p_copy)
    and notes = coalesce(trim(p_notes), '');
  if found then return v_revision; end if;
  if not exists (select 1 from public.review_packages where id = v_item.package_id and submitter_email = lower(p_email))
    and not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team in ('Marketing', 'Admin'))
    or v_item.status <> 'revisions_requested' or v_item.stage_entered_at <> p_expected_stage then
    raise exception 'Not authorized or item is no longer awaiting revision';
  end if;
  if length(trim(p_copy)) not between 1 and 500 or coalesce(length(p_notes), 0) > 5000 then
    raise exception 'Invalid revision';
  end if;
  select reviewer_role into v_role from public.claim_reviews
    where claim_item_id = p_item_id and decision = 'revisions_requested' order by created_at desc limit 1;
  v_team := case when v_role in ('R&D', 'Compliance', 'IA') then v_role
    when v_item.path_type = 'Path A' then 'R&D' else 'Compliance' end;
  v_status := case v_team when 'R&D' then 'rd_review' when 'Compliance' then 'compliance_review' else 'ia_review' end;
  insert into public.claim_item_revisions(request_id, claim_item_id, actor_email, previous_copy, revised_copy, notes, created_at)
    values (p_request_id, p_item_id, lower(p_email), v_item.proposed_copy, trim(p_copy), coalesce(trim(p_notes), ''), v_now)
    returning id into v_revision;
  update public.claim_items set proposed_copy = trim(p_copy), status = v_status, assigned_team = v_team, stage_entered_at = v_now,
    review_token = gen_random_uuid() where id = p_item_id;
  insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds, changed_at)
    values (p_item_id, v_item.status, v_status, greatest(0, extract(epoch from v_now - v_item.stage_entered_at)), v_now);
  insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id)
    values ('item_sheet', 'item:revision:' || v_revision, v_item.package_id, p_item_id);
  return v_revision;
end;
$$;

-- Admin routing from draft: R&D only for Path A; Compliance and IA for any path.
create or replace function public.route_claim_item(p_item_id uuid, p_request_id uuid, p_email text, p_target text, p_expected_stage timestamptz)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
  v_review uuid;
  v_now timestamptz := clock_timestamp();
  v_status text := case p_target when 'R&D' then 'rd_review' when 'Compliance' then 'compliance_review' when 'IA' then 'ia_review' else null end;
  v_decision text := case p_target when 'R&D' then 'routed_to_rd' when 'Compliance' then 'routed_to_compliance' when 'IA' then 'routed_to_ia' else null end;
begin
  select id into v_review from public.claim_reviews where request_id = p_request_id and claim_item_id = p_item_id
    and reviewer_email = lower(p_email) and decision = v_decision;
  if found then return v_review; end if;
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  if v_status is null
    or not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team = 'Admin')
    or v_item.status <> 'draft' or v_item.stage_entered_at <> p_expected_stage
    or (p_target = 'R&D' and v_item.path_type <> 'Path A') then
    raise exception 'Not authorized, wrong team for this path, or the item is no longer a draft';
  end if;
  insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, feedback_notes, source, created_at)
    values (p_request_id, p_item_id, 'Admin', lower(p_email), v_decision, v_item.proposed_copy, 'Routed to ' || p_target || ' review.', 'portal', v_now)
    returning id into v_review;
  update public.claim_items set status = v_status, assigned_team = p_target, stage_entered_at = v_now where id = p_item_id;
  insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds, changed_at)
    values (p_item_id, 'draft', v_status, greatest(0, extract(epoch from v_now - v_item.stage_entered_at)), v_now);
  insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id, claim_review_id)
    values ('item_sheet', 'item:route:' || v_review, v_item.package_id, p_item_id, v_review);
  return v_review;
end;
$$;

create function public.add_substantiation_attachment(p_item_id uuid, p_email text, p_attachment jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
begin
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  if v_item.status <> 'rd_review'
    or not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team in ('R&D', 'Admin'))
    or jsonb_array_length(v_item.substantiation_attachments) >= 25 then
    raise exception 'Substantiation can only be added by R&D during R&D review (max 25 items)';
  end if;
  update public.claim_items set substantiation_attachments = substantiation_attachments || jsonb_build_array(p_attachment)
    where id = p_item_id;
end;
$$;
revoke all on function public.add_substantiation_attachment(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.add_substantiation_attachment(uuid, text, jsonb) to service_role;
