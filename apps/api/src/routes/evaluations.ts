/**
 * Evaluations of an annotation (ADR 0050). Reading them needs `read` on the
 * annotation, as does making one; the store enforces both in SQL.
 */
import { requireUser } from '../auth/plugin.js';
import type { EvaluationInput } from '../evaluations/store.js';
import { notFound } from '../problems.js';
import type { AppContext, Handlers } from './context.js';

export function evaluationHandlers(ctx: AppContext): Handlers {
  const { evaluations } = ctx;
  return {
    async listEvaluations(request) {
      const { id } = request.params as { id: string };
      const list = await evaluations.list(id, request.caller);
      if (!list) throw notFound();
      return list;
    },

    async putEvaluation(request) {
      const caller = requireUser(request);
      const { id } = request.params as { id: string };
      return evaluations.put(id, request.body as EvaluationInput, caller);
    },

    async deleteEvaluation(request, reply) {
      const caller = requireUser(request);
      const { id } = request.params as { id: string };
      await evaluations.remove(id, caller);
      return reply.code(204).send();
    },
  };
}
