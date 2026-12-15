import { aclHandlers } from './acl.js';
import { applicationHandlers } from './applications.js';
import { bulkHandlers } from './bulk.js';
import type { AppContext, Handlers } from './context.js';
import { documentHandlers } from './documents.js';
import { evaluationHandlers } from './evaluations.js';
import { eventHandlers } from './events.js';
import { groupHandlers } from './groups.js';
import { ontologyHandlers } from './ontologies.js';
import { profileHandlers } from './profiles.js';
import { protocolHandlers } from './protocol.js';
import { resolveHandlers } from './resolve.js';
import { searchHandlers } from './search.js';
import { suggestionHandlers } from './suggestions.js';
import { tokenHandlers } from './tokens.js';
import { userHandlers } from './users.js';
import { vocabularyHandlers } from './vocabulary.js';

/** Every operationId in apps/api/openapi.yaml, bound by fastify-openapi-glue. */
export function createHandlers(ctx: AppContext): Handlers {
  return {
    ...protocolHandlers(ctx),
    ...searchHandlers(ctx),
    ...aclHandlers(ctx),
    ...evaluationHandlers(ctx),
    ...bulkHandlers(ctx),
    ...profileHandlers(ctx),
    ...ontologyHandlers(ctx),
    ...documentHandlers(ctx),
    ...eventHandlers(ctx),
    ...userHandlers(ctx),
    ...applicationHandlers(ctx),
    ...groupHandlers(ctx),
    ...suggestionHandlers(ctx),
    ...tokenHandlers(ctx),
    ...resolveHandlers(ctx),
    ...vocabularyHandlers(),
  };
}
