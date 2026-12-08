-- The address a proxied page stands for, derived by the server (ADR 0049).

alter table document_uris drop constraint document_uris_relation_check;
alter table document_uris add constraint document_uris_relation_check check (
  relation in (
    'self', 'canonical', 'shortlink', 'alternate', 'og_url', 'dc_identifier', 'doi',
    'pdf_fingerprint', 'pdf_url', 'unproxied'
  )
);

-- Finding the hosts documents are known at, to tell how a proxied host's
-- hyphens read: a prefix search, which the primary key's index serves only
-- under the C collation.
create index document_uris_prefix_idx on document_uris (uri_normalized text_pattern_ops);
