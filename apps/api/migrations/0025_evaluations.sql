-- Evaluations (ADR 0050): a reader's agree or disagree verdict on an
-- annotation. They live outside the annotation tables, so nothing that reads
-- annotations has to skip them, and carry no ACL of their own: who may see
-- or make one is whoever may read the annotation, checked through `acl` by
-- the queries that read this table.

create table evaluations (
  annotation_id uuid not null references annotations (id) on delete cascade,
  user_id uuid not null references users (principal_id) on delete cascade,
  verdict text not null check (verdict in ('agree', 'disagree')),
  comment text check (comment <> ''),
  -- annotations.version when the verdict was given or last changed. The
  -- evaluation is stale when the annotation's version has moved past it;
  -- that is computed on read, so an edit writes nothing here.
  annotation_version integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One per annotation and user; also the index that counts an annotation's evaluations.
  primary key (annotation_id, user_id)
);

create index evaluations_user_idx on evaluations (user_id);

-- An evaluation made, changed or withdrawn is reported on its annotation.
alter table annotation_events drop constraint annotation_events_kind_check;
alter table annotation_events add constraint annotation_events_kind_check check (
  kind in ('created', 'updated', 'deleted', 'evaluated')
);
