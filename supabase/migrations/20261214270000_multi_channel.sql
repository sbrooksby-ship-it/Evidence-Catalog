-- Packages can target several channels; they are stored as a comma-separated string.
alter table public.review_packages drop constraint if exists review_packages_channel_check;
alter table public.review_packages add constraint review_packages_channel_check
  check (length(btrim(channel)) between 1 and 200);
