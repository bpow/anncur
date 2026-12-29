/**
 * Body profiles on the client side (ADR 0016): the profiles the server lists.
 * The field list an editor is built from is in `@anncur/ui/fields`; the
 * registry that validates against them is in `registry.ts`.
 */
import type { BodyProfile as ApiBodyProfile } from '@anncur/api-client';
import { type BodyProfile, isDerived } from '@anncur/model';

export function toModelProfile(profile: ApiBodyProfile): BodyProfile {
  return {
    iri: profile.iri,
    title: profile.title,
    ...(profile.description !== undefined ? { description: profile.description } : {}),
    ...(profile.defaultPurpose !== undefined ? { defaultPurpose: profile.defaultPurpose } : {}),
    schema: profile.schema,
  };
}

/** A term-list item: a picked ontology term, or text that matched none (no `id`). */
export interface Term {
  id?: string;
  label: string;
}

/** Profiles a curator may write; derived ones are computed (ADR 0036). */
export function writable(profiles: readonly BodyProfile[]): BodyProfile[] {
  return profiles.filter((p) => !isDerived(p.schema));
}
