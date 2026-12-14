-- New items start in draft; an Admin routes them. assigned_team stays path-derived (Path A -> R&D, Path C -> Compliance).
alter table public.claim_reviews drop constraint claim_reviews_decision_check;
alter table public.claim_reviews add constraint claim_reviews_decision_check
  check (decision in ('approved', 'revisions_requested', 'rejected', 'routed_to_rd', 'routed_to_compliance'));
alter table public.claim_reviews drop constraint claim_reviews_reviewer_role_check;
alter table public.claim_reviews add constraint claim_reviews_reviewer_role_check check (reviewer_role in ('R&D', 'Compliance', 'Admin'));

create or replace function public.create_review_package(p_request_id uuid, p_data jsonb, p_variations jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_number bigint;
  v_item uuid;
  v_entry jsonb;
  v_a integer := 0;
  v_c integer := 0;
  v_path text;
  v_team text;
  v_index integer;
  v_fingerprint text := md5(jsonb_build_object('submission', p_data->>'source_submission_id',
    'sku', p_data->>'sku', 'input', p_data->>'original_marketing_input', 'name', p_data->>'submitter_name',
    'department', p_data->>'department', 'channel', p_data->>'channel', 'variations', p_variations)::text);
begin
  select id into v_id from public.review_packages where request_id = p_request_id
    and submitter_email = lower(p_data->>'submitter_email')
    and source_submission_id = (p_data->>'source_submission_id')::uuid and request_fingerprint = v_fingerprint;
  if found then return v_id; end if;
  if jsonb_typeof(p_variations) <> 'array' or jsonb_array_length(p_variations) not between 1 and 10 then
    raise exception 'Invalid variations';
  end if;
  v_number := nextval('public.review_package_number_seq');
  insert into public.review_packages(request_id, request_fingerprint, package_code, source_submission_id, sku, original_marketing_input,
    dossier_snapshot, submitter_name, submitter_email, department, channel)
  values (p_request_id, v_fingerprint, 'PKG-' || v_number, (p_data->>'source_submission_id')::uuid, p_data->>'sku',
    coalesce(p_data->>'original_marketing_input', ''), p_data->'dossier_snapshot', p_data->>'submitter_name',
    lower(p_data->>'submitter_email'), p_data->>'department', p_data->>'channel')
  on conflict (request_id) do nothing returning id into v_id;
  if v_id is null then
    select id into strict v_id from public.review_packages where request_id = p_request_id
      and submitter_email = lower(p_data->>'submitter_email')
      and source_submission_id = (p_data->>'source_submission_id')::uuid and request_fingerprint = v_fingerprint;
    return v_id;
  end if;
  for v_entry in select value from jsonb_array_elements(p_variations) loop
    if v_entry->>'path' = 'A' then
      v_a := v_a + 1; v_index := v_a; v_path := 'Path A'; v_team := 'R&D';
    elsif v_entry->>'path' = 'C' then
      v_c := v_c + 1; v_index := v_c; v_path := 'Path C'; v_team := 'Compliance';
    else
      raise exception 'Invalid path';
    end if;
    insert into public.claim_items(package_id, item_code, path_type, assigned_team, proposed_copy, status)
    values (v_id, 'CLM-' || v_number || '-' || (v_entry->>'path') || v_index, v_path, v_team, v_entry->>'copy', 'draft')
    returning id into v_item;
    insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id)
      values ('item_sheet', 'item:create:' || v_item, v_id, v_item);
  end loop;
  insert into public.review_sync_outbox(kind, dedupe_key, package_id)
    values ('package_sheet', 'package:' || v_id, v_id);
  return v_id;
end;
$$;


create or replace function public.list_visible_claim_items(p_email text, p_mine boolean, p_limit integer, p_offset integer)
returns setof public.claim_items language sql stable set search_path = '' as $$
  select i.* from public.claim_items i
  join public.review_packages p on p.id = i.package_id
  where p.submitter_email = lower(trim(p_email))
    or (not p_mine and exists (
      select 1 from public.review_team_memberships m
      where m.email = lower(trim(p_email)) and (m.team = 'Admin' or (m.team = i.assigned_team and i.status <> 'draft'))
    ))
  order by i.created_at desc, i.id desc
  limit least(greatest(p_limit, 1), 501) offset greatest(p_offset, 0);
$$;

create function public.route_claim_item(p_item_id uuid, p_request_id uuid, p_email text, p_target text, p_expected_stage timestamptz)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
  v_review uuid;
  v_now timestamptz := clock_timestamp();
  v_status text := case p_target when 'R&D' then 'rd_review' when 'Compliance' then 'compliance_review' else null end;
  v_decision text := case p_target when 'R&D' then 'routed_to_rd' when 'Compliance' then 'routed_to_compliance' else null end;
begin
  select id into v_review from public.claim_reviews where request_id = p_request_id and claim_item_id = p_item_id
    and reviewer_email = lower(p_email) and decision = v_decision;
  if found then return v_review; end if;
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  if v_status is null
    or not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team = 'Admin')
    or v_item.status <> 'draft' or v_item.stage_entered_at <> p_expected_stage
    or v_item.assigned_team <> p_target then
    raise exception 'Not authorized, wrong team for this path, or the item is no longer a draft';
  end if;
  insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, feedback_notes, source, created_at)
    values (p_request_id, p_item_id, 'Admin', lower(p_email), v_decision, v_item.proposed_copy, 'Routed to ' || p_target || ' review.', 'portal', v_now)
    returning id into v_review;
  update public.claim_items set status = v_status, stage_entered_at = v_now where id = p_item_id;
  insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds, changed_at)
    values (p_item_id, 'draft', v_status, greatest(0, extract(epoch from v_now - v_item.stage_entered_at)), v_now);
  insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id, claim_review_id)
    values ('item_sheet', 'item:route:' || v_review, v_item.package_id, p_item_id, v_review);
  return v_review;
end;
$$;
revoke all on function public.route_claim_item(uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.route_claim_item(uuid, uuid, text, text, timestamptz) to service_role;
