alter table public.claim_items add column channel_approval_of uuid references public.claim_items(id);

-- Existing pipeline approvals cover the channels requested in their original package.
update public.claim_items i set approved_channels = regexp_split_to_array(p.channel, '\s*,\s*')
from public.review_packages p
where p.id = i.package_id and i.source = 'pipeline' and i.status = 'approved'
  and i.approved_channels is null and nullif(trim(p.channel), '') is not null;

create function public.lookup_approved_claim_channels(p_sku text, p_copies text[], p_channels text[], p_variety text)
returns table (id uuid, copy text, path_type text, source text, approved_channels text[])
language sql stable set search_path = '' as $$
  select matched.id, matched.copy, matched.path_type, matched.source, matched.approved_channels
  from unnest(p_copies[1:10]) requested
  cross join lateral (
    select i.id, public.duplicate_claim_copy(i.id) as copy, i.path_type, i.source, i.approved_channels
    from public.claim_items i join public.review_packages p on p.id = i.package_id
    where p.sku = p_sku and i.status = 'approved'
      and (p.sku <> 'Guiltless Snacks' or i.variety = 'All'
        or i.variety = public.normalize_guiltless_variety(p_variety))
      and public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) = public.normalize_duplicate_claim(requested)
    order by coalesce(i.approved_channels @> p_channels, false) desc, i.id limit 1
  ) matched
$$;
revoke all on function public.lookup_approved_claim_channels(text, text[], text[], text) from public, anon, authenticated;
grant execute on function public.lookup_approved_claim_channels(text, text[], text[], text) to service_role;

create or replace function public.find_duplicate_review_claims(p_sku text, p_variations jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  entry jsonb;
  idx integer := 0;
  matched record;
  result jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_variations) <> 'array' or jsonb_array_length(p_variations) not between 1 and 10 then
    raise exception 'Invalid variations';
  end if;
  if exists (select 1 from public.missing_claim_duplicate_embeddings(p_sku)) then
    raise exception 'Duplicate claim embeddings are incomplete';
  end if;
  for entry in select value from jsonb_array_elements(p_variations) loop
    if nullif(public.normalize_duplicate_claim(entry->>'copy'), '') is null then raise exception 'Invalid claim copy'; end if;
    select i.id, public.duplicate_claim_copy(i.id) as copy, i.status,
      public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) = public.normalize_duplicate_claim(entry->>'copy') as exact,
      i.approved_channels is not null and cardinality(i.approved_channels) > 0
        and case when jsonb_typeof(entry->'channels') = 'array'
          then jsonb_array_length(entry->'channels') > 0 and not exists (
            select 1 from jsonb_array_elements_text(entry->'channels') c where not (c = any(i.approved_channels)))
          else false end as channels_approved,
      1 - (i.duplicate_embedding operator(public.<=>) (entry->'embedding')::text::public.vector(768)) as similarity
    into matched
    from public.claim_items i join public.review_packages p on p.id = i.package_id
    where p.sku = p_sku and i.status in ('rd_review', 'compliance_review', 'ia_review', 'approved')
      and (p.sku <> 'Guiltless Snacks' or i.variety = 'All'
        or i.variety = public.normalize_guiltless_variety(entry->>'variety'))
      and (public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) = public.normalize_duplicate_claim(entry->>'copy')
        or 1 - (i.duplicate_embedding operator(public.<=>) (entry->'embedding')::text::public.vector(768)) >= 0.75)
    order by exact desc, channels_approved desc, (i.status = 'approved') desc,
      similarity desc, i.id limit 1;
    if found then
      result := result || jsonb_build_array(jsonb_build_object('index', idx,
        'kind', case when matched.exact and matched.status = 'approved' and not matched.channels_approved then 'channel_approval'
          when matched.exact then 'exact' else 'similar' end,
        'id', matched.id, 'copy', matched.copy, 'status', matched.status));
    else
      result := result || jsonb_build_array(jsonb_build_object('index', idx, 'kind', 'new'));
    end if;
    idx := idx + 1;
  end loop;
  return result;
end $$;

create or replace function public.submit_review_package_deduplicated(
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
  v_item public.claim_items%rowtype;
  v_a integer := 0;
  v_c integer := 0;
  v_channel_count integer := 0;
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
  -- Derive channels from the verified package payload, never per-item client hints.
  select jsonb_agg(value || jsonb_build_object('channels', to_jsonb(regexp_split_to_array(p_data->>'channel', '\s*,\s*'))) order by ord)
    into p_variations from jsonb_array_elements(p_variations) with ordinality as x(value, ord);
  v_actual := public.find_duplicate_review_claims(p_data->>'sku', p_variations);
  if v_actual <> p_expected then return jsonb_build_object('changed', true); end if;
  for v_entry, v_match in
    select v.value, m.value from jsonb_array_elements(p_variations) with ordinality v(value, ord)
      join jsonb_array_elements(v_actual) with ordinality m(value, ord) using (ord) order by v.ord
  loop
    v_normalized := public.normalize_duplicate_claim(v_entry->>'copy');
    if v_normalized = any(v_seen) then continue; end if;
    v_seen := array_append(v_seen, v_normalized);
    if v_match->>'kind' = 'exact' then
      update public.claim_items set watcher_emails = array_append(watcher_emails, v_email)
        where id = (v_match->>'id')::uuid and not v_email = any(watcher_emails);
      v_linked := v_linked || jsonb_build_array(v_match->>'id');
    else
      v_new := v_new || jsonb_build_array(v_entry || jsonb_build_object(
        'path', case when v_match->>'kind' = 'channel_approval' then 'C' else v_entry->>'path' end,
        'channel_approval_of', case when v_match->>'kind' = 'channel_approval' then v_match->>'id' else null end,
        'similar_to_claim_id', case when v_match->>'kind' = 'similar' then v_match->>'id' else null end));
    end if;
  end loop;
  if jsonb_array_length(v_new) > 0 then
    v_package := public.create_review_package(p_request_id, p_data, v_new);
    for v_entry in select value from jsonb_array_elements(v_new) loop
      if v_entry->>'path' = 'A' then v_a := v_a + 1; v_code := 'A' || v_a;
      else v_c := v_c + 1; v_code := 'C' || v_c; end if;
      update public.claim_items set similar_to_claim_id = (v_entry->>'similar_to_claim_id')::uuid,
        channel_approval_of = (v_entry->>'channel_approval_of')::uuid,
        duplicate_embedding = (v_entry->'embedding')::text::public.vector(768),
        duplicate_embedding_copy = v_entry->>'copy',
        status = case when v_entry->>'channel_approval_of' is not null then 'compliance_review' else 'draft' end
        where package_id = v_package and item_code like '%-' || v_code returning * into v_item;
      if not found then raise exception 'Created claim could not be indexed'; end if;
      if v_item.channel_approval_of is not null then
        v_channel_count := v_channel_count + 1;
        insert into public.claim_stage_logs(claim_item_id, from_status, to_status, duration_seconds)
          values (v_item.id, 'draft', 'compliance_review', 0);
      end if;
    end loop;
  end if;
  v_result := jsonb_build_object('package_id', v_package, 'linked', v_linked, 'channel_approval_count', v_channel_count);
  insert into public.review_submission_receipts(request_id, submitter_email, fingerprint, result)
    values (p_request_id, v_email, v_fingerprint, v_result);
  return v_result;
end $$;

create function public.save_approved_claim_channels()
returns trigger language plpgsql set search_path = '' as $$
declare
  channels text[];
  approved_copy text;
begin
  if new.status = 'approved' and old.status <> 'approved' then
    select regexp_split_to_array(p.channel, '\s*,\s*') into channels
      from public.review_packages p where p.id = new.package_id;
    new.approved_channels := channels;
    if new.channel_approval_of is not null then
      select coalesce((select nullif(trim(r.revised_copy), '') from public.claim_reviews r
        where r.claim_item_id = new.id and r.decision = 'approved'
        order by r.created_at desc, r.id desc limit 1), new.proposed_copy) into approved_copy;
      update public.claim_items i set approved_channels = array(
        select distinct c from unnest(coalesce(i.approved_channels, '{}') || channels) c order by c)
        where i.id = new.channel_approval_of and i.status = 'approved'
          and public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) =
            public.normalize_duplicate_claim(approved_copy);
    end if;
  end if;
  return new;
end $$;
create trigger claim_items_approved_channels before update of status on public.claim_items
  for each row execute function public.save_approved_claim_channels();
revoke all on function public.save_approved_claim_channels() from public, anon, authenticated;

create function public.check_channel_review_wording()
returns trigger language plpgsql set search_path = '' as $$
begin
  if nullif(trim(new.revised_copy), '') is not null and exists (
    select 1 from public.claim_items i where i.id = new.claim_item_id and i.channel_approval_of is not null
      and public.normalize_duplicate_claim(new.revised_copy) <> public.normalize_duplicate_claim(i.proposed_copy)
  ) then
    raise exception 'Channel-only review must keep approved wording unchanged; submit revised wording as a new claim';
  end if;
  return new;
end $$;
create trigger claim_reviews_channel_wording before insert or update on public.claim_reviews
  for each row execute function public.check_channel_review_wording();
revoke all on function public.check_channel_review_wording() from public, anon, authenticated;
notify pgrst, 'reload schema';
