create table public.prototype_graph_nodes (
  id uuid primary key,
  run_id uuid not null,
  node_type text not null check (node_type in ('MarketingClaim', 'Outcome', 'Study', 'Ingredient', 'Population', 'Product')),
  label text not null check (length(label) between 1 and 2000),
  properties jsonb not null default '{}'::jsonb,
  source_url text,
  review_status text not null default 'unverified' check (review_status in ('unverified', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  unique (run_id, id)
);

create table public.prototype_graph_edges (
  id uuid primary key,
  run_id uuid not null,
  source_id uuid not null,
  target_id uuid not null,
  relation_type text not null check (relation_type in ('ASSERTS_OUTCOME', 'MEASURED_OUTCOME', 'TESTED_INGREDIENT', 'EVALUATED_POPULATION', 'HAS_LABEL_INGREDIENT')),
  properties jsonb not null default '{}'::jsonb,
  source_url text,
  review_status text not null default 'unverified' check (review_status in ('unverified', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  foreign key (run_id, source_id) references public.prototype_graph_nodes (run_id, id),
  foreign key (run_id, target_id) references public.prototype_graph_nodes (run_id, id),
  check (source_id <> target_id)
);

create table public.prototype_label_extractions (
  id uuid primary key,
  run_id uuid not null,
  product_page_url text not null,
  image_urls jsonb not null,
  extracted_facts jsonb not null,
  extracted_at timestamptz not null default now()
);

create table public.prototype_review_log (
  id bigint generated always as identity primary key,
  run_id uuid not null,
  target_type text not null check (target_type in ('node', 'edge')),
  target_id uuid not null,
  decision text not null check (decision in ('approved', 'rejected')),
  reviewer_email text not null,
  reviewed_at timestamptz not null default now()
);

create index prototype_graph_nodes_run_idx on public.prototype_graph_nodes (run_id);
create index prototype_graph_edges_source_idx on public.prototype_graph_edges (run_id, source_id);
create index prototype_graph_edges_target_idx on public.prototype_graph_edges (run_id, target_id);
create index prototype_review_log_run_idx on public.prototype_review_log (run_id, reviewed_at desc);

alter table public.prototype_graph_nodes enable row level security;
alter table public.prototype_graph_edges enable row level security;
alter table public.prototype_label_extractions enable row level security;
alter table public.prototype_review_log enable row level security;
revoke all on public.prototype_graph_nodes, public.prototype_graph_edges,
  public.prototype_label_extractions, public.prototype_review_log from public, anon, authenticated;
grant all on public.prototype_graph_nodes, public.prototype_graph_edges,
  public.prototype_label_extractions, public.prototype_review_log to service_role;
grant usage, select on sequence public.prototype_review_log_id_seq to service_role;

create function public.prototype_create_graph(p_nodes jsonb, p_edges jsonb, p_label jsonb)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.prototype_graph_nodes (id, run_id, node_type, label, properties, source_url)
    select id, run_id, node_type, label, properties, source_url
    from jsonb_to_recordset(p_nodes) as n(id uuid, run_id uuid, node_type text, label text, properties jsonb, source_url text);
  insert into public.prototype_graph_edges (id, run_id, source_id, target_id, relation_type, properties, source_url)
    select id, run_id, source_id, target_id, relation_type, properties, source_url
    from jsonb_to_recordset(p_edges) as e(id uuid, run_id uuid, source_id uuid, target_id uuid, relation_type text, properties jsonb, source_url text);
  insert into public.prototype_label_extractions (id, run_id, product_page_url, image_urls, extracted_facts)
    select id, run_id, product_page_url, image_urls, extracted_facts
    from jsonb_to_record(p_label) as l(id uuid, run_id uuid, product_page_url text, image_urls jsonb, extracted_facts jsonb);
end;
$$;

create function public.prototype_traverse_graph(p_run_id uuid, p_start_id uuid, p_max_hops integer default 5)
returns table (node_ids uuid[], edge_ids uuid[], hops integer)
language sql
stable
set search_path = ''
as $$
  with recursive paths(node_ids, edge_ids, current_id, hops) as (
    select array[n.id], array[]::uuid[], n.id, 0
    from public.prototype_graph_nodes n
    where n.run_id = p_run_id and n.id = p_start_id
    union all
    select p.node_ids || next_node.id, p.edge_ids || e.id, next_node.id, p.hops + 1
    from paths p
    join public.prototype_graph_edges e on e.run_id = p_run_id and (e.source_id = p.current_id or e.target_id = p.current_id)
    join public.prototype_graph_nodes next_node on next_node.run_id = p_run_id
      and next_node.id = case when e.source_id = p.current_id then e.target_id else e.source_id end
    where p.hops < least(greatest(p_max_hops, 0), 5) and not next_node.id = any(p.node_ids)
  )
  select paths.node_ids, paths.edge_ids, paths.hops
  from paths
  order by (select n.node_type = 'Product' from public.prototype_graph_nodes n where n.id = paths.current_id) desc,
    paths.hops desc, paths.node_ids
  limit 1000;
$$;

create function public.prototype_review_graph_item(
  p_run_id uuid, p_target_type text, p_target_id uuid, p_decision text, p_reviewer_email text
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_decision not in ('approved', 'rejected') or p_reviewer_email is null or length(trim(p_reviewer_email)) = 0 then
    raise exception 'Invalid review decision or reviewer';
  end if;
  if p_target_type = 'node' then
    update public.prototype_graph_nodes set review_status = p_decision where run_id = p_run_id and id = p_target_id;
  elsif p_target_type = 'edge' then
    update public.prototype_graph_edges set review_status = p_decision where run_id = p_run_id and id = p_target_id;
  else
    raise exception 'Invalid review target';
  end if;
  if not found then
    raise exception 'Review target not found';
  end if;
  insert into public.prototype_review_log (run_id, target_type, target_id, decision, reviewer_email)
    values (p_run_id, p_target_type, p_target_id, p_decision, p_reviewer_email);
end;
$$;

revoke all on function public.prototype_create_graph(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.prototype_traverse_graph(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.prototype_review_graph_item(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.prototype_create_graph(jsonb, jsonb, jsonb) to service_role;
grant execute on function public.prototype_traverse_graph(uuid, uuid, integer) to service_role;
grant execute on function public.prototype_review_graph_item(uuid, text, uuid, text, text) to service_role;

notify pgrst, 'reload schema';
