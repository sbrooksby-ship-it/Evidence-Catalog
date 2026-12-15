alter table public.claim_submissions
  drop constraint claim_submissions_product_check;

alter table public.claim_submissions
  add constraint claim_submissions_product_check
  check (product in ('Fruits & Veggies', 'Fruits', 'Veggies', 'Fiber & Spice', 'Whole Health System', 'Guiltless Snacks'));

create table if not exists public.guiltless_nutrition_facts (
  variety text primary key check (variety in ('Apples', 'Bananas', 'Strawberries', 'Peaches', 'Pineapple', 'Mango', 'Mixed Berry')),
  source_url text not null,
  facts jsonb not null,
  scraped_at timestamptz not null default now()
);

alter table public.guiltless_nutrition_facts enable row level security;
revoke all on public.guiltless_nutrition_facts from public, anon, authenticated;
grant all on public.guiltless_nutrition_facts to service_role;

notify pgrst, 'reload schema';
