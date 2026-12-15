<script setup lang="ts">
/**
 * Agree and disagree on an annotation (ADR 0050): the counts, the reader's
 * own verdict with an optional comment, and who said what. Evaluations of
 * an earlier version of the annotation are counted apart.
 */
import {
  type Annotation,
  type Evaluation,
  toProblem,
  type Problem,
  type Verdict,
} from '@anncur/api-client';
import { ThumbsDown, ThumbsUp } from '@lucide/vue';
import { computed, onUnmounted, ref, useId, watch } from 'vue';
import { useAuthStore } from '../auth/store';
import { currentUserIri } from '../current-user';
import { useAnnotationsStore } from '../stores/annotations';
import { formatTime } from '../util/time';
import HintTooltip from '@anncur/ui/HintTooltip.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';

const props = defineProps<{
  annotation: Annotation;
  /** How long to wait before asking again who is signed in, after that failed. */
  retryMs?: number;
}>();

const store = useAnnotationsStore();
const auth = useAuthStore();
const id = useId();

const busy = ref(false);
const problem = ref<Problem>();
/** Kept apart from `problem`, so that a reload of the list does not clear an action's error. */
const listProblem = ref<Problem>();
const me = ref<string>();
const commenting = ref(false);
const comment = ref('');
const listed = ref(false);
const list = ref<Evaluation[]>();

const summary = computed(() => store.evaluationsOf(props.annotation.id));
const current = computed(() => summary.value?.current ?? { agree: 0, disagree: 0 });
const stale = computed(() => summary.value?.stale ?? { agree: 0, disagree: 0 });
const total = computed(
  () => current.value.agree + current.value.disagree + stale.value.agree + stale.value.disagree,
);
const mine = computed(() => summary.value?.mine);
/** The verdict the reader holds on the annotation as it is now; a stale one has to be given again. */
const held = computed(() => (mine.value && !mine.value.stale ? mine.value.verdict : undefined));

const creatorIri = computed(() => {
  const creator = props.annotation.creator;
  return typeof creator === 'string' ? creator : (creator as { id?: string } | undefined)?.id;
});
/** Signed-in readers evaluate; the annotation's creator does not. */
const mayEvaluate = computed(
  () => auth.status === 'authenticated' && me.value !== undefined && me.value !== creatorIri.value,
);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const description = computed(() => {
  const parts = [`${current.value.agree} agree`, `${current.value.disagree} disagree`];
  return parts.join(', ');
});
const staleNote = computed(() => {
  const parts: string[] = [];
  if (stale.value.agree) parts.push(`${stale.value.agree} agreed`);
  if (stale.value.disagree) parts.push(`${stale.value.disagree} disagreed`);
  return parts.length ? `${parts.join(' and ')} with an earlier version` : '';
});

// Who is signed in decides whether the annotation is the reader's own; it changes with the
// session. Asking can fail, and without an answer nobody is offered the buttons, so it is
// asked again until it succeeds, for as long as the reader stays signed in.
let asked = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
async function resolveMe(): Promise<void> {
  const ask = ++asked;
  clearTimeout(retry);
  if (auth.status !== 'authenticated') {
    me.value = undefined;
    return;
  }
  const iri = await currentUserIri();
  // The session changed, or the card went away, while this was asked.
  if (ask !== asked) return;
  me.value = iri;
  if (iri === undefined) retry = setTimeout(() => void resolveMe(), props.retryMs ?? 5000);
}
watch(() => auth.status, resolveMe, { immediate: true });
onUnmounted(() => {
  asked++;
  clearTimeout(retry);
});

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  try {
    await action();
    problem.value = undefined;
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

/** Pressing the verdict already held withdraws it; anything else gives or changes it. */
async function choose(verdict: Verdict): Promise<void> {
  if (held.value === verdict) return withdraw();
  // A comment stays with the verdict it was written for.
  const kept = mine.value?.verdict === verdict ? mine.value.comment : undefined;
  // A draft whose verdict went stale meanwhile stays when that verdict is given again.
  const draftKept = commenting.value && mine.value?.verdict === verdict;
  await run(() =>
    store.evaluate(props.annotation.id, { verdict, ...(kept ? { comment: kept } : {}) }),
  );
  if (problem.value || draftKept) return;
  // A draft written for the earlier verdict does not carry over to this one.
  commenting.value = false;
  if (verdict === 'disagree') openComment();
}

/** Withdraws the reader's verdict, current or stale. */
function withdraw(): Promise<void> {
  commenting.value = false;
  return run(() => store.withdrawEvaluation(props.annotation.id));
}

function openComment(): void {
  comment.value = mine.value?.comment ?? '';
  commenting.value = true;
}

async function saveComment(): Promise<void> {
  const verdict = held.value;
  if (!verdict) return;
  const text = comment.value.trim();
  await run(() =>
    store.evaluate(props.annotation.id, { verdict, ...(text ? { comment: text } : {}) }),
  );
  if (!problem.value) commenting.value = false;
}

let listLoads = 0;
/** Of overlapping loads, only the latest is shown. */
async function loadList(): Promise<void> {
  const load = ++listLoads;
  try {
    const items = await store.loadEvaluations(props.annotation.id);
    if (load !== listLoads) return;
    list.value = items;
    listProblem.value = undefined;
  } catch (err) {
    if (load === listLoads) listProblem.value = toProblem(err);
  }
}

async function toggleList(): Promise<void> {
  listed.value = !listed.value;
  if (listed.value) await loadList();
}

// The open list follows what the event stream reports. The count of events is watched
// with the summary because a change to someone else's comment leaves the summary as it was.
// Loading the list sets the summary to what it already is, so this does not run again.
const reported = computed(() => store.evaluationEvents.get(props.annotation.id) ?? 0);
watch([summary, reported], ([now, events], [before, eventsBefore]) => {
  if (!listed.value) return;
  if (events === eventsBefore && JSON.stringify(now) === JSON.stringify(before)) return;
  if (total.value === 0) {
    listed.value = false;
    list.value = undefined;
  } else void loadList();
});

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
  <!-- A group, not a region: every card has one, and landmarks must be told apart by name. -->
  <div
    v-if="mayEvaluate || total > 0"
    class="mt-1.5 text-[0.9em]"
    role="group"
    aria-label="Evaluations"
  >
    <div class="flex flex-wrap items-center gap-1">
      <template v-if="mayEvaluate">
        <HintTooltip :text="held === 'agree' ? 'Withdraw your agreement' : 'Agree'">
          <button
            type="button"
            class="btn btn-sm btn-square btn-ghost text-muted hover:text-base-content aria-pressed:bg-base-200 aria-pressed:text-success"
            aria-label="Agree"
            :aria-pressed="held === 'agree'"
            :aria-describedby="`${id}-counts`"
            :disabled="busy"
            @click="choose('agree')"
          >
            <ThumbsUp class="size-4" aria-hidden="true" />
          </button>
        </HintTooltip>
        <!-- Beside the button, not in it: text inside would have to be part of its name. -->
        <span class="mr-1.5 text-muted" aria-hidden="true">{{ current.agree }}</span>
        <HintTooltip :text="held === 'disagree' ? 'Withdraw your disagreement' : 'Disagree'">
          <button
            type="button"
            class="btn btn-sm btn-square btn-ghost text-muted hover:text-base-content aria-pressed:bg-base-200 aria-pressed:text-error"
            aria-label="Disagree"
            :aria-pressed="held === 'disagree'"
            :aria-describedby="`${id}-counts`"
            :disabled="busy"
            @click="choose('disagree')"
          >
            <ThumbsDown class="size-4" aria-hidden="true" />
          </button>
        </HintTooltip>
        <!-- Beside the button, not in it: text inside would have to be part of its name. -->
        <span class="mr-1.5 text-muted" aria-hidden="true">{{ current.disagree }}</span>
        <span :id="`${id}-counts`" class="sr-only">{{ description }}</span>
      </template>
      <p v-else class="m-0 flex items-center gap-2 text-muted">
        <span class="flex items-center gap-1">
          <ThumbsUp class="size-4" aria-hidden="true" />
          <span aria-hidden="true">{{ current.agree }}</span>
        </span>
        <span class="flex items-center gap-1">
          <ThumbsDown class="size-4" aria-hidden="true" />
          <span aria-hidden="true">{{ current.disagree }}</span>
        </span>
        <span class="sr-only">{{ description }}</span>
      </p>
      <button
        v-if="held && !commenting"
        type="button"
        class="link link-primary ml-1.5"
        :disabled="busy"
        @click="openComment"
      >
        {{ mine?.comment ? 'Change comment' : 'Add comment' }}
      </button>
      <button
        v-if="total > 0"
        type="button"
        class="link link-primary ml-1.5"
        :aria-expanded="listed"
        :aria-controls="`${id}-list`"
        @click="toggleList"
      >
        {{ plural(total, 'evaluation', 'evaluations') }}
      </button>
    </div>

    <p v-if="staleNote" class="m-0 mt-0.5 text-muted">{{ staleNote }}</p>
    <p v-if="mayEvaluate && mine?.stale" class="m-0 mt-0.5 text-muted">
      You {{ mine.verdict === 'agree' ? 'agreed' : 'disagreed' }} before the last edit. Choose again
      to evaluate it as it is now.
      <button type="button" class="link link-primary" :disabled="busy" @click="withdraw">
        Withdraw your verdict
      </button>
    </p>

    <form v-if="commenting && mine" class="mt-1.5 grid gap-1.5" @submit.prevent="saveComment">
      <label :for="`${id}-comment`">
        {{
          mine.verdict === 'disagree' ? 'Why you disagree (optional)' : 'Why you agree (optional)'
        }}
      </label>
      <textarea
        :id="`${id}-comment`"
        v-model="comment"
        class="textarea textarea-sm w-full"
        rows="2"
        maxlength="4000"
        :disabled="busy"
      ></textarea>
      <div class="flex gap-1.5">
        <button type="submit" class="btn btn-sm btn-primary" :disabled="busy || !held">
          Save comment
        </button>
        <button type="button" class="btn btn-sm btn-ghost" @click="commenting = false">
          Cancel
        </button>
      </div>
    </form>

    <ProblemAlert v-if="problem" :problem="problem" />
    <ProblemAlert v-if="listed && listProblem" :problem="listProblem" />

    <ul
      v-if="listed && list"
      :id="`${id}-list`"
      class="m-0 mt-1.5 grid list-none gap-1 border-l-2 border-base-300 p-0 pl-2.5"
      aria-label="Who evaluated"
    >
      <li v-for="e in list" :key="e.evaluator.id">
        <span class="font-semibold">{{ e.evaluator.displayName ?? 'Unknown' }}</span>
        {{ ' ' }}
        <span :class="e.stale ? 'text-muted' : ''">{{ verdictLabel(e) }}</span>
        {{ ' ' }}
        <time :datetime="e.modified" class="text-muted">{{ formatTime(e.modified) }}</time>
        <p v-if="e.comment" class="m-0 whitespace-pre-wrap wrap-anywhere">{{ e.comment }}</p>
      </li>
    </ul>
  </div>
</template>
