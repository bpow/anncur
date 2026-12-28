<script setup lang="ts">
import type { OneOrMany, Target } from '@anncur/model';
import { computed, ref, shallowRef } from 'vue';
import { emptyDraft, type AnnotationDraft } from '../api/annotations';
import { toProblem, type Problem } from '@anncur/api-client';
import { useGuest, type DocumentSelection, type GuestDocument } from '../guest';
import { usePostAnnotation } from '../post-annotation';
import { useAnnotationsStore } from '../stores/annotations';
import { AnnotationEditor } from './lazy';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';

const guest = useGuest();
const store = useAnnotationsStore();
const post = usePostAnnotation();

/** What the open editor's draft is about. */
interface Subject {
  document: GuestDocument;
  target: OneOrMany<Target>;
  /** The selected text; undefined for a note on the whole page. */
  quote?: string;
}

/**
 * Set while the editor is open. Kept apart from the page's selection, which
 * changes whenever the reader clicks or copies something in the page: that
 * must neither lose the draft nor move it to another passage.
 */
const subject = shallowRef<Subject>();
const busy = ref(false);
const problem = ref<Problem>();
const draft = ref<AnnotationDraft>(emptyDraft());

const selection = computed(() => guest.selection.value);
const isSubject = (s: DocumentSelection): boolean =>
  s.document.uri === subject.value?.document.uri &&
  JSON.stringify(s.target) === JSON.stringify(subject.value.target);
/** A selection made since the editor opened, which the draft can be moved to. */
const newSelection = computed(() =>
  subject.value?.quote !== undefined && selection.value && !isSubject(selection.value)
    ? selection.value
    : undefined,
);
/** The page a note is about, named once the reader has moved on to another. */
const earlierPage = computed(() => {
  const doc = subject.value?.document;
  return doc && doc.uri !== guest.document.value?.uri ? (doc.title ?? doc.uri) : undefined;
});

// A selection belongs to the frame it was made in; a page note to the page itself.
const about = ({ document, target, quote }: DocumentSelection): Subject => ({
  document,
  target,
  quote,
});

function start(next: Subject): void {
  subject.value = next;
  problem.value = undefined;
  draft.value = emptyDraft();
}

function startPageNote(): void {
  const doc = guest.document.value;
  if (doc) start({ document: doc, target: doc.uri });
}

async function save(next: AnnotationDraft): Promise<void> {
  const current = subject.value;
  if (!current) return;
  busy.value = true;
  try {
    const created = await post(current.document, next, current.target);
    // Text selected while writing is left alone: it may be the next annotation.
    if (selection.value && isSubject(selection.value)) guest.clearSelection();
    // Closed before sharing so that a failed share cannot be retried as a second post.
    subject.value = undefined;
    problem.value = undefined;
    if (next.acl) await store.share(created.annotation.id, next.acl);
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section
    class="mb-3 rounded-box border border-dashed border-base-300 px-3 py-2"
    aria-label="New annotation"
  >
    <div v-if="!subject" class="flex flex-wrap items-center gap-2">
      <button
        v-if="selection"
        type="button"
        class="btn btn-primary"
        @click="start(about(selection))"
      >
        Annotate selection
      </button>
      <button class="btn" type="button" @click="startPageNote">New page note</button>
      <blockquote
        v-if="selection"
        class="my-1 basis-full border-l-3 border-highlight px-2.5 py-0.5 text-muted italic wrap-anywhere"
      >
        {{ selection.quote }}
      </blockquote>
      <ProblemAlert :problem="problem" />
    </div>
    <template v-else>
      <blockquote
        v-if="subject.quote !== undefined"
        class="my-1 border-l-3 border-highlight px-2.5 py-0.5 text-muted italic wrap-anywhere"
      >
        {{ subject.quote }}
      </blockquote>
      <p v-else class="text-muted">
        A note on the whole page<template v-if="earlierPage">: {{ earlierPage }}</template>
      </p>
      <div v-if="newSelection" class="my-1 flex items-center gap-2 text-[0.9em] text-muted">
        <button
          type="button"
          class="btn btn-sm shrink-0"
          :disabled="busy"
          @click="subject = about(newSelection)"
        >
          Use new selection
        </button>
        <span class="truncate italic">{{ newSelection.quote }}</span>
      </div>
      <AnnotationEditor
        :draft="draft"
        submit-label="Post"
        :busy="busy"
        :problem="problem"
        sharing
        @save="save"
        @cancel="subject = undefined"
      />
    </template>
  </section>
</template>
