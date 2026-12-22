\set ON_ERROR_STOP on
\ir ../supabase/migrations/20261211190000_claim_review_pipeline.sql
\ir ../supabase/migrations/20261211210000_claim_pipeline_permissions.sql
\ir ../supabase/migrations/20261214240000_claim_draft_routing.sql
\ir ../supabase/migrations/20261215120000_claim_variety.sql
\ir ../supabase/migrations/20261215130000_import_approved_claims.sql
\ir ../supabase/migrations/20261218110000_review_claim_duplicates.sql
\ir ../supabase/migrations/20261218120000_legacy_approved_claims.sql
\ir ../supabase/migrations/20261222120000_approved_import_studies.sql

do $$
declare
  v real[] := array_fill(0::real, array[768]);
  e jsonb; doc jsonb; outcome jsonb; item uuid; match_count integer;
begin
  v[1] := 1;
  insert into public.review_team_memberships(email, team) values ('admin@example.test', 'Admin');
  doc := jsonb_build_object('citation', 'Test study', 'kind', 'document',
    'text', 'Forty participants were included in this controlled study.', 'file_name', 'study.pdf',
    'file_mime_type', 'application/pdf', 'file_base64', encode(convert_to('%PDF-test', 'utf8'), 'base64'), 'embedding', to_jsonb(v));
  e := jsonb_build_object('sku','Fruits', 'variety','All','path','C','copy','Private evidence claim',
    'embedding', to_jsonb(v), 'approved_channels', jsonb_build_array('Web'), 'studies', jsonb_build_array(doc));
  outcome := public.import_legacy_approved_claims('admin@example.test', jsonb_build_array(e));
  if outcome->>'imported' <> '1' then raise exception 'Import failed'; end if;
  select id into strict item from public.claim_items where proposed_copy = 'Private evidence claim';
  if not exists (select 1 from public.approved_import_studies where claim_item_id = item and file_bytes = convert_to('%PDF-test', 'utf8')) then
    raise exception 'Private evidence was not linked or stored';
  end if;
  if has_table_privilege('anon', 'public.approved_import_studies', 'select') or has_table_privilege('authenticated', 'public.approved_import_studies', 'select')
    or has_function_privilege('authenticated', 'public.match_approved_import_studies(public.vector,double precision,integer)', 'execute')
    or has_function_privilege('authenticated', 'public.load_approved_import_studies(uuid[])', 'execute') then
    raise exception 'Private evidence is accessible to browser roles';
  end if;
  select count(*) into match_count from public.match_approved_import_studies(v::public.vector, 0.65, 3) where claim_copy = 'Private evidence claim';
  if match_count <> 1 then raise exception 'Linked evidence not searchable'; end if;
  if not exists (select 1 from public.load_approved_import_studies(array[(select id from public.approved_import_studies where claim_item_id = item)])
    where study_text like 'Forty participants%') then raise exception 'Private evidence cannot be rehydrated'; end if;
  begin
    perform public.import_legacy_approved_claims('admin@example.test', jsonb_build_array(
      jsonb_build_object('sku','Fruits','variety','All','path','C','copy','Rollback test','embedding',to_jsonb(v)), e));
    raise exception 'Duplicate metadata was accepted';
  exception when others then
    if sqlerrm not like '%IMPORT_METADATA_CONFLICT%' then raise; end if;
  end;
  if exists (select 1 from public.claim_items where proposed_copy = 'Rollback test')
    or (select count(*) from public.approved_import_studies where claim_item_id = item) <> 1 then
    raise exception 'Conflict did not roll back whole import';
  end if;
  begin
    perform public.import_legacy_approved_claims('admin@example.test', jsonb_build_array(jsonb_set(e, '{copy}', '"Invalid doc"') || jsonb_build_object('studies', jsonb_build_array(doc || jsonb_build_object('file_base64', '%%%')))));
    raise exception 'Invalid document was accepted';
  exception when invalid_parameter_value then null;
  end;
  if exists (select 1 from public.claim_items where proposed_copy = 'Invalid doc') then raise exception 'File failure did not roll back claim'; end if;
  update public.claim_items set status = 'rejected' where id = item;
  if exists (select 1 from public.match_approved_import_studies(v::public.vector, 0.65, 3)) then raise exception 'Rejected claim evidence was returned'; end if;
  if exists (select 1 from public.load_approved_import_studies(array[(select id from public.approved_import_studies where claim_item_id = item)])) then
    raise exception 'Rejected claim evidence could be rehydrated';
  end if;
end $$;
