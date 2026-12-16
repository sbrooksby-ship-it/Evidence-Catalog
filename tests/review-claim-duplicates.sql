\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role;
\ir ../supabase/migrations/20261211190000_claim_review_pipeline.sql
\ir ../supabase/migrations/20261211210000_claim_pipeline_permissions.sql
\ir ../supabase/migrations/20261214240000_claim_draft_routing.sql
alter table public.review_packages add column catalog_import boolean not null default false;
alter table public.claim_items add column variety text;
\ir ../supabase/migrations/20261218110000_review_claim_duplicates.sql

do $$
declare
  original uuid;
  first_item uuid;
  review_item uuid;
  review_id uuid;
  vectors real[] := array_fill(0::real, array[768]);
  close_vectors real[] := array_fill(0::real, array[768]);
  unrelated_vectors real[] := array_fill(0::real, array[768]);
  threshold_vectors real[] := array_fill(0::real, array[768]);
  expected jsonb;
  variations jsonb;
  result jsonb;
  saved jsonb;
  data jsonb := jsonb_build_object('source_submission_id', gen_random_uuid(), 'sku', 'Fruits',
    'original_marketing_input', '', 'submitter_name', 'Test', 'submitter_email', 'other@example.test',
    'department', 'Marketing', 'channel', 'Web', 'dossier_snapshot', '{}'::jsonb);
  request_id uuid := gen_random_uuid();
begin
  vectors[1] := 1;
  close_vectors[1] := 0.8; close_vectors[2] := 0.6;
  unrelated_vectors[2] := 1;
  if public.normalize_duplicate_claim('Contains 20%') = public.normalize_duplicate_claim('Contains 20')
    or public.normalize_duplicate_claim('At least 1+') = public.normalize_duplicate_claim('At least 1') then
    raise exception 'Meaningful numeric symbols must not be stripped';
  end if;
  original := public.create_review_package(gen_random_uuid(),
    jsonb_set(jsonb_set(data, '{submitter_email}', '"owner@example.test"'), '{source_submission_id}', to_jsonb(gen_random_uuid())),
    '[{"path":"A","copy":"Supports digestion"},{"path":"A","copy":"Private sibling"}]');
  select id into first_item from public.claim_items where package_id = original and proposed_copy = 'Supports digestion';
  select id into review_item from public.claim_items where package_id = original and proposed_copy = 'Private sibling';
  update public.claim_items set status = 'rd_review', duplicate_embedding = vectors::public.vector,
    duplicate_embedding_copy = proposed_copy where id = first_item;
  if has_function_privilege('authenticated', 'public.find_duplicate_review_claims(text,jsonb)', 'execute')
    or has_table_privilege('authenticated', 'public.review_submission_receipts', 'select') then
    raise exception 'Duplicate matching internals must be service-only';
  end if;
  update public.claim_items set status = 'approved' where id = first_item;
  insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, revised_copy, source)
    values (gen_random_uuid(), first_item, 'R&D', 'rd@example.test', 'approved', 'Supports digestion', 'Supports normal digestion', 'portal')
    returning id into review_id;
  insert into public.review_decision_vectors(claim_review_id, embedding) values (review_id, vectors::public.vector);
  insert into public.review_graph_nodes(node_key, node_type, label) values
    ('claim-item:' || first_item, 'ClaimItem', 'Claim'),
    ('review-package:' || original, 'Package', 'Package'),
    ('review-sku:Fruits', 'SKU', 'Fruits'),
    ('review-decision:' || review_id, 'ReviewerDecision', 'Decision');
  insert into public.review_graph_edges(source_key, target_key, relation_type) values
    ('claim-item:' || first_item, 'review-package:' || original, 'BELONGS_TO'),
    ('review-package:' || original, 'review-sku:Fruits', 'FOR_SKU'),
    ('review-sku:Fruits', 'review-decision:' || review_id, 'HAS_DECISION');
  insert into public.review_team_memberships(email, team) values ('rd@example.test', 'R&D'), ('admin@example.test', 'Admin');
  if not exists (select 1 from public.missing_claim_duplicate_embeddings('Fruits') where id = first_item and copy = 'Supports normal digestion') then
    raise exception 'Changed approved wording was not reindexed';
  end if;
  if public.cache_claim_duplicate_embeddings(jsonb_build_array(
    jsonb_build_object('id', first_item, 'copy', 'stale', 'embedding', to_jsonb(vectors)))) <> 0 then
    raise exception 'Stale copy was indexed';
  end if;
  if public.cache_claim_duplicate_embeddings(jsonb_build_array(
    jsonb_build_object('id', first_item, 'copy', 'Supports normal digestion', 'embedding', to_jsonb(vectors)))) <> 1 then
    raise exception 'Approved copy could not be indexed';
  end if;
  if public.find_duplicate_review_claims('Fruits', jsonb_build_array(
    jsonb_build_object('path', 'A', 'copy', 'supports normal digestion.', 'embedding', to_jsonb(vectors))))->0->>'kind' <> 'exact' then
    raise exception 'Approved revision did not match exactly';
  end if;
  insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, revised_copy, source, created_at)
    values (gen_random_uuid(), first_item, 'Compliance', 'compliance@example.test', 'approved', 'Supports digestion', null, 'portal', now() + interval '1 second');
  if public.duplicate_claim_copy(first_item) <> 'Supports digestion' then
    raise exception 'An earlier suggested rewrite must not replace the final approved wording';
  end if;
  delete from public.claim_reviews where claim_item_id = first_item and reviewer_role = 'Compliance';
  update public.claim_items set status = 'rd_review', duplicate_embedding_copy = proposed_copy where id = first_item;
  if (select count(*) from public.match_private_review_decisions(vectors::public.vector, 4, 'Fruits', null, 'owner@example.test')) <> 1
    or (select count(*) from public.match_private_review_decisions(vectors::public.vector, 4, 'Fruits', null, 'rd@example.test')) <> 1
    or (select count(*) from public.match_private_review_decisions(vectors::public.vector, 4, 'Fruits', null, 'admin@example.test')) <> 1
    or (select count(*) from public.match_private_review_decisions(vectors::public.vector, 4, 'Fruits', null, 'other@example.test')) <> 0 then
    raise exception 'Historical decisions are not scoped to the owner, assigned reviewer, or admin';
  end if;

  variations := jsonb_build_array(
    jsonb_build_object('path', 'A', 'copy', '  SUPPORTS digestion!!! ', 'embedding', to_jsonb(vectors)),
    jsonb_build_object('path', 'A', 'copy', 'Supports digestive wellness', 'embedding', to_jsonb(close_vectors)),
    jsonb_build_object('path', 'C', 'copy', 'A distinct claim', 'embedding', to_jsonb(unrelated_vectors))
  );
  expected := public.find_duplicate_review_claims('Fruits', variations);
  if expected->0->>'kind' <> 'exact' or expected->1->>'kind' <> 'similar' or expected->2->>'kind' <> 'new' then
    raise exception 'Incorrect matching thresholds: %', expected;
  end if;
  if (public.find_duplicate_review_claims('Veggies', variations)->0->>'kind') <> 'new' then
    raise exception 'Matched the wrong product';
  end if;
  threshold_vectors[1] := 0.75; threshold_vectors[2] := sqrt(1 - 0.75 * 0.75);
  if public.find_duplicate_review_claims('Fruits', jsonb_build_array(
    jsonb_build_object('path', 'A', 'copy', 'Similar at threshold', 'embedding', to_jsonb(threshold_vectors))))->0->>'kind' <> 'similar' then
    raise exception '75 percent similarity must require acknowledgement';
  end if;
  threshold_vectors[1] := 0.749; threshold_vectors[2] := sqrt(1 - 0.749 * 0.749);
  if public.find_duplicate_review_claims('Fruits', jsonb_build_array(
    jsonb_build_object('path', 'A', 'copy', 'Below threshold', 'embedding', to_jsonb(threshold_vectors))))->0->>'kind' <> 'new' then
    raise exception 'Below-threshold similarity must not match';
  end if;
  threshold_vectors[1] := 0.99; threshold_vectors[2] := sqrt(1 - 0.99 * 0.99);
  if public.find_duplicate_review_claims('Fruits', jsonb_build_array(
    jsonb_build_object('path', 'A', 'copy', 'Different wording', 'embedding', to_jsonb(threshold_vectors))))->0->>'kind' <> 'similar' then
    raise exception 'High semantic similarity must not grant watcher access';
  end if;

  result := public.submit_review_package_deduplicated(request_id, data, variations, expected);
  if jsonb_array_length(result->'linked') <> 1 or (result->'linked'->>0)::uuid <> first_item then
    raise exception 'Exact match was not linked';
  end if;
  if not exists (select 1 from public.claim_items where id = first_item and watcher_emails = array['other@example.test']) then
    raise exception 'Watcher was not added';
  end if;
  if exists (select 1 from public.match_private_review_decisions(vectors::public.vector, 4, 'Fruits', null, 'other@example.test')) then
    raise exception 'Watcher can access private reviewer notes through historical search';
  end if;
  if exists (select 1 from public.claim_items where id = review_item and cardinality(watcher_emails) <> 0) then
    raise exception 'Watcher was added to sibling';
  end if;
  if (select count(*) from public.claim_items where package_id = (result->>'package_id')::uuid) <> 2 then
    raise exception 'Mixed submission created the wrong tickets';
  end if;
  if not exists (select 1 from public.claim_items where package_id = (result->>'package_id')::uuid
      and proposed_copy = 'Supports digestive wellness' and similar_to_claim_id = first_item and status = 'draft') then
    raise exception 'Similar claim reference was not saved on its own private ticket';
  end if;
  if not exists (select 1 from public.list_visible_claim_items('other@example.test', true, 501, 0) where id = first_item)
    or exists (select 1 from public.list_visible_claim_items('other@example.test', true, 501, 0) where id = review_item) then
    raise exception 'Watcher visibility is incorrect';
  end if;
  saved := public.submit_review_package_deduplicated(request_id, data, variations, expected);
  if result <> saved or public.replay_review_submission(request_id, data, variations) <> result then
    raise exception 'Submission replay failed';
  end if;
  begin
    perform public.replay_review_submission(request_id, jsonb_set(data, '{submitter_email}', '"stranger@example.test"'), variations);
    raise exception 'A different user replayed the submission';
  exception when raise_exception then
    if sqlerrm = 'A different user replayed the submission' then raise; end if;
  end;
  update public.claim_items set duplicate_embedding_copy = 'stale' where id = first_item;
  begin
    perform public.find_duplicate_review_claims('Fruits', variations);
    raise exception 'Stale embeddings were accepted';
  exception when raise_exception then
    if sqlerrm = 'Stale embeddings were accepted' then raise; end if;
  end;
  update public.claim_items set duplicate_embedding_copy = proposed_copy where id = first_item;
  update public.claim_items set status = 'revisions_requested' where id = first_item;
  saved := public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, expected);
  if saved <> '{"changed":true}'::jsonb then raise exception 'Stale matching result was accepted'; end if;
  data := jsonb_set(jsonb_set(data, '{sku}', '"Veggies"'), '{source_submission_id}', to_jsonb(gen_random_uuid()));
  variations := jsonb_build_array(
    jsonb_build_object('path', 'A', 'copy', 'Distinct wording', 'embedding', to_jsonb(vectors)),
    jsonb_build_object('path', 'A', 'copy', '  DISTINCT wording!!! ', 'embedding', to_jsonb(vectors)));
  expected := public.find_duplicate_review_claims('Veggies', variations);
  result := public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, expected);
  if (select count(*) from public.claim_items where package_id = (result->>'package_id')::uuid) <> 1 then
    raise exception 'Identical claims within a submission created duplicate tickets';
  end if;
end $$;
