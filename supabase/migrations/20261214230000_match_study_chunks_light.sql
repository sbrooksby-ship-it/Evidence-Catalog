-- Lightweight vector study lookup: never returns the embedding, skips rows without links,
-- returns at most one chunk per source, and ranks by cosine similarity plus authoritative score.
create or replace function public.match_study_chunks_light(
  query_embedding public.vector,
  match_threshold double precision default 0.78,
  match_count integer default 3,
  include_pending_rd boolean default false
)
returns table (
  id text,
  title text,
  source_url text,
  chunk_content text,
  authoritative_score double precision,
  similarity double precision,
  source_type text,
  metadata jsonb
)
language sql
stable
set search_path = public
as $$
  select ranked.id, ranked.title, ranked.source_url, ranked.chunk_content, ranked.authoritative_score,
    ranked.similarity, ranked.source_type, ranked.metadata
  from (
    select s.id::text as id, s.title::text as title, s.source_url::text as source_url, s.chunk_content::text as chunk_content,
      s.authoritative_score::double precision as authoritative_score,
      (1 - (s.embedding <=> query_embedding))::double precision as similarity,
      s.source_type::text as source_type, s.metadata,
      row_number() over (partition by s.source_url order by s.embedding <=> query_embedding) as source_rank
    from public.scraped_content s
    where s.source_url is not null and s.source_url <> ''
      and s.chunk_content is not null and s.chunk_content <> ''
      and s.embedding is not null
      and (include_pending_rd or not (
        (s.source_type = 'rd_study' or s.source_url like 'rd-study://%'
          or (s.source_type is null and s.metadata ->> 'approval_status' = 'pending'))
        and coalesce(s.metadata ->> 'approval_status', '') <> 'approved'))
      and 1 - (s.embedding <=> query_embedding) >= match_threshold
  ) ranked
  where ranked.source_rank = 1
  order by ranked.similarity + coalesce(ranked.authoritative_score, 0) * 0.1 desc
  limit least(greatest(match_count, 1), 3);
$$;

revoke all on function public.match_study_chunks_light(public.vector, double precision, integer, boolean) from public, anon, authenticated;
grant execute on function public.match_study_chunks_light(public.vector, double precision, integer, boolean) to service_role;
