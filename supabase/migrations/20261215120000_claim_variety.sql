-- Guiltless Snacks approved claims are scoped by fruit variety ('All' marks brand-wide phrases).
alter table public.claim_items
  add column variety text check (variety in ('Apples', 'Bananas', 'Strawberries', 'Peaches', 'Pineapple', 'Mango', 'Mixed Berry', 'All'));

create function public.normalize_guiltless_variety(p_variety text) returns text language sql immutable set search_path = '' as $$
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

create function public.claim_item_set_variety() returns trigger language plpgsql set search_path = '' as $$
declare
  v_sku text;
  v_copy text := lower(new.proposed_copy);
  v_hits text[] := '{}';
begin
  select sku into v_sku from public.review_packages where id = new.package_id;
  if v_sku is distinct from 'Guiltless Snacks' then
    new.variety := null;
    return new;
  end if;
  if new.variety is not null then
    new.variety := public.normalize_guiltless_variety(new.variety);
    return new;
  end if;
  if v_copy ~ 'mixed[- ]berr' then v_hits := v_hits || 'Mixed Berry'; end if;
  if v_copy ~ '\mapples?\M' then v_hits := v_hits || 'Apples'; end if;
  if v_copy ~ '\mbananas?\M' then v_hits := v_hits || 'Bananas'; end if;
  if v_copy ~ '\mstrawberr(y|ies)\M' then v_hits := v_hits || 'Strawberries'; end if;
  if v_copy ~ '\mpeach(es)?\M' then v_hits := v_hits || 'Peaches'; end if;
  if v_copy ~ '\mpineapples?\M' then v_hits := v_hits || 'Pineapple'; end if;
  if v_copy ~ '\mmango(s|es)?\M' then v_hits := v_hits || 'Mango'; end if;
  new.variety := case when array_length(v_hits, 1) = 1 then v_hits[1] else 'All' end;
  return new;
end;
$$;

create trigger claim_items_set_variety before insert or update of variety on public.claim_items
  for each row execute function public.claim_item_set_variety();

update public.claim_items i set variety = i.variety
  from public.review_packages p where p.id = i.package_id and p.sku = 'Guiltless Snacks';

create index claim_items_variety_idx on public.claim_items (variety) where variety is not null;

drop function public.match_review_decisions(public.vector, integer);
create function public.match_review_decisions(p_embedding public.vector(768), p_limit integer default 4,
  p_sku text default null, p_variety text default null)
returns table (item_code text, package_code text, sku text, path_type text, assigned_team text,
  decision text, proposed_copy text, revised_copy text, feedback_notes text, reviewed_at timestamptz,
  current_status text, similarity double precision, variety text)
language sql stable set search_path = '' as $$
  select i.item_code, p.package_code, p.sku, i.path_type, i.assigned_team, r.decision,
    r.proposed_copy, r.revised_copy, r.feedback_notes, r.created_at, i.status,
    1 - (v.embedding OPERATOR(public.<=>) p_embedding), i.variety
  from public.review_decision_vectors v
  join public.claim_reviews r on r.id = v.claim_review_id
  join public.claim_items i on i.id = r.claim_item_id
  join public.review_packages p on p.id = i.package_id
  join public.review_graph_edges ip on ip.source_key = 'claim-item:' || i.id and ip.target_key = 'review-package:' || p.id and ip.relation_type = 'BELONGS_TO'
  join public.review_graph_edges ps on ps.source_key = 'review-package:' || p.id and ps.target_key = 'review-sku:' || p.sku and ps.relation_type = 'FOR_SKU'
  join public.review_graph_edges sd on sd.source_key = 'review-sku:' || p.sku and sd.target_key = 'review-decision:' || r.id and sd.relation_type = 'HAS_DECISION'
  where r.decision in ('approved', 'revisions_requested') and 1 - (v.embedding OPERATOR(public.<=>) p_embedding) >= 0.72
    -- Conventional food and supplement examples never mix.
    and ((p_sku = 'Guiltless Snacks') = (p.sku = 'Guiltless Snacks'))
    -- Guiltless examples match the discussed fruit or are brand-wide; with no fruit named only brand-wide ones apply.
    and (p.sku <> 'Guiltless Snacks' or i.variety = 'All' or (p_variety is not null and i.variety = p_variety))
  order by v.embedding OPERATOR(public.<=>) p_embedding limit least(greatest(p_limit, 1), 10);
$$;

revoke all on function public.match_review_decisions(public.vector, integer, text, text) from public, anon, authenticated;
grant execute on function public.match_review_decisions(public.vector, integer, text, text) to service_role;

notify pgrst, 'reload schema';
