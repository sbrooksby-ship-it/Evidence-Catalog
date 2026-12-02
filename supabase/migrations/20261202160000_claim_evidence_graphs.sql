-- Links each claim submission to the AI-generated evidence graph built while the claim is audited.
-- Isolated: it creates one new table and does not alter claim_submissions or any other live table.
create table public.prototype_claim_graphs (
  submission_id uuid primary key,
  run_id uuid,
  product text,
  status text not null check (status in ('processing', 'completed', 'failed')),
  error text,
  updated_at timestamptz not null default now()
);

alter table public.prototype_claim_graphs enable row level security;
revoke all on public.prototype_claim_graphs from public, anon, authenticated;
grant all on public.prototype_claim_graphs to service_role;
