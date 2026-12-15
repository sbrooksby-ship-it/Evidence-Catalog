-- Admin bulk import of approved reference claims into the Claim Catalog and its RAG index.
alter table public.claim_reviews drop constraint claim_reviews_source_check;
alter table public.claim_reviews add constraint claim_reviews_source_check check (source in ('portal', 'sheet', 'import'));

-- Imported reference claims feed RAG only; they never appear on the review board.
alter table public.review_packages add column catalog_import boolean not null default false;

create or replace function public.list_visible_claim_items(p_email text, p_mine boolean, p_limit integer, p_offset integer)
returns setof public.claim_items language sql stable set search_path = '' as $$
  select i.* from public.claim_items i
  join public.review_packages p on p.id = i.package_id
  where not p.catalog_import and (p.submitter_email = lower(trim(p_email))
    or (not p_mine and exists (
      select 1 from public.review_team_memberships m
      where m.email = lower(trim(p_email)) and (m.team = 'Admin' or (m.team = i.assigned_team and i.status <> 'draft'))
    )))
  order by i.created_at desc, i.id desc
  limit least(greatest(p_limit, 1), 501) offset greatest(p_offset, 0);
$$;

create function public.import_approved_claims(p_email text, p_items jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_entry jsonb;
  v_sku text;
  v_variety text;
  v_path text;
  v_copy text;
  v_team text;
  v_package uuid;
  v_number bigint;
  v_item uuid;
  v_review uuid;
  v_index integer := 0;
  v_imported integer := 0;
  v_duplicates integer := 0;
  v_current_sku text;
  v_code text;
begin
  if not exists (select 1 from public.review_team_memberships where email = lower(p_email) and team = 'Admin') then
    raise exception 'Only Admin users can import claims';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Invalid import';
  end if;
  for v_entry in select value from jsonb_array_elements(p_items) order by value->>'sku' loop
    v_sku := v_entry->>'sku';
    v_path := v_entry->>'path';
    v_copy := regexp_replace(btrim(v_entry->>'copy'), '\s+', ' ', 'g');
    if v_sku not in ('Guiltless Snacks', 'Fruits & Veggies', 'Fiber & Spice', 'Whole Health System', 'Fruits', 'Veggies') or v_path not in ('A', 'C')
      or length(v_copy) not between 1 and 500 then
      raise exception 'Invalid claim in import';
    end if;
    v_variety := case when v_sku = 'Guiltless Snacks' then public.normalize_guiltless_variety(v_entry->>'variety') else null end;
    if exists (
      select 1 from public.claim_items i join public.review_packages p on p.id = i.package_id
      where p.sku = v_sku and i.path_type = 'Path ' || v_path and i.status <> 'rejected'
        and coalesce(i.variety, 'All') = coalesce(v_variety, 'All')
        and lower(regexp_replace(btrim(i.proposed_copy), '\s+', ' ', 'g')) = lower(v_copy)
    ) then
      v_duplicates := v_duplicates + 1;
      continue;
    end if;
    if v_current_sku is distinct from v_sku then
      v_number := nextval('public.review_package_number_seq');
      insert into public.review_packages(request_id, request_fingerprint, package_code, source_submission_id, sku, original_marketing_input,
        dossier_snapshot, submitter_name, submitter_email, department, channel, catalog_import)
      values (gen_random_uuid(), md5(gen_random_uuid()::text), 'PKG-' || v_number, gen_random_uuid(), v_sku, 'Admin catalog import',
        '{}'::jsonb, 'Catalog import', lower(p_email), 'Admin', 'Web', true)
      returning id into v_package;
      v_current_sku := v_sku;
      v_index := 0;
    end if;
    v_index := v_index + 1;
    v_team := case when v_path = 'A' then 'R&D' else 'Compliance' end;
    v_code := 'CLM-' || v_number || '-' || v_path || v_index;
    insert into public.claim_items(package_id, item_code, path_type, assigned_team, proposed_copy, status, variety)
      values (v_package, v_code, 'Path ' || v_path, v_team, v_copy, 'approved', v_variety)
      returning id into v_item;
    insert into public.claim_reviews(request_id, claim_item_id, reviewer_role, reviewer_email, decision, proposed_copy, source)
      values (gen_random_uuid(), v_item, v_team, lower(p_email), 'approved', v_copy, 'import')
      returning id into v_review;
    insert into public.review_decision_vectors(claim_review_id, embedding)
      values (v_review, (v_entry->>'embedding')::public.vector(768));
    insert into public.review_graph_nodes(node_key, node_type, label, properties) values
      ('claim-item:' || v_item, 'ClaimItem', v_code, jsonb_build_object('path', 'Path ' || v_path, 'team', v_team)),
      ('review-package:' || v_package, 'Package', 'PKG-' || v_number, '{}'::jsonb),
      ('review-sku:' || v_sku, 'SKU', v_sku, '{}'::jsonb),
      ('review-decision:' || v_review, 'ReviewerDecision', 'approved', jsonb_build_object('claim_review_id', v_review))
      on conflict (node_key) do nothing;
    insert into public.review_graph_edges(source_key, target_key, relation_type) values
      ('claim-item:' || v_item, 'review-package:' || v_package, 'BELONGS_TO'),
      ('review-package:' || v_package, 'review-sku:' || v_sku, 'FOR_SKU'),
      ('review-sku:' || v_sku, 'review-decision:' || v_review, 'HAS_DECISION'),
      ('claim-item:' || v_item, 'review-decision:' || v_review, 'HAS_DECISION')
      on conflict do nothing;
    v_imported := v_imported + 1;
  end loop;
  return jsonb_build_object('imported', v_imported, 'duplicates', v_duplicates);
end;
$$;

revoke all on function public.import_approved_claims(text, jsonb) from public, anon, authenticated;
grant execute on function public.import_approved_claims(text, jsonb) to service_role;

notify pgrst, 'reload schema';
