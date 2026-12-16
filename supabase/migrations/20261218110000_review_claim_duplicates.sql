alter table public.claim_items
  add column watcher_emails text[] not null default '{}',
  add column similar_to_claim_id uuid references public.claim_items(id),
  add column duplicate_embedding public.vector(768),
  add column duplicate_embedding_copy text;

create table public.review_submission_receipts (
  request_id uuid primary key,
  submitter_email text not null,
  fingerprint text not null,
  result jsonb not null
);
alter table public.review_submission_receipts enable row level security;
revoke all on public.review_submission_receipts from public, anon, authenticated;
grant all on public.review_submission_receipts to service_role;

create function public.normalize_duplicate_claim(p_copy text)
returns text language sql immutable strict set search_path = '' as $$
  select lower(regexp_replace(p_copy, '^[[:space:]]+|[[:space:].,;:!?''"()]+$', '', 'g'))
$$;

create function public.duplicate_claim_copy(p_id uuid)
returns text language sql stable set search_path = '' as $$
  select case when i.status = 'approved' then coalesce((
    select nullif(trim(r.revised_copy), '') from public.claim_reviews r
    where r.claim_item_id = i.id and r.decision = 'approved'
    order by r.created_at desc, r.id desc limit 1
  ), i.proposed_copy) else i.proposed_copy end
  from public.claim_items i where i.id = p_id
$$;

create function public.missing_claim_duplicate_embeddings(p_sku text)
returns table (id uuid, copy text) language sql stable set search_path = '' as $$
  select i.id, public.duplicate_claim_copy(i.id)
  from public.claim_items i join public.review_packages p on p.id = i.package_id
  where p.sku = p_sku and i.status in ('rd_review', 'compliance_review', 'ia_review', 'approved')
    and (i.duplicate_embedding is null or i.duplicate_embedding_copy is distinct from public.duplicate_claim_copy(i.id))
  order by i.id limit 25
$$;

create function public.list_watched_claim_copies(p_ids uuid[])
returns table (id uuid, copy text) language sql stable set search_path = '' as $$
  select i.id, public.duplicate_claim_copy(i.id) from public.claim_items i where i.id = any(p_ids)
$$;

create function public.match_private_review_decisions(
  p_embedding public.vector(768), p_limit integer, p_sku text, p_variety text, p_email text
)
returns table (item_code text, package_code text, sku text, path_type text, assigned_team text,
  decision text, proposed_copy text, revised_copy text, feedback_notes text, reviewed_at timestamptz,
  current_status text, similarity double precision, variety text)
language sql stable set search_path = '' as $$
  select i.item_code, p.package_code, p.sku, i.path_type, i.assigned_team, r.decision,
    r.proposed_copy, r.revised_copy, r.feedback_notes, r.created_at, i.status,
    1 - (v.embedding operator(public.<=>) p_embedding), i.variety
  from public.review_decision_vectors v
  join public.claim_reviews r on r.id = v.claim_review_id
  join public.claim_items i on i.id = r.claim_item_id
  join public.review_packages p on p.id = i.package_id
  join public.review_graph_edges ip on ip.source_key = 'claim-item:' || i.id and ip.target_key = 'review-package:' || p.id and ip.relation_type = 'BELONGS_TO'
  join public.review_graph_edges ps on ps.source_key = 'review-package:' || p.id and ps.target_key = 'review-sku:' || p.sku and ps.relation_type = 'FOR_SKU'
  join public.review_graph_edges sd on sd.source_key = 'review-sku:' || p.sku and sd.target_key = 'review-decision:' || r.id and sd.relation_type = 'HAS_DECISION'
  where r.decision in ('approved', 'revisions_requested')
    and 1 - (v.embedding operator(public.<=>) p_embedding) >= 0.72
    and ((p_sku = 'Guiltless Snacks') = (p.sku = 'Guiltless Snacks'))
    and (p.sku <> 'Guiltless Snacks' or i.variety = 'All' or (p_variety is not null and i.variety = p_variety))
    and (lower(trim(p.submitter_email)) = lower(trim(p_email)) or exists (
      select 1 from public.review_team_memberships m where m.email = lower(trim(p_email)) and
        (m.team = 'Admin' or (m.team = i.assigned_team and
          ((i.status = 'rd_review' and m.team = 'R&D') or (i.status = 'compliance_review' and m.team = 'Compliance')
            or (i.status = 'ia_review' and m.team = 'IA'))))))
  order by v.embedding operator(public.<=>) p_embedding limit least(greatest(p_limit, 1), 10)
$$;

create function public.cache_claim_duplicate_embeddings(p_entries jsonb)
returns integer language plpgsql set search_path = '' as $$
declare
  v_entry jsonb;
  v_count integer := 0;
  v_updated integer;
begin
  if jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) > 25 then
    raise exception 'Invalid duplicate embedding batch';
  end if;
  for v_entry in select value from jsonb_array_elements(p_entries) loop
    update public.claim_items i set duplicate_embedding = (v_entry->'embedding')::text::public.vector(768),
      duplicate_embedding_copy = v_entry->>'copy'
    where i.id = (v_entry->>'id')::uuid and public.duplicate_claim_copy(i.id) = v_entry->>'copy'
      and i.status in ('rd_review', 'compliance_review', 'ia_review', 'approved');
    get diagnostics v_updated = row_count;
    v_count := v_count + v_updated;
  end loop;
  return v_count;
end $$;

create function public.find_duplicate_review_claims(p_sku text, p_variations jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_entry jsonb;
  v_index integer := 0;
  v_match record;
  v_result jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_variations) <> 'array' or jsonb_array_length(p_variations) not between 1 and 10 then
    raise exception 'Invalid variations';
  end if;
  if exists (select 1 from public.missing_claim_duplicate_embeddings(p_sku)) then
    raise exception 'Duplicate claim embeddings are incomplete';
  end if;
  for v_entry in select value from jsonb_array_elements(p_variations) loop
    if nullif(public.normalize_duplicate_claim(v_entry->>'copy'), '') is null then
      raise exception 'Invalid claim copy';
    end if;
    select i.id, public.duplicate_claim_copy(i.id) as copy, i.status,
      public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) = public.normalize_duplicate_claim(v_entry->>'copy') as exact,
      1 - (i.duplicate_embedding operator(public.<=>) (v_entry->'embedding')::text::public.vector(768)) as similarity
    into v_match
    from public.claim_items i join public.review_packages p on p.id = i.package_id
    where p.sku = p_sku and i.status in ('rd_review', 'compliance_review', 'ia_review', 'approved')
      and (public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) = public.normalize_duplicate_claim(v_entry->>'copy')
        or 1 - (i.duplicate_embedding operator(public.<=>) (v_entry->'embedding')::text::public.vector(768)) >= 0.75)
    order by exact desc, similarity desc, i.id limit 1;
    if found then
      v_result := v_result || jsonb_build_array(jsonb_build_object('index', v_index,
        'kind', case when v_match.exact then 'exact' else 'similar' end,
        'id', v_match.id, 'copy', v_match.copy, 'status', v_match.status));
    else
      v_result := v_result || jsonb_build_array(jsonb_build_object('index', v_index, 'kind', 'new'));
    end if;
    v_index := v_index + 1;
  end loop;
  return v_result;
end $$;

create function public.submit_review_package_deduplicated(
  p_request_id uuid, p_data jsonb, p_variations jsonb, p_expected jsonb
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_email text := lower(trim(p_data->>'submitter_email'));
  v_fingerprint text;
  v_existing public.review_submission_receipts%rowtype;
  v_actual jsonb;
  v_entry jsonb;
  v_match jsonb;
  v_new jsonb := '[]'::jsonb;
  v_linked jsonb := '[]'::jsonb;
  v_package uuid;
  v_result jsonb;
  v_a integer := 0;
  v_c integer := 0;
  v_code text;
  v_seen text[] := '{}';
  v_normalized text;
begin
  if nullif(v_email, '') is null then raise exception 'Submitter email is required'; end if;
  select md5(jsonb_build_object('email', v_email, 'submission', p_data->>'source_submission_id',
    'sku', p_data->>'sku', 'input', p_data->>'original_marketing_input', 'name', p_data->>'submitter_name',
    'department', p_data->>'department', 'channel', p_data->>'channel',
    'variations', jsonb_agg(jsonb_build_object('path', value->>'path', 'copy', value->>'copy') order by ord))::text)
    into v_fingerprint from jsonb_array_elements(p_variations) with ordinality as x(value, ord);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into v_existing from public.review_submission_receipts where request_id = p_request_id;
  if found then
    if v_existing.submitter_email <> v_email or v_existing.fingerprint <> v_fingerprint then
      raise exception 'Submission request does not match the previous request';
    end if;
    return v_existing.result;
  end if;
  lock table public.claim_items in share row exclusive mode;
  lock table public.claim_reviews in share mode;
  v_actual := public.find_duplicate_review_claims(p_data->>'sku', p_variations);
  if v_actual <> p_expected then return jsonb_build_object('changed', true); end if;
  for v_entry, v_match in
    select v.value, m.value from jsonb_array_elements(p_variations) with ordinality v(value, ord)
      join jsonb_array_elements(v_actual) with ordinality m(value, ord) using (ord)
      order by v.ord
  loop
    v_normalized := public.normalize_duplicate_claim(v_entry->>'copy');
    if v_normalized = any(v_seen) then continue; end if;
    v_seen := array_append(v_seen, v_normalized);
    if v_match->>'kind' = 'exact' then
      update public.claim_items set watcher_emails = array_append(watcher_emails, v_email)
      where id = (v_match->>'id')::uuid and not v_email = any(watcher_emails);
      v_linked := v_linked || jsonb_build_array(v_match->>'id');
    else
      v_new := v_new || jsonb_build_array(v_entry || jsonb_build_object('similar_to_claim_id',
        case when v_match->>'kind' = 'similar' then v_match->>'id' else null end));
    end if;
  end loop;
  if jsonb_array_length(v_new) > 0 then
    v_package := public.create_review_package(p_request_id, p_data, v_new);
    for v_entry in select value from jsonb_array_elements(v_new) loop
      if v_entry->>'path' = 'A' then v_a := v_a + 1; v_code := 'A' || v_a;
      else v_c := v_c + 1; v_code := 'C' || v_c; end if;
      update public.claim_items set similar_to_claim_id = (v_entry->>'similar_to_claim_id')::uuid,
        duplicate_embedding = (v_entry->'embedding')::text::public.vector(768),
        duplicate_embedding_copy = v_entry->>'copy'
      where package_id = v_package and item_code like '%-' || v_code;
      if not found then raise exception 'Created claim could not be indexed'; end if;
    end loop;
  end if;
  v_result := jsonb_build_object('package_id', v_package, 'linked', v_linked);
  insert into public.review_submission_receipts(request_id, submitter_email, fingerprint, result)
    values (p_request_id, v_email, v_fingerprint, v_result);
  return v_result;
end $$;

create function public.replay_review_submission(p_request_id uuid, p_data jsonb, p_variations jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_receipt public.review_submission_receipts%rowtype;
  v_fingerprint text;
  v_email text := lower(trim(p_data->>'submitter_email'));
begin
  select * into v_receipt from public.review_submission_receipts where request_id = p_request_id;
  if not found then return null; end if;
  select md5(jsonb_build_object('email', v_email, 'submission', p_data->>'source_submission_id',
    'sku', p_data->>'sku', 'input', p_data->>'original_marketing_input', 'name', p_data->>'submitter_name',
    'department', p_data->>'department', 'channel', p_data->>'channel',
    'variations', jsonb_agg(jsonb_build_object('path', value->>'path', 'copy', value->>'copy') order by ord))::text)
    into v_fingerprint from jsonb_array_elements(p_variations) with ordinality as x(value, ord);
  if v_receipt.submitter_email <> v_email or v_receipt.fingerprint <> v_fingerprint then
    raise exception 'Submission request does not match the previous request';
  end if;
  return v_receipt.result;
end $$;

create or replace function public.list_visible_claim_items(p_email text, p_mine boolean, p_limit integer, p_offset integer)
returns setof public.claim_items language sql stable set search_path = '' as $$
  select i.* from public.claim_items i
  join public.review_packages p on p.id = i.package_id
  where (not p.catalog_import or lower(trim(p_email)) = any(i.watcher_emails)) and (
    lower(trim(p.submitter_email)) = lower(trim(p_email))
    or lower(trim(p_email)) = any(i.watcher_emails)
    or (not p_mine and exists (
      select 1 from public.review_team_memberships m
      where m.email = lower(trim(p_email)) and (m.team = 'Admin' or
        (m.team = i.assigned_team and ((i.status = 'rd_review' and m.team = 'R&D')
          or (i.status = 'compliance_review' and m.team = 'Compliance')
          or (i.status = 'ia_review' and m.team = 'IA'))))
    )))
  order by i.created_at desc, i.id desc
  limit least(greatest(p_limit, 1), 501) offset greatest(p_offset, 0)
$$;

revoke all on function public.normalize_duplicate_claim(text),
  public.duplicate_claim_copy(uuid), public.missing_claim_duplicate_embeddings(text),
  public.list_watched_claim_copies(uuid[]),
  public.match_private_review_decisions(public.vector, integer, text, text, text),
  public.cache_claim_duplicate_embeddings(jsonb), public.find_duplicate_review_claims(text, jsonb),
  public.submit_review_package_deduplicated(uuid, jsonb, jsonb, jsonb), public.replay_review_submission(uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.normalize_duplicate_claim(text),
  public.duplicate_claim_copy(uuid), public.missing_claim_duplicate_embeddings(text),
  public.list_watched_claim_copies(uuid[]),
  public.match_private_review_decisions(public.vector, integer, text, text, text),
  public.cache_claim_duplicate_embeddings(jsonb), public.find_duplicate_review_claims(text, jsonb),
  public.submit_review_package_deduplicated(uuid, jsonb, jsonb, jsonb), public.replay_review_submission(uuid, jsonb, jsonb) to service_role;

notify pgrst, 'reload schema';
