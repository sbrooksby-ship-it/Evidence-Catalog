alter table public.claim_submissions
  drop constraint claim_submissions_product_check;

alter table public.claim_submissions
  add constraint claim_submissions_product_check
  check (product in ('Fruits & Veggies', 'Fruits', 'Veggies', 'Fiber & Spice', 'Whole Health System'));

notify pgrst, 'reload schema';
