-- Guiltless Snacks only. Existing Nutrition Facts and claim records are preserved.
create table if not exists public.guiltless_snack_varieties (
  variety text primary key check (length(trim(variety)) between 1 and 100),
  product_url text,
  product_updated_at timestamptz,
  sync_checked_at timestamptz,
  sync_error text,
  updated_at timestamptz not null default now()
);
alter table public.guiltless_snack_varieties add column if not exists sync_checked_at timestamptz;
alter table public.guiltless_snack_varieties add column if not exists sync_error text;

alter table public.guiltless_snack_varieties enable row level security;
revoke all on public.guiltless_snack_varieties from public, anon, authenticated;
grant all on public.guiltless_snack_varieties to service_role;

insert into public.guiltless_snack_varieties (variety)
values ('Apples'), ('Bananas'), ('Strawberries'), ('Peaches'), ('Pineapple'), ('Mango'), ('Mixed Berry')
on conflict (variety) do nothing;

alter table public.guiltless_nutrition_facts drop constraint if exists guiltless_nutrition_facts_variety_check;
alter table public.guiltless_nutrition_facts
  add constraint guiltless_nutrition_facts_variety_check check (length(trim(variety)) between 1 and 100);

-- Existing claim items keep their original variety. New Guiltless varieties can be
-- stored without changing the product-line rules for supplements.
alter table public.claim_items drop constraint if exists claim_items_variety_check;
alter table public.claim_items
  add constraint claim_items_variety_check check (variety is null or length(trim(variety)) between 1 and 100);

create table if not exists public.manual_guiltless_labels (
  variety text primary key check (length(trim(variety)) between 1 and 100),
  source_url text not null,
  facts jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  raw_label text
);
alter table public.manual_guiltless_labels drop constraint if exists manual_guiltless_labels_variety_check;
alter table public.manual_guiltless_labels
  add constraint manual_guiltless_labels_variety_check check (length(trim(variety)) between 1 and 100);
alter table public.manual_guiltless_labels add column if not exists updated_by text;
alter table public.manual_guiltless_labels add column if not exists raw_label text;
alter table public.manual_guiltless_labels enable row level security;
revoke all on public.manual_guiltless_labels from public, anon, authenticated;
grant all on public.manual_guiltless_labels to service_role;

-- Transcribed from the official banana label; never replace a synced label.
insert into public.manual_guiltless_labels (variety, source_url, facts)
select 'Bananas',
  'https://balanceofnature.com/cdn/shop/files/Banana_NF_1.png?v=1769711104',
  '{"serving_size":"1 bag (46g)","calories":173,"total_fat_g":0,"total_sugars_g":25,"added_sugars_g":0,"dietary_fiber_g":6,"protein_g":0,"ingredients":["Bananas"],"dv":{"dietary fiber":23,"vitamin d":0,"iron":1,"potassium":8,"vitamin c":8},"nutrients":[{"nutrient_name":"Sodium","amount":0,"unit":"mg","percent_dv":0}]}'::jsonb
where not exists (select 1 from public.guiltless_nutrition_facts where variety = 'Bananas')
on conflict (variety) do nothing;

-- A common lock makes a manual save and a live sync for the same flavor atomic.
create or replace function public.lock_guiltless_synced_label() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('guiltless-label:' || lower(new.variety), 0));
  return new;
end;
$$;
drop trigger if exists lock_guiltless_synced_label on public.guiltless_nutrition_facts;
create trigger lock_guiltless_synced_label before insert or update on public.guiltless_nutrition_facts
  for each row execute function public.lock_guiltless_synced_label();

create or replace function public.save_manual_guiltless_label(
  p_variety text, p_source_url text, p_facts jsonb, p_raw_label text, p_email text
) returns void language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.review_team_memberships
    where lower(email) = lower(p_email) and team in ('R&D', 'Admin')) then
    raise exception 'Only R&D and Admin can edit manual Guiltless labels.';
  end if;
  if not exists (select 1 from public.guiltless_snack_varieties where variety = p_variety)
    or p_facts is null or jsonb_typeof(p_facts) <> 'object'
    or length(trim(coalesce(p_raw_label, ''))) = 0 or length(p_raw_label) > 20000 then
    raise exception 'A valid Guiltless variety and label are required.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('guiltless-label:' || lower(p_variety), 0));
  if exists (select 1 from public.guiltless_nutrition_facts where lower(variety) = lower(p_variety)) then
    raise exception 'A live-synced label exists and cannot be edited manually.';
  end if;
  insert into public.manual_guiltless_labels (variety, source_url, facts, raw_label, updated_by, updated_at)
  values (p_variety, coalesce(p_source_url, ''), p_facts, p_raw_label, lower(p_email), now())
  on conflict (variety) do update set source_url = excluded.source_url, facts = excluded.facts,
    raw_label = excluded.raw_label, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end;
$$;
revoke all on function public.save_manual_guiltless_label(text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.save_manual_guiltless_label(text, text, jsonb, text, text) to service_role;

-- Prefer the variety recorded for the specific submitted copy, including newly
-- discovered varieties, rather than treating an unfamiliar flavor as brand-wide.
create or replace function public.claim_item_set_variety() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_sku text;
  v_snapshot jsonb;
  v_entry jsonb;
  v_copy text := lower(new.proposed_copy);
  v_hits text[] := '{}';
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
  if jsonb_typeof(v_snapshot->'conventional_nutrition') = 'array' then
    select entry into v_entry from jsonb_array_elements(v_snapshot->'conventional_nutrition') entry
      where entry->>'copy' = new.proposed_copy and entry->>'path' = right(new.path_type, 1)
      limit 1;
    if v_entry is not null then
      new.variety := coalesce(nullif(v_entry->>'variety', ''), 'All');
      return new;
    end if;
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

notify pgrst, 'reload schema';
