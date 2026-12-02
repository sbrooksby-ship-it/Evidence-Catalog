alter table public.claim_submissions add column dual_track jsonb;

notify pgrst, 'reload schema';
