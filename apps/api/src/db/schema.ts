/**
 * Kysely table definitions matching apps/api/migrations. Keep the two in
 * step: a migration that changes a column changes the interface here in the
 * same commit. `Generated` marks columns the database fills in on insert.
 */
import type { ColumnType, Generated, JSONColumnType } from 'kysely';
import type {
  DocumentUriRelation,
  AnchoringRepair,
  AnchoringState,
  Body,
  JsonSchema,
  Permission,
  Selector,
  StructuredBody,
} from '@anncur/model';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type OptionalTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;

export type PrincipalKind = 'user' | 'group' | 'public' | 'authenticated';

export const PUBLIC_PRINCIPAL_ID = '00000000-0000-0000-0000-000000000001';
export const AUTHENTICATED_PRINCIPAL_ID = '00000000-0000-0000-0000-000000000002';

export interface PrincipalsTable {
  id: Generated<string>;
  kind: PrincipalKind;
  created_at: Timestamp;
}

export type UserStatus = 'pending' | 'active' | 'rejected' | 'disabled';

export interface UsersTable {
  principal_id: string;
  issuer: string;
  subject: string;
  display_name: string | null;
  email: string | null;
  is_admin: Generated<boolean>;
  status: Generated<UserStatus>;
  is_service: Generated<boolean>;
  created_at: Timestamp;
  last_login_at: OptionalTimestamp;
}

/** A token the API issued (ADR 0038). */
export interface AccessTokensTable {
  id: Generated<string>;
  principal_id: string;
  name: string;
  scopes: string[];
  secret_hash: string;
  created_by: string | null;
  created_at: Timestamp;
  expires_at: Timestamp;
  last_used_at: OptionalTimestamp;
  revoked_at: OptionalTimestamp;
}

/** A way of signing in that belongs to a user: one issuer's subject (ADR 0028). */
export interface IdentitiesTable {
  issuer: string;
  subject: string;
  principal_id: string;
  created_at: Timestamp;
  last_login_at: OptionalTimestamp;
}

/** oidc-provider's adapter store (ADR 0028). */
export interface OidcStoreTable {
  id: string;
  type: string;
  payload: JSONColumnType<Record<string, unknown>, string>;
  grant_id: string | null;
  uid: string | null;
  user_code: string | null;
  expires_at: OptionalTimestamp;
}

export interface SigningKeysTable {
  kid: string;
  algorithm: string;
  public_jwk: JSONColumnType<Record<string, unknown>, string>;
  private_jwk_encrypted: string;
  created_at: Timestamp;
  retired_at: OptionalTimestamp;
}

export interface CredentialsTable {
  principal_id: string;
  login: string;
  password_hash: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface UserEmailsTable {
  principal_id: string;
  email: string;
  verified_at: OptionalTimestamp;
  is_primary: Generated<boolean>;
  created_at: Timestamp;
}

export type AccountTokenPurpose = 'invite' | 'reset' | 'verify';

export interface AccountTokensTable {
  token_hash: string;
  purpose: AccountTokenPurpose;
  principal_id: string | null;
  email: string;
  is_admin: Generated<boolean>;
  created_by: string | null;
  created_at: Timestamp;
  expires_at: Timestamp;
  used_at: OptionalTimestamp;
}

export interface AuthEventsTable {
  id: Generated<number>;
  at: Timestamp;
  kind: string;
  principal_id: string | null;
  key: string | null;
  detail: string | null;
}

export interface ApplicationsTable {
  id: Generated<string>;
  principal_id: string;
  note: string | null;
  created_at: Timestamp;
  decision: 'approved' | 'rejected' | null;
  decided_at: OptionalTimestamp;
  decided_by: string | null;
  decision_note: string | null;
}

export interface LinkedAccountsTable {
  provider: string;
  external_subject: string;
  principal_id: string;
  email: string | null;
  display_name: string | null;
  created_at: Timestamp;
  last_login_at: OptionalTimestamp;
}

export interface UpstreamAttemptsTable {
  state_hash: string;
  provider: string;
  purpose: 'login' | 'connect';
  uid: string | null;
  principal_id: string | null;
  nonce: string;
  code_verifier: string;
  binding_hash: string;
  created_at: Timestamp;
  expires_at: Timestamp;
}

export interface PendingLinksTable {
  id_hash: string;
  provider: string;
  external_subject: string;
  email: string;
  display_name: string | null;
  principal_id: string;
  uid: string;
  binding_hash: string;
  created_at: Timestamp;
  expires_at: Timestamp;
}

export interface LoginTicketsTable {
  ticket_hash: string;
  principal_id: string;
  uid: string;
  binding_hash: string;
  expires_at: Timestamp;
}

export interface GroupsTable {
  principal_id: string;
  name: string;
  description: string | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export type GroupRole = 'member' | 'admin' | 'suggester';

export interface GroupMembershipsTable {
  group_id: string;
  user_id: string;
  role: Generated<GroupRole>;
  added_by: string | null;
  added_at: Timestamp;
}

export interface DocumentsTable {
  id: Generated<string>;
  title: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  title_search: ColumnType<string, never, never>;
}

export interface DocumentUrisTable {
  document_id: string;
  uri: string;
  uri_normalized: string;
  relation: DocumentUriRelation;
  claimant_normalized: string | null;
  created_at: Timestamp;
}

export interface AnnotationsTable {
  id: Generated<string>;
  document_id: string | null;
  parent_id: string | null;
  created_by: string;
  created_at: Timestamp;
  updated_at: Timestamp;
  version: Generated<number>;
  motivation: Generated<string[]>;
  data: JSONColumnType<Record<string, unknown>, string | undefined>;
  deleted_at: OptionalTimestamp;
}

export interface TargetsTable {
  id: Generated<string>;
  annotation_id: string;
  position: number;
  source: string;
  document_id: string | null;
  selectors: JSONColumnType<Selector | Selector[] | null, string | null | undefined>;
  anchoring_state: Generated<AnchoringState>;
  repair: JSONColumnType<AnchoringRepair | null, string | null | undefined>;
  data: JSONColumnType<Record<string, unknown>, string | undefined>;
  quote: ColumnType<string | null, never, never>;
  quote_search: ColumnType<string, never, never>;
}

export interface BodiesTable {
  id: Generated<string>;
  annotation_id: string;
  position: number;
  body: ColumnType<Body, string, string>;
  body_type: ColumnType<string | null, never, never>;
  profile: ColumnType<string | null, never, never>;
  text_value: ColumnType<string | null, never, never>;
  text_search: ColumnType<string, never, never>;
}

export interface AclTable {
  annotation_id: string;
  principal_id: string;
  permission: Permission;
  granted_by: string | null;
  granted_at: Timestamp;
}

export interface BodyProfilesTable {
  iri: string;
  title: string;
  description: string | null;
  default_purpose: string | null;
  schema: JSONColumnType<JsonSchema>;
  builtin: Generated<boolean>;
  enabled: Generated<boolean>;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface OntologiesTable {
  name: string;
  title: string;
  version: string | null;
  license: string | null;
  homepage: string | null;
  loaded_at: Timestamp;
}

export interface OntologyTermsTable {
  ontology: string;
  id: string;
  label: string;
  synonyms: string[];
  ancestors: string[];
}

export interface SuggestionBatchesTable {
  id: Generated<string>;
  group_id: string;
  document_id: string;
  engine_name: string;
  engine_version: string;
  engine_nickname: string | null;
  rerun_key: string | null;
  created_by: string;
  created_at: Timestamp;
}

export type SuggestionStatus = 'pending' | 'accepted' | 'rejected';

export interface SuggestionItemsTable {
  batch_id: string;
  local_id: string;
  position: number;
  selector: JSONColumnType<Selector | Selector[], string, string>;
  body: JSONColumnType<StructuredBody, string, string>;
  status: Generated<SuggestionStatus>;
  annotation_id: string | null;
  decided_by: string | null;
  decided_at: OptionalTimestamp;
}

export type Verdict = 'agree' | 'disagree';

/** A reader's verdict on an annotation (ADR 0050). */
export interface EvaluationsTable {
  annotation_id: string;
  user_id: string;
  verdict: Verdict;
  comment: string | null;
  annotation_version: number;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export type AnnotationEventKind = 'created' | 'updated' | 'deleted' | 'evaluated';

export interface AnnotationEventsTable {
  id: Generated<number>;
  annotation_id: string;
  document_id: string | null;
  kind: AnnotationEventKind;
  actor_id: string | null;
  occurred_at: Timestamp;
  transferred_from: string | null;
  transferred_to: string | null;
}

export interface SchemaMigrationsTable {
  name: string;
  applied_at: Timestamp;
}

export interface Database {
  principals: PrincipalsTable;
  users: UsersTable;
  identities: IdentitiesTable;
  oidc_store: OidcStoreTable;
  signing_keys: SigningKeysTable;
  credentials: CredentialsTable;
  user_emails: UserEmailsTable;
  account_tokens: AccountTokensTable;
  auth_events: AuthEventsTable;
  applications: ApplicationsTable;
  linked_accounts: LinkedAccountsTable;
  upstream_attempts: UpstreamAttemptsTable;
  pending_links: PendingLinksTable;
  login_tickets: LoginTicketsTable;
  groups: GroupsTable;
  group_memberships: GroupMembershipsTable;
  documents: DocumentsTable;
  document_uris: DocumentUrisTable;
  annotations: AnnotationsTable;
  targets: TargetsTable;
  bodies: BodiesTable;
  acl: AclTable;
  body_profiles: BodyProfilesTable;
  ontologies: OntologiesTable;
  ontology_terms: OntologyTermsTable;
  evaluations: EvaluationsTable;
  annotation_events: AnnotationEventsTable;
  suggestion_batches: SuggestionBatchesTable;
  suggestion_items: SuggestionItemsTable;
  access_tokens: AccessTokensTable;
  schema_migrations: SchemaMigrationsTable;
}
