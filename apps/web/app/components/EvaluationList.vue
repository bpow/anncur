<script setup lang="ts">
/**
 * Everyone's evaluations of one annotation, with who made each, and the
 * reader's own agree or disagree with an optional comment (ADR 0050).
 */
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import type { Evaluation, EvaluationList, Verdict } from '@anncur/api-client';
import { ThumbsDown, ThumbsUp } from '@lucide/vue';
import { computed, ref, useId } from 'vue';
import { NuxtLink } from '#components';
import { useApi } from '../api/client';
import { useAction, useRequest } from '../composables/request';
import { formatDate } from '../util/time';
import EvaluationCounts from './EvaluationCounts.vue';

const props = defineProps<{
  annotationId: string;
  /** The reader may evaluate: signed in, and not the annotation's creator. */
  canEvaluate?: boolean;
  /** The `modified` of the annotation as shown; a verdict is refused if it has changed since. */
  annotationModified?: string;
  /** The annotation is reloading, so `annotationModified` may not describe the one shown. */
  annotationPending?: boolean;
}>();
/** The annotation changed since it was shown, so a verdict was refused. */
const emit = defineEmits<{ changed: [] }>();

const api = useApi();
const evaluations = useRequest(
  () =>
    api.GET('/x/annotations/{id}/evaluations', { params: { path: { id: props.annotationId } } }),
  [() => props.annotationId],
);

const action = useAction();
const uid = useId();
const commenting = ref(false);
const comment = ref('');
const path = computed(() => ({ params: { path: { id: props.annotationId } } }));
const mine = computed(() => evaluations.data.value?.summary.mine);
/** The verdict held on the annotation as it is now; a stale one has to be given again. */
const held = computed(() => (mine.value && !mine.value.stale ? mine.value.verdict : undefined));
/** The list is being read again after a write. */
const refreshing = ref(false);
/** A write went through and the read after it failed: what is shown was worked out here. */
const unrefreshed = ref(false);
/** Nothing is taken while a write or the reload after it is in flight. */
const busy = computed(
  () =>
    action.busy.value ||
    refreshing.value ||
    evaluations.pending.value ||
    props.annotationPending === true,
);

/** The list with the reader's evaluation replaced by `own`, or taken out when there is none. */
function withMine(list: EvaluationList, own: Evaluation | undefined): EvaluationList {
  const before = list.summary.mine;
  const current = { ...list.summary.current };
  const stale = { ...list.summary.stale };
  if (before) (before.stale ? stale : current)[before.verdict] -= 1;
  if (own) (own.stale ? stale : current)[own.verdict] += 1;
  const me = (own ?? before)?.evaluator.id;
  const others = list.items.filter((e) => e.evaluator.id !== me);
  return {
    summary: { current, stale, ...(own ? { mine: own } : {}) },
    items: own ? [own, ...others] : others,
  };
}

/**
 * Reads the list again after a write. A failure here must not look like a failure of the
 * write, nor take the buttons away: the list shown is kept, with `written.mine` put into it
 * when the write changed the reader's evaluation, and a note says it may be out of date.
 */
async function refresh(written?: { mine: Evaluation | undefined }): Promise<void> {
  refreshing.value = true;
  try {
    const result = await api.GET('/x/annotations/{id}/evaluations', path.value);
    if (result.data !== undefined && result.response.ok) {
      evaluations.data.value = result.data;
      unrefreshed.value = false;
      return;
    }
  } catch {
    // Handled below, as any other failed read.
  } finally {
    refreshing.value = false;
  }
  if (written && evaluations.data.value) {
    evaluations.data.value = withMine(evaluations.data.value, written.mine);
  }
  unrefreshed.value = true;
}

async function put(verdict: Verdict, text: string | undefined): Promise<boolean> {
  const saved = await action.perform(() =>
    api.PUT('/x/annotations/{id}/evaluations/mine', {
      ...path.value,
      body: {
        verdict,
        ...(text ? { comment: text } : {}),
        ...(props.annotationModified ? { annotationModified: props.annotationModified } : {}),
      },
    }),
  );
  if (saved === undefined) {
    if (action.problem.value?.status === 409) {
      emit('changed');
      await refresh();
    }
    return false;
  }
  await refresh({ mine: saved });
  return true;
}

/** Pressing the verdict already held withdraws it; anything else gives or changes it. */
async function choose(verdict: Verdict): Promise<void> {
  if (held.value === verdict) return withdraw();
  // A comment stays with the verdict it was written for.
  const kept = mine.value?.verdict === verdict ? mine.value.comment : undefined;
  // A draft whose verdict went stale meanwhile stays when that verdict is given again.
  const draftKept = commenting.value && mine.value?.verdict === verdict;
  if (!(await put(verdict, kept)) || draftKept) return;
  // A draft written for the earlier verdict does not carry over to this one.
  commenting.value = false;
  if (verdict === 'disagree') openComment();
}

/** Withdraws the reader's verdict, current or stale. */
async function withdraw(): Promise<void> {
  commenting.value = false;
  await action.perform(() => api.DELETE('/x/annotations/{id}/evaluations/mine', path.value));
  if (!action.problem.value) await refresh({ mine: undefined });
}

function openComment(): void {
  comment.value = mine.value?.comment ?? '';
  commenting.value = true;
}

async function saveComment(): Promise<void> {
  if (!held.value) return;
  if (await put(held.value, comment.value.trim() || undefined)) commenting.value = false;
}

const verdictLabel = (e: Evaluation) =>
  e.stale
    ? e.verdict === 'agree'
      ? 'agreed with an earlier version'
      : 'disagreed with an earlier version'
    : e.verdict === 'agree'
      ? 'agrees'
      : 'disagrees';
</script>

<template>
  <div>
    <ProblemAlert :problem="evaluations.problem.value" />
    <template v-if="evaluations.data.value">
      <div v-if="canEvaluate" class="my-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-sm aria-pressed:btn-success"
          :aria-pressed="held === 'agree'"
          :disabled="busy"
          @click="choose('agree')"
        >
          <ThumbsUp class="size-4" aria-hidden="true" />
          Agree
        </button>
        <button
          type="button"
          class="btn btn-sm aria-pressed:btn-error"
          :aria-pressed="held === 'disagree'"
          :disabled="busy"
          @click="choose('disagree')"
        >
          <ThumbsDown class="size-4" aria-hidden="true" />
          Disagree
        </button>
        <button
          v-if="held && !commenting"
          type="button"
          class="link link-primary"
          :disabled="busy"
          @click="openComment"
        >
          {{ mine?.comment ? 'Change comment' : 'Add comment' }}
        </button>
      </div>
      <p v-if="canEvaluate && mine?.stale" class="my-1 text-muted">
        You {{ mine.verdict === 'agree' ? 'agreed' : 'disagreed' }} before the last edit. Choose
        again to evaluate it as it is now.
        <button type="button" class="link link-primary" :disabled="busy" @click="withdraw">
          Withdraw your verdict
        </button>
      </p>
      <!-- Shown for a stale verdict too: a draft outlives an edit to the annotation, and is
           saved once the verdict is given again. -->
      <form
        v-if="canEvaluate && commenting && mine"
        class="my-2 grid max-w-xl gap-1.5"
        @submit.prevent="saveComment"
      >
        <label :for="`${uid}-comment`">
          {{
            mine.verdict === 'disagree' ? 'Why you disagree (optional)' : 'Why you agree (optional)'
          }}
        </label>
        <textarea
          :id="`${uid}-comment`"
          v-model="comment"
          class="textarea w-full"
          rows="3"
          maxlength="4000"
          :disabled="busy"
        ></textarea>
        <div class="flex gap-2">
          <button type="submit" class="btn btn-sm btn-primary" :disabled="busy || !held">
            Save comment
          </button>
          <button type="button" class="btn btn-sm btn-ghost" @click="commenting = false">
            Cancel
          </button>
        </div>
      </form>
      <ProblemAlert :problem="action.problem.value" />
      <p v-if="unrefreshed" class="my-1 text-muted" role="status">
        The list of evaluations could not be refreshed and may be out of date.
      </p>
      <p v-if="evaluations.data.value.items.length === 0" class="text-muted">
        Nobody has evaluated this annotation.
      </p>
      <template v-else>
        <EvaluationCounts :summary="evaluations.data.value.summary" />
        <ul class="m-0 grid list-none gap-2 p-0" aria-label="Who evaluated">
          <li
            v-for="e in evaluations.data.value.items"
            :key="e.evaluator.id"
            class="border-l-2 border-base-300 pl-3"
          >
            <NuxtLink :to="`/users/${e.evaluator.id}`">{{
              e.evaluator.displayName ?? e.evaluator.id
            }}</NuxtLink>
            {{ ' ' }}
            <span :class="e.stale ? 'text-muted' : ''">{{ verdictLabel(e) }}</span>
            {{ ' ' }}
            <span class="text-muted">{{ formatDate(e.modified) }}</span>
            <p v-if="e.comment" class="m-0 whitespace-pre-wrap wrap-anywhere">{{ e.comment }}</p>
          </li>
        </ul>
      </template>
    </template>
    <p v-else-if="evaluations.pending.value" class="text-muted">Loading…</p>
  </div>
</template>
