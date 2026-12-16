create or replace function public.claim_item_set_variety() returns trigger language plpgsql set search_path = '' as $$
declare
  v_sku text;
  v_snapshot jsonb;
  v_copy text := lower(new.proposed_copy);
  v_hits text[] := '{}';
  v_variety text;
begin
  select sku, dossier_snapshot into v_sku, v_snapshot from public.review_packages where id = new.package_id;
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
  if array_length(v_hits, 1) = 1 then
    new.variety := v_hits[1];
  elsif coalesce(array_length(v_hits, 1), 0) = 0 and jsonb_typeof(v_snapshot->'conventional_nutrition') = 'array' then
    select entry->>'variety' into v_variety
      from jsonb_array_elements(v_snapshot->'conventional_nutrition') entry
      where entry->>'copy' = new.proposed_copy and entry->>'path' = right(new.path_type, 1)
      limit 1;
    new.variety := coalesce(public.normalize_guiltless_variety(v_variety), 'All');
  else
    new.variety := 'All';
  end if;
  return new;
end;
$$;
