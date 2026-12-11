-- Run against an isolated database after applying the pipeline migration.
begin;
insert into public.review_team_memberships(email, team) values
  ('marketing@example.test', 'Marketing'), ('rd@example.test', 'R&D'), ('compliance@example.test', 'Compliance');

do $$
declare
  pkg uuid;
  repeated uuid;
  a public.claim_items%rowtype;
  c public.claim_items%rowtype;
  review uuid;
  old_stage timestamptz;
  old_token uuid;
  embedding public.vector(768) := ('[' || array_to_string(array_fill(1, array[768]), ',') || ']')::public.vector;
  req uuid := gen_random_uuid();
  data jsonb := jsonb_build_object('source_submission_id', gen_random_uuid(), 'sku', 'Fruits',
    'original_marketing_input', 'Digestive health', 'submitter_name', 'Test', 'submitter_email', 'marketing@example.test',
    'department', 'Marketing', 'channel', 'Web', 'dossier_snapshot', '{}'::jsonb);
  variations jsonb := '[{"path":"A","copy":"Supports digestion"},{"path":"C","copy":"Fruit-powder supplements for a daily routine"},{"path":"A","copy":"Supports gut health"}]';
begin
  pkg := public.create_review_package(req, data, variations);
  repeated := public.create_review_package(req, data, variations);
  if pkg <> repeated or (select count(*) from public.claim_items where package_id = pkg) <> 3 then
    raise exception 'package replay or independent item creation failed';
  end if;
  if exists (select 1 from public.claim_items where package_id = pkg and
    ((path_type = 'Path A' and (assigned_team <> 'R&D' or status <> 'rd_review')) or
     (path_type = 'Path C' and (assigned_team <> 'Compliance' or status <> 'compliance_review')))) then
    raise exception 'incorrect routing';
  end if;
  if (select count(*) from public.claim_review_sync_jobs(10)) <> 1
    or (select count(*) from public.claim_review_sync_jobs(10)) <> 0 then
    raise exception 'sheet jobs were not serialized';
  end if;
  update public.review_sync_outbox set lease_until = null where package_id = pkg;
  begin
    perform public.create_review_package(req, jsonb_set(data, '{sku}', '"Veggies"'), variations);
    raise exception 'changed package replay accepted';
  exception when no_data_found then null; end;
  select * into strict a from public.claim_items where package_id = pkg and item_code like '%A1';
  select * into strict c from public.claim_items where package_id = pkg and path_type = 'Path C';
  begin
    perform public.record_claim_review(a.id, gen_random_uuid(), 'Compliance', 'compliance@example.test',
      'approved', '', '', 'portal', a.stage_entered_at);
    raise exception 'wrong team accepted';
  exception when raise_exception then
    if sqlerrm = 'wrong team accepted' then raise; end if;
  end;
  old_stage := a.stage_entered_at;
  old_token := a.review_token;
  req := gen_random_uuid();
  review := public.record_claim_review(a.id, req, 'R&D', 'rd@example.test',
    'revisions_requested', 'Supports digestion with food', 'Check dose', 'portal', old_stage);
  if review <> public.record_claim_review(a.id, req, 'R&D', 'rd@example.test',
    'revisions_requested', 'Supports digestion with food', 'Check dose', 'portal', old_stage) then
    raise exception 'decision replay failed';
  end if;
  if not exists (select 1 from public.review_sync_outbox where claim_review_id = review and kind = 'decision_rag') then
    raise exception 'revision feedback was not queued for RAG';
  end if;
  insert into public.review_decision_vectors(claim_review_id, embedding) values (review, embedding);
  insert into public.review_graph_nodes(node_key, node_type, label) values
    ('claim-item:' || a.id, 'ClaimItem', a.item_code),
    ('review-package:' || pkg, 'Package', 'Test package'),
    ('review-sku:Fruits', 'SKU', 'Fruits'),
    ('review-decision:' || review, 'ReviewerDecision', 'revisions_requested');
  insert into public.review_graph_edges(source_key, target_key, relation_type) values
    ('claim-item:' || a.id, 'review-package:' || pkg, 'BELONGS_TO'),
    ('review-package:' || pkg, 'review-sku:Fruits', 'FOR_SKU'),
    ('review-sku:Fruits', 'review-decision:' || review, 'HAS_DECISION');
  if not exists (select 1 from public.match_review_decisions(embedding, 4)
    where item_code = a.item_code and decision = 'revisions_requested' and feedback_notes = 'Check dose') then
    raise exception 'revision decision was not retrieved through vector and graph';
  end if;
  select * into strict a from public.claim_items where id = a.id;
  perform public.resubmit_claim_item(a.id, gen_random_uuid(), 'marketing@example.test',
    'Supports normal digestion', 'Revised', a.stage_entered_at);
  select * into strict a from public.claim_items where id = a.id;
  if a.status <> 'rd_review' or a.review_token = old_token or a.stage_entered_at = old_stage then
    raise exception 'resubmission did not reset the stage and token';
  end if;
  begin
    perform public.record_claim_review(a.id, gen_random_uuid(), 'R&D', 'rd@example.test',
      'approved', '', '', 'portal', old_stage);
    raise exception 'stale stage accepted';
  exception when raise_exception then
    if sqlerrm = 'stale stage accepted' then raise; end if;
  end;
  perform public.record_claim_review(c.id, gen_random_uuid(), 'Compliance', 'compliance@example.test',
    'approved', '', '', 'portal', c.stage_entered_at);
  select * into strict c from public.claim_items where id = c.id;
  begin
    perform public.resubmit_claim_item(c.id, gen_random_uuid(), 'marketing@example.test', 'New copy', '', c.stage_entered_at);
    raise exception 'approved item was not locked';
  exception when raise_exception then
    if sqlerrm = 'approved item was not locked' then raise; end if;
  end;
  if exists (select 1 from public.claim_stage_logs where duration_seconds < 0) then raise exception 'negative duration'; end if;
  if has_table_privilege('authenticated', 'public.claim_items', 'select')
    or has_function_privilege('authenticated', 'public.claim_review_sync_jobs(integer)', 'execute') then
    raise exception 'browser role has direct access';
  end if;
end $$;
rollback;
