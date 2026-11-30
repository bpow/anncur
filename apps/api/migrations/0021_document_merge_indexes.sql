-- Lookups by document for merging documents (docs/document-identity.md,
-- section 6). annotations_document_idx covers live annotations only, and a
-- merge moves deleted ones too; suggestion_batches had no index leading with
-- document_id, which the cascade from deleting a document also needs.

create index annotations_document_all_idx on annotations (document_id);
create index suggestion_batches_document_idx on suggestion_batches (document_id);
