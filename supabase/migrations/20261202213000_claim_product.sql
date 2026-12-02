-- Existing claims remain nullable so their graphs can still use legacy product inference.
alter table public.claim_submissions
  add column product text check (product in ('Fruits & Veggies', 'Fiber & Spice', 'Whole Health System'));

notify pgrst, 'reload schema';
