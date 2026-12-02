begin;

do $$
begin
  if has_table_privilege('anon', 'public.prototype_graph_nodes', 'SELECT')
    or has_function_privilege('authenticated', 'public.prototype_review_graph_item(uuid,text,uuid,text,text)', 'EXECUTE') then
    raise exception 'prototype database privileges are exposed';
  end if;
end;
$$;

set local role service_role;

select public.prototype_create_graph(
  '[
    {"id":"00000000-0000-0000-0000-000000000001","run_id":"10000000-0000-0000-0000-000000000000","node_type":"MarketingClaim","label":"Claim","properties":{}},
    {"id":"00000000-0000-0000-0000-000000000002","run_id":"10000000-0000-0000-0000-000000000000","node_type":"Outcome","label":"Outcome","properties":{}},
    {"id":"00000000-0000-0000-0000-000000000003","run_id":"10000000-0000-0000-0000-000000000000","node_type":"Study","label":"Study","properties":{}},
    {"id":"00000000-0000-0000-0000-000000000004","run_id":"10000000-0000-0000-0000-000000000000","node_type":"Ingredient","label":"Ingredient","properties":{}},
    {"id":"00000000-0000-0000-0000-000000000005","run_id":"10000000-0000-0000-0000-000000000000","node_type":"Product","label":"Product","properties":{}},
    {"id":"00000000-0000-0000-0000-000000000006","run_id":"10000000-0000-0000-0000-000000000000","node_type":"Ingredient","label":"Second ingredient","properties":{}}
  ]'::jsonb,
  '[
    {"id":"20000000-0000-0000-0000-000000000001","run_id":"10000000-0000-0000-0000-000000000000","source_id":"00000000-0000-0000-0000-000000000001","target_id":"00000000-0000-0000-0000-000000000002","relation_type":"ASSERTS_OUTCOME","properties":{}},
    {"id":"20000000-0000-0000-0000-000000000002","run_id":"10000000-0000-0000-0000-000000000000","source_id":"00000000-0000-0000-0000-000000000003","target_id":"00000000-0000-0000-0000-000000000002","relation_type":"MEASURED_OUTCOME","properties":{}},
    {"id":"20000000-0000-0000-0000-000000000003","run_id":"10000000-0000-0000-0000-000000000000","source_id":"00000000-0000-0000-0000-000000000003","target_id":"00000000-0000-0000-0000-000000000004","relation_type":"TESTED_INGREDIENT","properties":{}},
    {"id":"20000000-0000-0000-0000-000000000004","run_id":"10000000-0000-0000-0000-000000000000","source_id":"00000000-0000-0000-0000-000000000005","target_id":"00000000-0000-0000-0000-000000000004","relation_type":"HAS_LABEL_INGREDIENT","properties":{}},
    {"id":"20000000-0000-0000-0000-000000000005","run_id":"10000000-0000-0000-0000-000000000000","source_id":"00000000-0000-0000-0000-000000000005","target_id":"00000000-0000-0000-0000-000000000006","relation_type":"HAS_LABEL_INGREDIENT","properties":{}}
  ]'::jsonb,
  '{"id":"30000000-0000-0000-0000-000000000001","run_id":"10000000-0000-0000-0000-000000000000","product_page_url":"https://balanceofnature.com","image_urls":[],"extracted_facts":[]}'::jsonb
);

do $$
begin
  if not exists (
    select 1 from public.prototype_traverse_graph('10000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', 5)
    where hops = 4 and node_ids[5] = '00000000-0000-0000-0000-000000000005'
  ) then raise exception 'four-hop chain was not traversed'; end if;
  if not exists (
    select 1 from public.prototype_traverse_graph('10000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', 5)
    where hops = 5 and node_ids[6] = '00000000-0000-0000-0000-000000000006'
  ) or exists (
    select 1 from public.prototype_traverse_graph('10000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', 4)
    where hops = 5
  ) then raise exception 'five-hop traversal or hop limit failed'; end if;
  if exists (select 1 from public.prototype_graph_nodes where review_status <> 'unverified')
    or exists (select 1 from public.prototype_graph_edges where review_status <> 'unverified') then
    raise exception 'new graph facts must be unverified';
  end if;
end;
$$;

select public.prototype_review_graph_item(
  '10000000-0000-0000-0000-000000000000', 'edge',
  '20000000-0000-0000-0000-000000000002', 'approved', 'reviewer@balanceofnature.com'
);

do $$
begin
  if not exists (select 1 from public.prototype_graph_edges where id = '20000000-0000-0000-0000-000000000002' and review_status = 'approved')
    or not exists (select 1 from public.prototype_review_log where reviewer_email = 'reviewer@balanceofnature.com' and reviewed_at is not null and decision = 'approved') then
    raise exception 'review and audit log must be saved together';
  end if;
end;
$$;

do $$
begin
  begin
    perform public.prototype_review_graph_item(
      '10000000-0000-0000-0000-000000000000', 'edge',
      '20000000-0000-0000-0000-000000000004', 'approved', 'reviewer@balanceofnature.com'
    );
    raise exception 'label edge review should have failed';
  exception when raise_exception then
    if sqlerrm <> 'Study substantiation link not found' then raise; end if;
  end;
end;
$$;

rollback;
