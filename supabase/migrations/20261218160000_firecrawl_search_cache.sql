create table public.firecrawl_search_cache (
  normalized_query text not null,
  sku text not null,
  query text not null,
  results jsonb not null,
  searched_at timestamptz not null default now(),
  primary key (normalized_query, sku)
);

create table public.firecrawl_page_cache (
  url text primary key,
  title text,
  markdown text not null,
  scraped_at timestamptz not null default now()
);

create index firecrawl_search_cache_age_idx
  on public.firecrawl_search_cache (searched_at desc);
create index firecrawl_page_cache_age_idx
  on public.firecrawl_page_cache (scraped_at desc);

alter table public.firecrawl_search_cache enable row level security;
alter table public.firecrawl_page_cache enable row level security;
revoke all on public.firecrawl_search_cache, public.firecrawl_page_cache
  from public, anon, authenticated;
grant select, insert, update, delete
  on public.firecrawl_search_cache, public.firecrawl_page_cache to service_role;

notify pgrst, 'reload schema';
