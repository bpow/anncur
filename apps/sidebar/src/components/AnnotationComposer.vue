<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { emptyDraft, type AnnotationDraft } from '../api/annotations';
import { toProblem, type Problem } from '@anncur/api-client';
import { useGuest } from '../guest';
import { usePostAnnotation } from '../post-annotation';
import { useAnnotationsStore } from '../stores/annotations';
import AnnotationEditor from './AnnotationEditor.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';

const guest = useGuest();
const store = useAnnotationsStore();
const post = usePostAnnotation();

type Kind = 'selection' | 'page';
const open = ref<Kind>();
const busy = ref(false);
const problem = ref<Problem>();
const draft = ref<AnnotationDraft>(emptyDraft());

const selection = computed(() => guest.selection.value);
watch(selection, (next) => {
  if (open.value === 'selection' && !next) open.value = undefined;
});

function start(kind: Kind): void {
  open.value = kind;
  problem.value = undefined;
  draft.value = emptyDraft();
}

async function save(next: AnnotationDraft): Promise<void> {
  // A selection belongs to the frame it was made in; a page note to the page itself.
  const doc = open.value === 'selection' ? selection.value?.document : guest.document.value;
  if (!doc) return;
  const target = open.value === 'selection' ? selection.value?.target : doc.uri;
  if (!target) return;
  busy.value = true;
  try {
    const created = await post(doc, next, target);
    if (open.value === 'selection') guest.clearSelection();
    // Closed before sharing so that a failed share cannot be retried as a second post.
    open.value = undefined;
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
    <div v-if="!open" class="flex flex-wrap items-center gap-2">
      <button v-if="selection" type="button" class="btn btn-primary" @click="start('selection')">
        Annotate selection
      </button>
      <button class="btn" type="button" @click="start('page')">New page note</button>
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
        v-if="open === 'selection' && selection"
        class="my-1 border-l-3 border-highlight px-2.5 py-0.5 text-muted italic wrap-anywhere"
      >
        {{ selection.quote }}
      </blockquote>
      <p v-else class="text-muted">A note on the whole page</p>
      <AnnotationEditor
        :draft="draft"
        submit-label="Post"
        :busy="busy"
        :problem="problem"
        sharing
        @save="save"
        @cancel="open = undefined"
      />
    </template>
  </section>
</template>
