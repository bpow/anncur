-- An ownership transfer (ADR 0043) overwrites annotations.created_by, so its
-- event keeps who the annotation passed from and to. Null for other events.

alter table annotation_events
  add column transferred_from uuid references users (principal_id) on delete set null,
  add column transferred_to uuid references users (principal_id) on delete set null;
