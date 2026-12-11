alter table public.review_team_memberships drop constraint review_team_memberships_team_check;
alter table public.review_team_memberships add constraint review_team_memberships_team_check
  check (team in ('Marketing', 'R&D', 'Compliance', 'Admin'));

create function public.list_visible_claim_items(p_email text, p_mine boolean, p_limit integer, p_offset integer)
returns setof public.claim_items language sql stable set search_path = '' as $$
  select i.* from public.claim_items i
  join public.review_packages p on p.id = i.package_id
  where p.submitter_email = lower(trim(p_email))
    or (not p_mine and exists (
      select 1 from public.review_team_memberships m
      where m.email = lower(trim(p_email)) and (m.team = 'Admin' or m.team = i.assigned_team)
    ))
  order by i.created_at desc, i.id desc
  limit least(greatest(p_limit, 1), 501) offset greatest(p_offset, 0);
$$;
revoke all on function public.list_visible_claim_items(text, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.list_visible_claim_items(text, boolean, integer, integer) to service_role;

create function public.list_claim_pipeline_packages(p_package_ids uuid[])
returns table (id uuid, package_code text, sku text, submitter_name text, created_at timestamptz)
language sql stable set search_path = '' as $$
  select p.id, p.package_code, p.sku, p.submitter_name, p.created_at
  from public.review_packages p where p.id = any(p_package_ids);
$$;
revoke all on function public.list_claim_pipeline_packages(uuid[]) from public, anon, authenticated;
grant execute on function public.list_claim_pipeline_packages(uuid[]) to service_role;

create function public.list_claim_pipeline_sync(p_item_ids uuid[], p_package_ids uuid[])
returns table (claim_item_id uuid, package_id uuid, failed boolean)
language sql stable set search_path = '' as $$
  select o.claim_item_id, o.package_id, o.last_error is not null
  from public.review_sync_outbox o
  where o.completed_at is null and
    (o.claim_item_id = any(p_item_ids) or (o.claim_item_id is null and o.package_id = any(p_package_ids)))
  limit 1000;
$$;
revoke all on function public.list_claim_pipeline_sync(uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.list_claim_pipeline_sync(uuid[], uuid[]) to service_role;

create or replace function public.record_claim_review(p_item_id uuid, p_request_id uuid, p_role text, p_email text,
  p_decision text, p_revised_copy text, p_notes text, p_source text, p_expected_stage timestamptz)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
  v_review uuid;
  v_now timestamptz := clock_timestamp();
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
  if not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team in (p_role, 'Admin'))
    or v_item.assigned_team <> p_role
    or v_item.status <> (case p_role when 'R&D' then 'rd_review' when 'Compliance' then 'compliance_review' else '' end)
    or v_item.stage_entered_at <> p_expected_stage
    or p_decision not in ('approved', 'revisions_requested', 'rejected') then
    raise exception 'Not authorized or item is no longer in this review stage';
  end if;
  if coalesce(length(p_revised_copy), 0) > 500 or coalesce(length(p_notes), 0) > 5000 then
    raise exception 'Review text is too long';
  end if;
  insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy,
    revised_copy, feedback_notes, source, created_at)
  values (p_request_id, p_item_id, p_role, lower(p_email), p_decision, v_item.proposed_copy,
    nullif(trim(p_revised_copy), ''), coalesce(trim(p_notes), ''), p_source, v_now)
  returning id into v_review;
  update public.claim_items set status = p_decision, stage_entered_at = v_now where id = p_item_id;
  delete from public.claim_review_drafts where claim_item_id = p_item_id;
  insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds, changed_at)
    values (p_item_id, v_item.status, p_decision, greatest(0, extract(epoch from v_now - v_item.stage_entered_at)), v_now);
  insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id, claim_review_id)
    values ('item_sheet', 'item:review:' || v_review, v_item.package_id, p_item_id, v_review);
  if p_decision in ('approved', 'revisions_requested') then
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
    or v_item.status <> (case p_role when 'R&D' then 'rd_review' when 'Compliance' then 'compliance_review' else '' end)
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

create or replace function public.resubmit_claim_item(p_item_id uuid, p_request_id uuid, p_email text, p_copy text,
  p_notes text, p_expected_stage timestamptz)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
  v_revision uuid;
  v_now timestamptz := clock_timestamp();
  v_status text;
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
  v_status := case v_item.assigned_team when 'R&D' then 'rd_review' else 'compliance_review' end;
  insert into public.claim_item_revisions(request_id, claim_item_id, actor_email, previous_copy, revised_copy, notes, created_at)
    values (p_request_id, p_item_id, lower(p_email), v_item.proposed_copy, trim(p_copy), coalesce(trim(p_notes), ''), v_now)
    returning id into v_revision;
  update public.claim_items set proposed_copy = trim(p_copy), status = v_status, stage_entered_at = v_now,
    review_token = gen_random_uuid() where id = p_item_id;
  insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds, changed_at)
    values (p_item_id, v_item.status, v_status, greatest(0, extract(epoch from v_now - v_item.stage_entered_at)), v_now);
  insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id)
    values ('item_sheet', 'item:revision:' || v_revision, v_item.package_id, p_item_id);
  return v_revision;
end;
$$;

notify pgrst, 'reload schema';
