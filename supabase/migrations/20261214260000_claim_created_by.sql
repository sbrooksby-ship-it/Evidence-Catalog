-- Tags every claim session with the signed-in creator so personal history can be scoped while the catalog stays shared.
alter table public.claim_submissions add column if not exists created_by_email text;
create index if not exists claim_submissions_created_by_idx on public.claim_submissions (created_by_email, created_at desc);

create or replace function public.set_claim_created_by()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.jwt() ->> 'email' is not null then
    new.created_by_email := lower(auth.jwt() ->> 'email');
  end if;
  return new;
end $$;

drop trigger if exists claim_submissions_created_by on public.claim_submissions;
create trigger claim_submissions_created_by before insert on public.claim_submissions
  for each row execute function public.set_claim_created_by();
