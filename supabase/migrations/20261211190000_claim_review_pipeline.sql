-- Role membership is provisioned by an administrator; browser clients never write it directly.
create extension if not exists vector with schema public;

create table public.review_team_memberships (
  email text not null check (email = lower(trim(email)) and email <> ''),
  team text not null check (team in ('Marketing', 'R&D', 'Compliance')),
  created_at timestamptz not null default now(),
  primary key (email, team)
);

create sequence public.review_package_number_seq;

create table public.review_packages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  request_fingerprint text not null,
  package_code text not null unique,
  source_submission_id uuid not null,
  sku text not null,
  original_marketing_input text not null default '',
  dossier_snapshot jsonb not null,
  google_doc_url text,
  submitter_name text not null,
  submitter_email text not null,
  department text not null,
  channel text not null check (channel in ('Packaging', 'Web', 'Social', 'Paid Ads', 'Print')),
  created_at timestamptz not null default now(),
  unique (source_submission_id, created_at)
);

create table public.claim_items (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references public.review_packages(id),
  item_code text not null unique,
  path_type text not null check (path_type in ('Path A', 'Path C')),
  assigned_team text not null check (assigned_team in ('R&D', 'Compliance')),
  proposed_copy text not null check (length(trim(proposed_copy)) between 1 and 500),
  status text not null check (status in ('draft', 'rd_review', 'compliance_review', 'revisions_requested', 'approved', 'rejected')),
  stage_entered_at timestamptz not null default now(),
  review_token uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  check ((path_type = 'Path A' and assigned_team = 'R&D') or (path_type = 'Path C' and assigned_team = 'Compliance')),
  check ((status <> 'rd_review' or path_type = 'Path A') and (status <> 'compliance_review' or path_type = 'Path C'))
);

create table public.claim_reviews (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  claim_item_id uuid not null references public.claim_items(id),
  reviewer_role text not null check (reviewer_role in ('R&D', 'Compliance')),
  reviewer_email text not null,
  decision text not null check (decision in ('approved', 'revisions_requested', 'rejected')),
  proposed_copy text not null,
  revised_copy text,
  feedback_notes text not null default '',
  source text not null check (source in ('portal', 'sheet')),
  created_at timestamptz not null default now()
);

create table public.claim_item_revisions (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  claim_item_id uuid not null references public.claim_items(id),
  actor_email text not null,
  previous_copy text not null,
  revised_copy text not null,
  notes text not null default '',
  created_at timestamptz not null default now()
);

create table public.claim_review_drafts (
  claim_item_id uuid primary key references public.claim_items(id),
  reviewer_email text not null,
  revised_copy text not null default '',
  feedback_notes text not null default '',
  updated_at timestamptz not null default now()
);

create table public.claim_stage_logs (
  id bigint generated always as identity primary key,
  claim_item_id uuid not null references public.claim_items(id),
  from_status text not null,
  to_status text not null,
  duration_seconds numeric not null check (duration_seconds >= 0),
  changed_at timestamptz not null default now()
);

create table public.review_sync_outbox (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('package_sheet', 'item_sheet', 'decision_rag')),
  dedupe_key text not null unique,
  package_id uuid references public.review_packages(id),
  claim_item_id uuid references public.claim_items(id),
  claim_review_id uuid references public.claim_reviews(id),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  completed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);

create table public.review_decision_vectors (
  claim_review_id uuid primary key references public.claim_reviews(id),
  embedding public.vector(768) not null,
  created_at timestamptz not null default now()
);

create table public.review_graph_nodes (
  node_key text primary key,
  node_type text not null check (node_type in ('ClaimItem', 'Package', 'SKU', 'ReviewerDecision')),
  label text not null,
  properties jsonb not null default '{}'::jsonb
);
create table public.review_graph_edges (
  source_key text not null references public.review_graph_nodes(node_key),
  target_key text not null references public.review_graph_nodes(node_key),
  relation_type text not null check (relation_type in ('BELONGS_TO', 'FOR_SKU', 'HAS_DECISION')),
  primary key (source_key, target_key, relation_type)
);

create index claim_items_package_idx on public.claim_items(package_id);
create index claim_items_status_idx on public.claim_items(status, stage_entered_at);
create index claim_reviews_item_idx on public.claim_reviews(claim_item_id, created_at);
create index claim_revisions_item_idx on public.claim_item_revisions(claim_item_id, created_at);
create index review_outbox_pending_idx on public.review_sync_outbox(next_attempt_at) where completed_at is null;

alter table public.review_team_memberships enable row level security;
alter table public.review_packages enable row level security;
alter table public.claim_items enable row level security;
alter table public.claim_reviews enable row level security;
alter table public.claim_item_revisions enable row level security;
alter table public.claim_review_drafts enable row level security;
alter table public.claim_stage_logs enable row level security;
alter table public.review_sync_outbox enable row level security;
alter table public.review_decision_vectors enable row level security;
alter table public.review_graph_nodes enable row level security;
alter table public.review_graph_edges enable row level security;
revoke all on public.review_team_memberships, public.review_packages, public.claim_items, public.claim_reviews,
  public.claim_item_revisions, public.claim_review_drafts, public.claim_stage_logs, public.review_sync_outbox, public.review_decision_vectors,
  public.review_graph_nodes, public.review_graph_edges from public, anon, authenticated;
grant all on public.review_team_memberships, public.review_packages, public.claim_items, public.claim_reviews,
  public.claim_item_revisions, public.claim_review_drafts, public.claim_stage_logs, public.review_sync_outbox, public.review_decision_vectors,
  public.review_graph_nodes, public.review_graph_edges to service_role;
grant usage, select on sequence public.review_package_number_seq, public.claim_stage_logs_id_seq,
  public.review_sync_outbox_id_seq to service_role;

create function public.create_review_package(p_request_id uuid, p_data jsonb, p_variations jsonb)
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
  v_status text;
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
      v_a := v_a + 1; v_index := v_a; v_path := 'Path A'; v_team := 'R&D'; v_status := 'rd_review';
    elsif v_entry->>'path' = 'C' then
      v_c := v_c + 1; v_index := v_c; v_path := 'Path C'; v_team := 'Compliance'; v_status := 'compliance_review';
    else
      raise exception 'Invalid path';
    end if;
    insert into public.claim_items(package_id, item_code, path_type, assigned_team, proposed_copy, status)
    values (v_id, 'CLM-' || v_number || '-' || (v_entry->>'path') || v_index, v_path, v_team, v_entry->>'copy', v_status)
    returning id into v_item;
    insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds)
      values (v_item, 'draft', v_status, 0);
    insert into public.review_sync_outbox(kind, dedupe_key, package_id, claim_item_id)
      values ('item_sheet', 'item:create:' || v_item, v_id, v_item);
  end loop;
  insert into public.review_sync_outbox(kind, dedupe_key, package_id)
    values ('package_sheet', 'package:' || v_id, v_id);
  return v_id;
end;
$$;

create function public.record_claim_review(p_item_id uuid, p_request_id uuid, p_role text, p_email text,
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
  if not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team = p_role)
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

create function public.save_claim_review_draft(p_item_id uuid, p_role text, p_email text,
  p_revised_copy text, p_notes text, p_expected_stage timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  v_item public.claim_items%rowtype;
begin
  select * into strict v_item from public.claim_items where id = p_item_id for update;
  if not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team = p_role)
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

create function public.resubmit_claim_item(p_item_id uuid, p_request_id uuid, p_email text, p_copy text,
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
  if not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team = 'Marketing')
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

create function public.claim_review_sync_jobs(p_limit integer default 10)
returns setof public.review_sync_outbox language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(1094401892, 1);
  return query update public.review_sync_outbox o set lease_until = now() + interval '15 minutes', attempts = o.attempts + 1
  where o.id in (
    select candidate.id from public.review_sync_outbox candidate
    where candidate.completed_at is null and candidate.next_attempt_at <= now()
      and (candidate.lease_until is null or candidate.lease_until < now())
      and (candidate.kind = 'decision_rag' or not exists (
        select 1 from public.review_sync_outbox active
        where active.kind in ('package_sheet', 'item_sheet') and active.completed_at is null and active.lease_until > now()
      ))
      and not exists (select 1 from public.review_sync_outbox prior where prior.completed_at is null
        and prior.kind = candidate.kind and prior.claim_item_id = candidate.claim_item_id and prior.id < candidate.id)
    order by candidate.id for update skip locked limit least(greatest(p_limit, 1), 1)
  ) returning o.*;
end;
$$;

create function public.match_review_decisions(p_embedding public.vector(768), p_limit integer default 4)
returns table (item_code text, package_code text, sku text, path_type text, assigned_team text,
  decision text, proposed_copy text, revised_copy text, feedback_notes text, reviewed_at timestamptz,
  current_status text, similarity double precision)
language sql stable set search_path = '' as $$
  select i.item_code, p.package_code, p.sku, i.path_type, i.assigned_team, r.decision,
    r.proposed_copy, r.revised_copy, r.feedback_notes, r.created_at, i.status,
    1 - (v.embedding OPERATOR(public.<=>) p_embedding)
  from public.review_decision_vectors v
  join public.claim_reviews r on r.id = v.claim_review_id
  join public.claim_items i on i.id = r.claim_item_id
  join public.review_packages p on p.id = i.package_id
  join public.review_graph_edges ip on ip.source_key = 'claim-item:' || i.id and ip.target_key = 'review-package:' || p.id and ip.relation_type = 'BELONGS_TO'
  join public.review_graph_edges ps on ps.source_key = 'review-package:' || p.id and ps.target_key = 'review-sku:' || p.sku and ps.relation_type = 'FOR_SKU'
  join public.review_graph_edges sd on sd.source_key = 'review-sku:' || p.sku and sd.target_key = 'review-decision:' || r.id and sd.relation_type = 'HAS_DECISION'
  where r.decision in ('approved', 'revisions_requested') and 1 - (v.embedding OPERATOR(public.<=>) p_embedding) >= 0.72
  order by v.embedding OPERATOR(public.<=>) p_embedding limit least(greatest(p_limit, 1), 10);
$$;

revoke all on function public.create_review_package(uuid, jsonb, jsonb),
  public.record_claim_review(uuid, uuid, text, text, text, text, text, text, timestamptz),
  public.save_claim_review_draft(uuid, text, text, text, text, timestamptz),
  public.resubmit_claim_item(uuid, uuid, text, text, text, timestamptz),
  public.claim_review_sync_jobs(integer), public.match_review_decisions(public.vector, integer)
  from public, anon, authenticated;
grant execute on function public.create_review_package(uuid, jsonb, jsonb),
  public.record_claim_review(uuid, uuid, text, text, text, text, text, text, timestamptz),
  public.save_claim_review_draft(uuid, text, text, text, text, timestamptz),
  public.resubmit_claim_item(uuid, uuid, text, text, text, timestamptz),
  public.claim_review_sync_jobs(integer), public.match_review_decisions(public.vector, integer)
  to service_role;

notify pgrst, 'reload schema';
