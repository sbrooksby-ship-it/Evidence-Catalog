-- Ensures the helper exists even if the variety migration was not applied to this database.
create or replace function public.normalize_guiltless_variety(p_variety text) returns text language sql immutable set search_path = '' as $$
  select case lower(trim(coalesce(p_variety, '')))
    when '' then 'All' when 'all' then 'All'
    when 'mangos' then 'Mango' when 'mangoes' then 'Mango' when 'mango' then 'Mango'
    when 'pineapples' then 'Pineapple' when 'pineapple' then 'Pineapple'
    when 'mixed berries' then 'Mixed Berry' when 'mixed berry' then 'Mixed Berry'
    when 'apple' then 'Apples' when 'apples' then 'Apples'
    when 'banana' then 'Bananas' when 'bananas' then 'Bananas'
    when 'strawberry' then 'Strawberries' when 'strawberries' then 'Strawberries'
    when 'peach' then 'Peaches' when 'peaches' then 'Peaches'
    else initcap(trim(p_variety)) end;
$$;

alter table public.claim_items
  add column source text not null default 'pipeline' check (source in ('pipeline', 'legacy_approved')),
  add column legacy_notes text,
  add column approved_channels text[],
  add column claim_type text,
  add column approved_date date;

update public.claim_items i set source = 'legacy_approved'
from public.review_packages p where p.id = i.package_id and p.catalog_import;

create or replace function public.list_visible_claim_items(p_email text, p_mine boolean, p_limit integer, p_offset integer)
returns setof public.claim_items language sql stable set search_path = '' as $$
  select i.* from public.claim_items i join public.review_packages p on p.id = i.package_id
  where (not p.catalog_import or lower(trim(p_email)) = any(i.watcher_emails)
      or (not p_mine and i.source = 'legacy_approved' and i.status = 'approved'))
    and (lower(trim(p.submitter_email)) = lower(trim(p_email))
      or lower(trim(p_email)) = any(i.watcher_emails)
      or (not p_mine and i.source = 'legacy_approved' and i.status = 'approved')
      or (not p_mine and exists (
        select 1 from public.review_team_memberships m where m.email = lower(trim(p_email))
          and (m.team = 'Admin' or (m.team = i.assigned_team and
            ((i.status = 'rd_review' and m.team = 'R&D') or (i.status = 'compliance_review' and m.team = 'Compliance')
              or (i.status = 'ia_review' and m.team = 'IA')))))))
  order by i.created_at desc, i.id desc limit least(greatest(p_limit, 1), 501) offset greatest(p_offset, 0)
$$;

create function public.import_legacy_approved_claims(p_email text, p_items jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  entry jsonb;
  outcome jsonb;
  imported integer := 0;
  duplicates integer := 0;
  item_id uuid;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Invalid import';
  end if;
  for entry in select value from jsonb_array_elements(p_items) loop
    outcome := public.import_approved_claims(p_email, jsonb_build_array(entry));
    if (outcome->>'imported')::integer = 1 then
      select i.id into strict item_id from public.claim_items i
        join public.review_packages p on p.id = i.package_id
        where p.catalog_import and p.sku = entry->>'sku'
          and i.path_type = 'Path ' || (entry->>'path')
          and coalesce(i.variety, 'All') = coalesce(public.normalize_guiltless_variety(entry->>'variety'), 'All')
          and lower(regexp_replace(btrim(i.proposed_copy), '\s+', ' ', 'g')) = lower(entry->>'copy');
      update public.claim_items set source = 'legacy_approved',
        claim_type = nullif(entry->>'claim_type', ''),
        approved_date = nullif(entry->>'approved_date', '')::date,
        legacy_notes = nullif(entry->>'legacy_notes', ''),
        approved_channels = case when jsonb_typeof(entry->'approved_channels') = 'array'
          then array(select jsonb_array_elements_text(entry->'approved_channels')) else null end
        where id = item_id;
      imported := imported + 1;
    else
      duplicates := duplicates + 1;
    end if;
  end loop;
  return jsonb_build_object('imported', imported, 'duplicates', duplicates);
end $$;

create or replace function public.find_duplicate_review_claims(p_sku text, p_variations jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  entry jsonb;
  idx integer := 0;
  match record;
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
      1 - (i.duplicate_embedding operator(public.<=>) (entry->'embedding')::text::public.vector(768)) as similarity
    into match
    from public.claim_items i join public.review_packages p on p.id = i.package_id
    where p.sku = p_sku and i.status in ('rd_review', 'compliance_review', 'ia_review', 'approved')
      and (i.source <> 'legacy_approved' or p.sku <> 'Guiltless Snacks'
        or i.variety = 'All' or i.variety = public.normalize_guiltless_variety(entry->>'variety'))
      and not (i.source = 'legacy_approved' and i.status = 'approved'
        and public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) = public.normalize_duplicate_claim(entry->>'copy')
        and (i.approved_channels is null or cardinality(i.approved_channels) = 0
          or case when jsonb_typeof(entry->'channels') = 'array'
            then jsonb_array_length(entry->'channels') = 0
              or exists (select 1 from jsonb_array_elements_text(entry->'channels') c where not (c = any(i.approved_channels)))
            else true end))
      and (public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) = public.normalize_duplicate_claim(entry->>'copy')
        or 1 - (i.duplicate_embedding operator(public.<=>) (entry->'embedding')::text::public.vector(768)) >= 0.75)
    order by exact desc, similarity desc, i.id limit 1;
    if found then
      result := result || jsonb_build_array(jsonb_build_object('index', idx,
        'kind', case when match.exact then 'exact' else 'similar' end,
        'id', match.id, 'copy', match.copy, 'status', match.status));
    else
      result := result || jsonb_build_array(jsonb_build_object('index', idx, 'kind', 'new'));
    end if;
    idx := idx + 1;
  end loop;
  return result;
end $$;

create function public.match_approved_claim_options(p_sku text, p_copy text, p_embedding public.vector(768), p_variety text)
returns table (id uuid, copy text, path_type text, source text, approved_channels text[])
language sql stable set search_path = '' as $$
  select i.id, public.duplicate_claim_copy(i.id), i.path_type, i.source, i.approved_channels
  from public.claim_items i join public.review_packages p on p.id = i.package_id
  where p.sku = p_sku and i.status = 'approved'
    and (p.sku <> 'Guiltless Snacks' or i.variety = 'All' or i.variety = public.normalize_guiltless_variety(p_variety))
    and i.duplicate_embedding_copy = public.duplicate_claim_copy(i.id)
    and public.normalize_duplicate_claim(public.duplicate_claim_copy(i.id)) <> public.normalize_duplicate_claim(p_copy)
    and 1 - (i.duplicate_embedding operator(public.<=>) p_embedding) >= 0.70
  order by i.duplicate_embedding operator(public.<=>) p_embedding, i.id limit 2
$$;

revoke all on function public.import_legacy_approved_claims(text, jsonb),
  public.match_approved_claim_options(text, text, public.vector, text) from public, anon, authenticated;
grant execute on function public.import_legacy_approved_claims(text, jsonb),
  public.match_approved_claim_options(text, text, public.vector, text) to service_role;
notify pgrst, 'reload schema';
