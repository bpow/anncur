/**
 * The same `ProfileRegistry` the server uses (ADR 0016), compiled with Ajv. Ajv is the
 * largest part of the sidebar, so the profiles store loads this module beside the
 * profiles rather than with the sidebar.
 */
import {
  addAnnotationFormats,
  addProfileKeywords,
  ProfileRegistry,
  type BodyProfile,
} from '@anncur/model';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

export function createRegistry(profiles: Iterable<BodyProfile>): ProfileRegistry {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  addAnnotationFormats(ajv);
  addProfileKeywords(ajv);
  return new ProfileRegistry(ajv, profiles);
}
