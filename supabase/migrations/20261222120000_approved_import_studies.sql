-- Admin-approved import evidence is deliberately separate from the R&D approval pipeline.
create table public.approved_import_studies (
  id uuid primary key default gen_random_uuid(),
  claim_item_id uuid not null references public.claim_items(id) on delete cascade,
  citation text not null check (length(citation) <= 2000),
  kind text not null check (kind in ('citation', 'url', 'document')),
  study_text text,
  file_name text,
  file_mime_type text,
  file_bytes bytea,
  embedding public.vector(768) not null,
  created_at timestamptz not null default now(),
  check ((kind = 'citation' and study_text is null and file_bytes is null)
    or (kind = 'url' and length(study_text) between 100 and 50000 and file_bytes is null)
    or (kind = 'document' and length(study_text) between 40 and 50000 and file_bytes is not null
      and octet_length(file_bytes) between 1 and 2097152
      and file_mime_type in ('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')))
);
create index approved_import_studies_claim_idx on public.approved_import_studies (claim_item_id);
alter table public.approved_import_studies enable row level security;
revoke all on public.approved_import_studies from public, anon, authenticated;
grant select, insert, update, delete on public.approved_import_studies to service_role;

create or replace function public.import_legacy_approved_claims(p_email text, p_items jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  entry jsonb; study jsonb; outcome jsonb; item_id uuid;
  imported integer := 0; duplicates integer := 0;
begin
  if not exists (select 1 from public.review_team_memberships where email = lower(trim(p_email)) and team = 'Admin') then
    raise exception 'Only Admin users can import claims';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 500 then raise exception 'Invalid import'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('legacy approved claim import'));
  for entry in select value from jsonb_array_elements(p_items) loop
    if entry ? 'studies' and (jsonb_typeof(entry->'studies') <> 'array' or jsonb_array_length(entry->'studies') not between 1 and 8) then
      raise exception 'Invalid studies';
    end if;
    outcome := public.import_approved_claims(p_email, jsonb_build_array(entry));
    if (outcome->>'imported')::integer = 1 then
      select i.id into strict item_id from public.claim_items i
        join public.review_packages p on p.id = i.package_id
        where p.catalog_import and p.sku = entry->>'sku'
          and i.path_type = 'Path ' || (entry->>'path')
          and coalesce(i.variety, 'All') = coalesce(public.normalize_guiltless_variety(entry->>'variety'), 'All')
          and lower(regexp_replace(btrim(i.proposed_copy), '\s+', ' ', 'g')) = lower(entry->>'copy');
      update public.claim_items set source = 'legacy_approved', claim_type = nullif(entry->>'claim_type', ''),
        approved_date = nullif(entry->>'approved_date', '')::date, legacy_notes = nullif(entry->>'legacy_notes', ''),
        approved_channels = case when jsonb_typeof(entry->'approved_channels') = 'array'
          then array(select jsonb_array_elements_text(entry->'approved_channels')) else null end
        where id = item_id;
      for study in select value from jsonb_array_elements(coalesce(entry->'studies', '[]'::jsonb)) loop
        insert into public.approved_import_studies (claim_item_id, citation, kind, study_text, file_name, file_mime_type, file_bytes, embedding)
        values (item_id, study->>'citation', study->>'kind', study->>'text', study->>'file_name', study->>'file_mime_type',
          case when study->>'file_base64' is null then null else decode(study->>'file_base64', 'base64') end,
          (study->'embedding')::text::public.vector(768));
      end loop;
      imported := imported + 1;
    else
      if entry ?| array['studies', 'approved_channels', 'claim_type', 'approved_date', 'legacy_notes'] then
        raise exception 'IMPORT_METADATA_CONFLICT';
      end if;
      duplicates := duplicates + 1;
    end if;
  end loop;
  return jsonb_build_object('imported', imported, 'duplicates', duplicates);
end $$;

create function public.match_approved_import_studies(query_embedding public.vector(768), match_threshold double precision default 0.65, match_count integer default 3)
returns table (id uuid, citation text, kind text, study_text text, claim_copy text, similarity double precision)
language sql stable set search_path = '' as $$
  select s.id, s.citation, s.kind, s.study_text, i.proposed_copy,
    (1 - (s.embedding operator(public.<=>) query_embedding))::double precision
  from public.approved_import_studies s join public.claim_items i on i.id = s.claim_item_id
  where i.source = 'legacy_approved' and i.status = 'approved'
    and 1 - (s.embedding operator(public.<=>) query_embedding) >= match_threshold
  order by s.embedding operator(public.<=>) query_embedding, s.id
  limit least(greatest(match_count, 1), 3)
$$;

create function public.load_approved_import_studies(p_ids uuid[])
returns table (id uuid, study_text text, kind text)
language sql stable set search_path = '' as $$
  select s.id, s.study_text, s.kind from public.approved_import_studies s
  join public.claim_items i on i.id = s.claim_item_id
  where s.id = any(p_ids[1:24]) and s.study_text is not null
    and i.source = 'legacy_approved' and i.status = 'approved'
$$;
revoke all on function public.import_legacy_approved_claims(text, jsonb), public.match_approved_import_studies(public.vector, double precision, integer), public.load_approved_import_studies(uuid[]) from public, anon, authenticated;
grant execute on function public.import_legacy_approved_claims(text, jsonb), public.match_approved_import_studies(public.vector, double precision, integer), public.load_approved_import_studies(uuid[]) to service_role;
notify pgrst, 'reload schema';
