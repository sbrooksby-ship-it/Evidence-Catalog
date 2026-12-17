\set ON_ERROR_STOP on
\ir legacy-approved-claims.sql
\ir ../supabase/migrations/20261214270000_multi_channel.sql
\ir ../supabase/migrations/20261218130000_claim_channel_approval.sql

do $$
declare
  vector real[] := array_fill(0::real, array[768]);
  variations jsonb;
  expected jsonb;
  result jsonb;
  data jsonb;
  original_id uuid;
  channel_item public.claim_items%rowtype;
  source_kind text;
  new_vector real[] := array_fill(0::real, array[768]);
  request_id uuid;
  replay jsonb;
begin
  vector[1] := 1;
  new_vector[2] := 1;
  select id into strict original_id from public.claim_items where proposed_copy = 'Legacy approved wording';
  foreach source_kind in array array['legacy_approved', 'pipeline'] loop
    update public.claim_items set source = source_kind, approved_channels = array['Web'], watcher_emails = '{}'
      where id = original_id;
    if not exists (select 1 from public.lookup_approved_claim_channels('Fruits', array['legacy approved wording.'], array['Packaging'], null)
      where id = original_id and approved_channels = array['Web']) then
      raise exception 'Exact claim channel notice metadata is unavailable';
    end if;
    variations := jsonb_build_array(jsonb_build_object('path', 'A', 'copy', 'legacy approved wording.',
      'embedding', to_jsonb(vector), 'channels', jsonb_build_array('Web')));
    if public.find_duplicate_review_claims('Fruits', variations)->0->>'kind' <> 'exact' then
      raise exception 'Approved channel must link for %', source_kind;
    end if;
    variations := jsonb_set(variations, '{0,channels}', '["Web","Packaging"]');
    expected := public.find_duplicate_review_claims('Fruits', variations);
    if expected->0->>'kind' <> 'channel_approval' then raise exception 'Missing channel approval not identified'; end if;
    data := jsonb_build_object('source_submission_id', gen_random_uuid(), 'sku', 'Fruits',
      'original_marketing_input', '', 'submitter_name', 'Test', 'submitter_email', 'channel@example.test',
      'department', 'Marketing', 'channel', 'Web, Packaging', 'dossier_snapshot', '{}'::jsonb);
    result := public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, expected);
    if result->>'channel_approval_count' <> '1' or jsonb_array_length(result->'linked') <> 0 then
      raise exception 'Channel request linked to original';
    end if;
    select * into strict channel_item from public.claim_items where package_id = (result->>'package_id')::uuid;
    if channel_item.path_type <> 'Path C' or channel_item.status <> 'compliance_review'
      or channel_item.assigned_team <> 'Compliance' or channel_item.channel_approval_of <> original_id
      or channel_item.similar_to_claim_id is not null then
      raise exception 'Channel request did not go straight to Compliance on Path C';
    end if;
    if exists (select 1 from public.claim_items where id = original_id and 'channel@example.test' = any(watcher_emails)) then
      raise exception 'Channel request granted dossier access';
    end if;
    if not exists (select 1 from public.claim_stage_logs where claim_item_id = channel_item.id and to_status = 'compliance_review') then
      raise exception 'Channel routing was not logged';
    end if;
    begin
      insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, revised_copy, source)
        values (gen_random_uuid(), channel_item.id, 'Compliance', 'admin@example.test', 'approved',
          channel_item.proposed_copy, 'An entirely different benefit', 'portal');
      raise exception 'Channel-only reviewer rewrote the claim';
    exception when raise_exception then
      if sqlerrm = 'Channel-only reviewer rewrote the claim' then raise; end if;
    end;
    insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, source)
      values (gen_random_uuid(), channel_item.id, 'Compliance', 'admin@example.test', 'approved', channel_item.proposed_copy, 'portal');
    update public.claim_items set status = 'approved' where id = channel_item.id;
    if not exists (select 1 from public.claim_items where id = original_id and approved_channels @> array['Web', 'Packaging']) then
      raise exception 'Final channel approval was not recorded on the original claim';
    end if;
    update public.claim_items set status = 'rejected' where id = channel_item.id;
    update public.claim_items set approved_channels = null where id = original_id;
    if public.find_duplicate_review_claims('Fruits', variations)->0->>'kind' <> 'channel_approval' then
      raise exception 'Unknown channels must require channel approval';
    end if;
  end loop;
  -- A stale channel approval cannot slip through the transaction recheck.
  update public.claim_items set approved_channels = array['Web', 'Packaging'] where id = original_id;
  expected := public.find_duplicate_review_claims('Fruits', variations);
  update public.claim_items set approved_channels = array['Web'] where id = original_id;
  if public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, expected) <> '{"changed":true}'::jsonb then
    raise exception 'Stale channels bypassed atomic checking';
  end if;
  -- Per-item channel hints cannot override the package channels.
  variations := jsonb_set(variations, '{0,channels}', '["Web"]');
  expected := public.find_duplicate_review_claims('Fruits', variations);
  if public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, expected) <> '{"changed":true}'::jsonb then
    raise exception 'Item hints bypassed requested package channels';
  end if;
  variations := jsonb_set(variations, '{0,channels}', '["Web","Packaging"]') || jsonb_build_array(
    jsonb_build_object('path', 'A', 'copy', 'Brand new wording', 'embedding', to_jsonb(new_vector), 'channels', '["Web","Packaging"]'::jsonb));
  data := jsonb_set(data, '{source_submission_id}', to_jsonb(gen_random_uuid()));
  expected := public.find_duplicate_review_claims('Fruits', variations);
  request_id := gen_random_uuid();
  result := public.submit_review_package_deduplicated(request_id, data, variations, expected);
  replay := public.submit_review_package_deduplicated(request_id, data, variations, expected);
  if result <> replay or public.replay_review_submission(request_id, data, variations) <> result then
    raise exception 'Channel approval retries were not idempotent';
  end if;
  if (select count(*) from public.claim_items where package_id = (result->>'package_id')::uuid) <> 2
    or not exists (select 1 from public.claim_items where package_id = (result->>'package_id')::uuid
      and proposed_copy = 'Brand new wording' and status = 'draft' and path_type = 'Path A')
    or not exists (select 1 from public.claim_items where package_id = (result->>'package_id')::uuid
      and status = 'compliance_review' and path_type = 'Path C') then
    raise exception 'Mixed cart changed new-claim routing';
  end if;
  update public.claim_items set approved_channels = array['Web', 'Packaging'] where id = original_id;
  variations := jsonb_build_array(variations->0);
  expected := public.find_duplicate_review_claims('Fruits', variations);
  result := public.submit_review_package_deduplicated(gen_random_uuid(), data, variations, expected);
  if result->>'package_id' is not null or result->'linked'->>0 <> original_id::text then
    raise exception 'Approved channels did not link directly without a ticket';
  end if;
end $$;
