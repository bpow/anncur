-- The text filter of /x/search also finds text inside structured bodies
-- (ADR 0055): every string in a StructuredBody's value, at any depth.

-- The strings of a JSON value, one per line. A string that is only an http(s)
-- IRI is a link, not text, and is left out. The result is cut at the length
-- that the API allows a textual body, so that a large value cannot exceed
-- what a tsvector holds.
-- The path is strict: a lax one unwraps arrays in the filter and gives each
-- of their strings twice.
create function structured_body_text(value jsonb) returns text
  language sql immutable parallel safe
  return (
    select left(string_agg(s #>> '{}', E'\n'), 100000)
    from jsonb_path_query(
      value,
      'strict $.** ? (@.type() == "string" && !(@ like_regex "^https?://[^ ]*$"))'
    ) as s
  );

drop index bodies_text_search_idx;

alter table bodies drop column text_search;

alter table bodies
  add column text_search tsvector generated always as (
    to_tsvector('english', coalesce(
      case body ->> 'type'
        when 'TextualBody' then body ->> 'value'
        when 'StructuredBody' then structured_body_text(body -> 'value')
      end,
      ''
    ))
  ) stored;

create index bodies_text_search_idx on bodies using gin (text_search);
