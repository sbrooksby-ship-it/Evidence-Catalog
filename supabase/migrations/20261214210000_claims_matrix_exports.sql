create table public.claims_matrix_exports (
  claim_review_id uuid primary key references public.claim_reviews(id),
  claim_item_id uuid not null references public.claim_items(id),
  claim_id text not null,
  created_at timestamptz not null default now()
);
create index claims_matrix_exports_item_idx on public.claims_matrix_exports(claim_item_id);
alter table public.claims_matrix_exports enable row level security;
revoke all on public.claims_matrix_exports from public, anon, authenticated;
grant select, insert on public.claims_matrix_exports to service_role;
