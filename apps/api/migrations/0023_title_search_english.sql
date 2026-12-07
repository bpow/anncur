-- Titles are searched like bodies and quotes, with stemming, so that the
-- title and text filters of /x/search treat words alike.

drop index documents_title_search_idx;

alter table documents drop column title_search;

alter table documents
  add column title_search tsvector generated always as (to_tsvector('english', coalesce(title, ''))) stored;

create index documents_title_search_idx on documents using gin (title_search);
