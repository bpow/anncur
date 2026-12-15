<script setup lang="ts">
import { toProblem, type AclEntry, type Problem } from '@anncur/api-client';
import { individualProfile, quoteOf, type JsonValue, type StructuredBody } from '@anncur/model';
import { computed, ref } from 'vue';
import type { AnnotationDraft } from '../api/annotations';
import { useGuest } from '../guest';
import { draftOf, useBatchesStore, type ReviewItem } from '../stores/batches';
import { namesOf } from '../stores/mentions';
import MentionsToggle from './MentionsToggle.vue';
import { AnnotationEditor } from './lazy';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import StructuredBodyView from './StructuredBodyView.vue';

const props = defineProps<{
  review: ReviewItem;
  /** Pending items this one links to, saved with it so that the link resolves. */
  needs: ReviewItem[];
  /** Grants a saved annotation starts with: read for the batch's group. */
  acl: AclEntry[];
  /** An annotation on the page that already says the same. */
  duplicate?: boolean;
  /** Saving waits until it is known whether the page already has an annotation that says this. */
  held: boolean;
}>();

const guest = useGuest();
const batches = useBatchesStore();

const editing = ref(false);
const busy = ref(false);
const problem = ref<Problem>();

const quote = computed(() => quoteOf({ target: props.review.target }) ?? '');
const body = computed<StructuredBody>(() => ({
  type: 'StructuredBody',
  profile: props.review.item.body.profile,
  value: props.review.item.body.value as JsonValue,
}));
const draft = computed<AnnotationDraft>(() => ({ ...draftOf(props.review), acl: props.acl }));
const state = computed(() => guest.anchoring.value.get(props.review.key));
// A suggested individual's label and aliases, to check in the page before accepting it (ADR 0052).
const names = computed(() =>
  body.value.profile === individualProfile.iri ? namesOf(body.value.value) : [],
);

async function run(work: () => Promise<unknown>): Promise<void> {
  busy.value = true;
  try {
    await work();
    problem.value = undefined;
    editing.value = false;
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

const save = (next: AnnotationDraft) =>
  run(() => batches.accept(guest, [{ item: props.review, draft: next }]));
const reject = () => run(() => batches.reject(guest, props.review));
</script>

<template>
  <li
    class="suggestion mb-2 list-none rounded-box border border-dashed border-primary px-3 py-2"
    :aria-label="`Suggestion: ${quote}`"
    @mouseenter="guest.focus([review.key])"
    @mouseleave="guest.focus([])"
  >
    <blockquote
      class="mb-1.5 border-l-3 border-dashed border-primary px-2.5 py-0.5 italic wrap-anywhere"
    >
      <button
        type="button"
        class="cursor-pointer text-left hover:underline"
        title="Show in the page"
        @click="guest.scrollTo(review.key)"
      >
        {{ quote }}
      </button>
    </blockquote>
    <p v-if="state && state !== 'anchored'" class="my-1 text-[0.85em] text-muted">
      Not found on this page as it is now. Reject it, or save it and repair its anchor with a
      selection.
    </p>
    <p v-if="duplicate" class="my-1 text-[0.85em] text-muted">
      An annotation on this page already says this.
    </p>
    <template v-if="!editing">
      <StructuredBodyView :body="body" />
      <div class="mt-1.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-sm btn-primary"
          :disabled="busy || held"
          @click="editing = true"
        >
          Review and save
        </button>
        <button class="btn btn-sm" type="button" :disabled="busy || held" @click="save(draft)">
          Accept as-is
        </button>
        <button class="btn btn-sm" type="button" :disabled="busy" @click="reject">Reject</button>
        <MentionsToggle
          :owner="review.key"
          :names="names"
          :document-uri="guest.document.value?.uri"
          :label="names[0] ?? 'this individual'"
        />
      </div>
      <p v-if="needs.length" class="my-1 text-[0.85em] text-muted">
        Saving it also saves the suggestion{{ needs.length > 1 ? 's' : '' }} it links to.
      </p>
    </template>
    <AnnotationEditor
      v-else
      :draft="draft"
      submit-label="Save annotation"
      :busy="busy"
      :held="held"
      :problem="problem"
      sharing
      @save="save"
      @cancel="editing = false"
    />
    <ProblemAlert v-if="!editing" :problem="problem" />
    <slot />
  </li>
</template>
