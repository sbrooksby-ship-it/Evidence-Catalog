\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role;
\ir ../supabase/migrations/20261211190000_claim_review_pipeline.sql
\ir ../supabase/migrations/20261211210000_claim_pipeline_permissions.sql
\ir ../supabase/migrations/20261214240000_claim_draft_routing.sql
\ir ../supabase/migrations/20261215120000_claim_variety.sql
\ir ../supabase/migrations/20261215130000_import_approved_claims.sql
\ir ../supabase/migrations/20261218110000_review_claim_duplicates.sql
\ir ../supabase/migrations/20261218120000_legacy_approved_claims.sql

do $$
declare
  vector real[] := array_fill(0::real, array[768]);
  close_vector real[] := array_fill(0::real, array[768]);
  low_vector real[] := array_fill(0::real, array[768]);
  result jsonb;
  item_id uuid;
  variations jsonb;
  data jsonb;
begin
  vector[1] := 1;
  close_vector[1] := 0.71; close_vector[2] := sqrt(1 - 0.71 * 0.71);
  low_vector[1] := 0.69; low_vector[2] := sqrt(1 - 0.69 * 0.69);
  insert into public.review_team_memberships(email, team) values ('admin@example.test', 'Admin');
  result := public.import_legacy_approved_claims('admin@example.test', jsonb_build_array(jsonb_build_object(
    'sku', 'Fruits', 'variety', 'All', 'path', 'A', 'copy', 'Legacy approved wording',
    'embedding', to_jsonb(vector), 'approved_date', '2025-01-02', 'claim_type', 'Wellness',
    'legacy_notes', 'Approved before launch', 'approved_channels', jsonb_build_array('Web'))));
  if result->>'imported' <> '1' then raise exception 'Legacy import failed: %', result; end if;
  select id into strict item_id from public.claim_items where proposed_copy = 'Legacy approved wording';
  if not exists (select 1 from public.claim_items where id = item_id and source = 'legacy_approved'
    and status = 'approved' and approved_channels = array['Web'] and approved_date = '2025-01-02'
    and legacy_notes = 'Approved before launch' and claim_type = 'Wellness') then raise exception 'Metadata not saved'; end if;
  if not exists (select 1 from public.list_visible_claim_items('other@example.test', false, 50, 0) where id = item_id)
    or exists (select 1 from public.list_visible_claim_items('other@example.test', true, 50, 0) where id = item_id) then
    raise exception 'Legacy approved visibility is incorrect';
  end if;
  update public.claim_items set duplicate_embedding = vector::public.vector, duplicate_embedding_copy = proposed_copy where id = item_id;
  variations := jsonb_build_array(jsonb_build_object('path', 'A', 'copy', 'legacy approved wording.',
    'embedding', to_jsonb(vector), 'channels', jsonb_build_array('Web')));
  result := public.find_duplicate_review_claims('Fruits', variations);
  if result->0->>'kind' <> 'exact' then raise exception 'Approved channel should match exactly'; end if;
  data := jsonb_build_object('source_submission_id', gen_random_uuid(), 'sku', 'Fruits',
    'original_marketing_input', '', 'submitter_name', 'Test', 'submitter_email', 'other@example.test',
    'department', 'Marketing', 'channel', 'Web', 'dossier_snapshot', '{}'::jsonb);
  update public.claim_items set approved_channels = array['Social'] where id = item_id;
  if public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, result) <> '{"changed":true}'::jsonb then
    raise exception 'Changed channel approval was not rechecked atomically';
  end if;
  update public.claim_items set approved_channels = array['Web'] where id = item_id;
  result := public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, result);
  if result->'linked'->>0 <> item_id::text or result->>'package_id' is not null then
    raise exception 'Legacy exact match created a new review';
  end if;
  variations := jsonb_set(variations, '{0,channels}', '["Packaging"]');
  result := public.find_duplicate_review_claims('Fruits', variations);
  if result->0->>'kind' <> 'new' then raise exception 'Unapproved channel matched legacy approval'; end if;
  data := jsonb_set(data, '{channel}', '"Packaging"');
  result := public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, result);
  if result->>'package_id' is null or not exists (select 1 from public.claim_items where package_id = (result->>'package_id')::uuid and status = 'draft') then
    raise exception 'Unapproved channel did not create its own private review';
  end if;
  update public.claim_items set approved_channels = null where id = item_id;
  variations := jsonb_set(variations, '{0,channels}', '["Web"]');
  if public.find_duplicate_review_claims('Fruits', variations)->0->>'kind' <> 'new' then
    raise exception 'Unknown channel was treated as approved';
  end if;
  if not exists (select 1 from public.match_approved_claim_options('Fruits', 'different creative wording', close_vector::public.vector, null) where id = item_id)
    or exists (select 1 from public.match_approved_claim_options('Fruits', 'legacy approved wording.', vector::public.vector, null) where id = item_id)
    or exists (select 1 from public.match_approved_claim_options('Fruits', 'different creative wording', low_vector::public.vector, null) where id = item_id)
    or exists (select 1 from public.match_approved_claim_options('Veggies', 'different wording', vector::public.vector, null) where id = item_id) then
    raise exception 'Approved option similarity or identity filtering is incorrect';
  end if;
  perform public.import_legacy_approved_claims('admin@example.test', jsonb_build_array(jsonb_build_object(
    'sku', 'Guiltless Snacks', 'variety', 'Bananas', 'path', 'C', 'copy', 'Freeze dried fruit',
    'embedding', to_jsonb(vector), 'approved_channels', jsonb_build_array('Web'))));
  update public.claim_items set duplicate_embedding = vector::public.vector, duplicate_embedding_copy = proposed_copy
    where proposed_copy = 'Freeze dried fruit';
  variations := jsonb_build_array(jsonb_build_object('path', 'C', 'copy', 'Freeze dried fruit',
    'embedding', to_jsonb(vector), 'channels', jsonb_build_array('Web'), 'variety', 'Apples'));
  if public.find_duplicate_review_claims('Guiltless Snacks', variations)->0->>'kind' <> 'new' then
    raise exception 'A different variety matched a legacy approval';
  end if;
  variations := jsonb_set(variations, '{0,variety}', '"Bananas"');
  if public.find_duplicate_review_claims('Guiltless Snacks', variations)->0->>'kind' <> 'exact' then
    raise exception 'The same variety did not match its legacy approval';
  end if;
end $$;
