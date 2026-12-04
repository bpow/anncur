<script setup lang="ts">
import { type Annotation, toProblem, type Problem } from '@anncur/api-client';
import { Pencil, Reply, Trash2, UserPlus } from '@lucide/vue';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  ToolbarButton,
  ToolbarRoot,
} from 'reka-ui';
import { computed, ref } from 'vue';
import {
  anchoringOf,
  annotationUuid,
  commentOf,
  creatorOf,
  linkedIris,
  quoteOf,
  structuredBodies,
  tagsOf,
} from '@anncur/model';
import {
  buildInput,
  can,
  draftOf,
  isEdited,
  rebuildInput,
  repairInput,
  splitInputs,
  withEditor,
  type AnnotationDraft,
} from '../api/annotations';
import { useAuthStore } from '../auth/store';
import { currentUserIri } from '../current-user';
import { useGuest } from '../guest';
import { linkFieldOf, linkLabels } from '../profiles/links';
import { useAnnotationsStore } from '../stores/annotations';
import { useProfilesStore } from '../stores/profiles';
import { markdown } from '../util/lazy-markdown';
import { formatTime } from '../util/time';
import AnchoringBadge from './AnchoringBadge.vue';
import ConfirmDialog from '@anncur/ui/ConfirmDialog.vue';
import HintTooltip from './HintTooltip.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import { AnnotationEditor, SharingPanel } from './lazy';
import StructuredBodyView from './StructuredBodyView.vue';

const props = defineProps<{ annotation: Annotation; reply?: boolean }>();

const store = useAnnotationsStore();
const profiles = useProfilesStore();
const auth = useAuthStore();
const guest = useGuest();

type Mode = 'view' | 'edit' | 'reply' | 'share';
const mode = ref<Mode>('view');
const busy = ref(false);
const problem = ref<Problem>();
const etag = ref<string>();
const editDraft = ref<AnnotationDraft>(draftOf(props.annotation));
const replyDraft = ref<AnnotationDraft>({ text: '', tags: [] });

const quote = computed(() => quoteOf(props.annotation));
const creator = computed(() => creatorOf(props.annotation));
const comment = computed(() => commentOf(props.annotation));
const commentHtml = computed(() =>
  comment.value && markdown.value ? markdown.value(comment.value) : '',
);
const tags = computed(() => tagsOf(props.annotation));
const structured = computed(() => structuredBodies(props.annotation));
const anchoring = computed(
  () => guest.anchoring.value.get(props.annotation.id) ?? anchoringOf(props.annotation),
);
const hovered = computed(() => guest.hovered.value.includes(props.annotation.id));
/** Made on another site and not sent to this page (ADR 0025). */
const withheld = computed(() => guest.withheld.value.get(props.annotation.id));
const repairable = computed(
  () =>
    !props.reply &&
    !withheld.value &&
    (anchoring.value === 'orphaned' || anchoring.value === 'ambiguous') &&
    can(props.annotation, 'update') &&
    guest.selection.value !== undefined,
);

/** A fact that names several linked annotations can have one of them split off (ADR 0035). */
const splittable = computed(() => {
  if (props.reply || !can(props.annotation, 'update') || !can(props.annotation, 'share')) return;
  for (const body of structured.value) {
    const profile = profiles.byIri(body.profile);
    const field = profile && linkFieldOf(profile);
    if (!field?.link || !field.multiple) continue;
    const value = body.value;
    const ids = linkedIris(
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value[field.name]
        : undefined,
    );
    if (ids.length < 2) continue;
    const labels = linkLabels(store.all, field.link);
    return {
      field: field.name,
      choices: ids.map((id) => ({ id, label: labels.get(id) ?? 'one not on this page' })),
    };
  }
  return undefined;
});

/**
 * The copy is made and shared like the original before the original changes, so a failure
 * part way leaves the individual named twice rather than not at all.
 */
async function splitOff(iri: string): Promise<void> {
  const target = splittable.value;
  if (!target) return;
  busy.value = true;
  try {
    const current = await store.fetch(props.annotation.id);
    if (!current.etag) throw new Error('the server sent no ETag');
    const { kept, split } = splitInputs(
      current.annotation,
      target.field,
      iri,
      await currentUserIri(),
    );
    const acl = await store.aclOf(props.annotation.id);
    const created = await store.create(split, store.documentOf.get(props.annotation.id));
    await store.share(created.annotation.id, acl);
    await store.update(props.annotation.id, kept, current.etag);
    problem.value = undefined;
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

/** Focus leaving the card altogether un-emphasises its highlight. */
function onFocusOut(event: FocusEvent): void {
  const card = event.currentTarget as HTMLElement;
  if (!(event.relatedTarget instanceof Node) || !card.contains(event.relatedTarget)) {
    guest.focus([]);
  }
}

function setMode(next: Mode): void {
  mode.value = mode.value === next ? 'view' : next;
  problem.value = undefined;
}

async function beginEdit(): Promise<void> {
  if (mode.value === 'edit') return setMode('view');
  await reloadForEdit();
  mode.value = 'edit';
}

async function reloadForEdit(): Promise<void> {
  busy.value = true;
  try {
    const current = await store.fetch(props.annotation.id);
    etag.value = current.etag;
    editDraft.value = draftOf(current.annotation);
    problem.value = undefined;
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

async function saveEdit(draft: AnnotationDraft): Promise<void> {
  if (!etag.value) return;
  busy.value = true;
  try {
    const structuredPurpose = draft.structured
      ? profiles.purposeOf(draft.structured.profile)
      : undefined;
    const structured =
      draft.structured &&
      (await withEditor(draftOf(props.annotation).structured, draft.structured, currentUserIri));
    const input = rebuildInput(
      props.annotation,
      { ...draft, ...(structured ? { structured } : {}) },
      {
        ...(structuredPurpose ? { structuredPurpose } : {}),
      },
    );
    await store.update(props.annotation.id, input, etag.value);
    mode.value = 'view';
    problem.value = undefined;
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

async function saveReply(draft: AnnotationDraft): Promise<void> {
  busy.value = true;
  try {
    const structuredPurpose = draft.structured
      ? profiles.purposeOf(draft.structured.profile)
      : undefined;
    const created = await store.create(
      buildInput(draft, props.annotation.id, {
        reply: true,
        ...(structuredPurpose ? { structuredPurpose } : {}),
      }),
    );
    replyDraft.value = { text: '', tags: [] };
    // Back to view before sharing so that a failed share cannot be retried as a second reply.
    mode.value = 'view';
    problem.value = undefined;
    if (draft.acl) await store.share(created.annotation.id, draft.acl);
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

async function remove(): Promise<void> {
  busy.value = true;
  try {
    const current = await store.fetch(props.annotation.id);
    if (!current.etag) throw new Error('the server sent no ETag');
    await store.destroy(props.annotation.id, current.etag);
    guest.unanchor([props.annotation.id]);
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

async function repair(): Promise<void> {
  const selection = guest.selection.value;
  if (!selection?.target.selector) return;
  busy.value = true;
  try {
    const current = await store.fetch(props.annotation.id);
    if (!current.etag) throw new Error('the server sent no ETag');
    const updated = await store.update(
      props.annotation.id,
      repairInput(current.annotation, selection.target.selector),
      current.etag,
    );
    guest.clearSelection();
    guest.anchor(
      [
        {
          id: updated.annotation.id,
          target: updated.annotation.target,
          public: updated.annotation.public === true,
        },
      ],
      store.documentOf.get(props.annotation.id),
    );
    problem.value = undefined;
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <article
    :id="`annotation-${annotationUuid(annotation.id)}`"
    class="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary forced-colors:focus-visible:outline-[Highlight]"
    :class="[
      reply
        ? 'rounded-none border-l-2 border-base-300 px-3 py-1.5'
        : 'rounded-box border bg-base-100 px-3 py-2.5',
      !reply &&
        (hovered
          ? 'hovered border-primary forced-colors:outline-2 forced-colors:outline-[Highlight]'
          : 'border-base-300'),
    ]"
    tabindex="-1"
    :aria-label="`${reply ? 'Reply' : 'Annotation'} by ${creator.name}`"
    @mouseenter="guest.focus([annotation.id])"
    @mouseleave="guest.focus([])"
    @focusin="guest.focus([annotation.id])"
    @focusout="onFocusOut"
  >
    <header class="flex flex-wrap items-baseline gap-2 text-[0.9em]">
      <span class="font-semibold">{{ creator.name }}</span>
      <time :datetime="annotation.created" class="text-muted">{{
        formatTime(annotation.created)
      }}</time>
      <HintTooltip v-if="isEdited(annotation)" :text="`Edited ${formatTime(annotation.modified)}`">
        <span class="text-muted" tabindex="0">(edited)</span>
      </HintTooltip>
      <HintTooltip
        v-if="!reply && withheld"
        :text="`Made on ${withheld.source}; not highlighted on this page`"
      >
        <span class="badge badge-sm badge-ghost text-muted" tabindex="0"
          >from {{ withheld.source }}</span
        >
      </HintTooltip>
      <AnchoringBadge v-else-if="!reply" :state="anchoring" />
    </header>

    <blockquote v-if="quote && !reply" class="my-1.5 border-l-3 border-highlight">
      <HintTooltip text="Show in the page">
        <button
          type="button"
          class="block w-full cursor-pointer px-2.5 py-0.5 text-left italic wrap-anywhere"
          @click="guest.scrollTo(annotation.id)"
        >
          {{ quote }}
        </button>
      </HintTooltip>
    </blockquote>

    <template v-if="mode === 'edit'">
      <AnnotationEditor
        :draft="editDraft"
        :busy="busy"
        :problem="problem"
        @save="saveEdit"
        @cancel="setMode('view')"
        @reload="reloadForEdit"
      />
    </template>
    <template v-else>
      <!-- eslint-disable-next-line vue/no-v-html -- markdown-it escapes raw HTML (util/markdown.ts) -->
      <div v-if="commentHtml" class="comment my-1 wrap-anywhere" v-html="commentHtml"></div>
      <p v-else-if="comment" class="my-1 wrap-anywhere whitespace-pre-wrap">{{ comment }}</p>
      <StructuredBodyView v-for="(body, i) in structured" :key="i" :body="body" />
      <ul v-if="tags.length" class="my-1 flex flex-wrap gap-1" aria-label="Tags">
        <li v-for="tag in tags" :key="tag" class="badge badge-sm badge-soft badge-primary">
          {{ tag }}
        </li>
      </ul>
      <ProblemAlert v-if="problem" :problem="problem" />
    </template>

    <ToolbarRoot
      v-if="auth.status === 'authenticated' && mode !== 'edit'"
      class="mt-1.5 flex items-center gap-1"
      aria-label="Actions"
    >
      <HintTooltip text="Reply">
        <ToolbarButton
          class="btn btn-sm btn-square btn-ghost text-muted hover:text-base-content aria-expanded:bg-base-200 aria-expanded:text-base-content"
          aria-label="Reply"
          :disabled="busy"
          :aria-expanded="mode === 'reply'"
          @click="setMode('reply')"
        >
          <Reply class="size-4" aria-hidden="true" />
        </ToolbarButton>
      </HintTooltip>
      <HintTooltip v-if="can(annotation, 'update')" text="Edit">
        <ToolbarButton
          class="btn btn-sm btn-square btn-ghost text-muted hover:text-base-content aria-expanded:bg-base-200 aria-expanded:text-base-content"
          aria-label="Edit"
          :disabled="busy"
          @click="beginEdit"
        >
          <Pencil class="size-4" aria-hidden="true" />
        </ToolbarButton>
      </HintTooltip>
      <HintTooltip v-if="can(annotation, 'share')" text="Share">
        <ToolbarButton
          class="btn btn-sm btn-square btn-ghost text-muted hover:text-base-content aria-expanded:bg-base-200 aria-expanded:text-base-content"
          aria-label="Share"
          :disabled="busy"
          :aria-expanded="mode === 'share'"
          @click="setMode('share')"
        >
          <UserPlus class="size-4" aria-hidden="true" />
        </ToolbarButton>
      </HintTooltip>
      <ConfirmDialog
        v-if="can(annotation, 'delete')"
        title="Delete this annotation?"
        description="This cannot be undone."
        action="Delete"
        @confirm="remove"
      >
        <HintTooltip text="Delete">
          <ToolbarButton
            class="btn btn-sm btn-square btn-ghost text-muted hover:text-error"
            aria-label="Delete"
            :disabled="busy"
          >
            <Trash2 class="size-4" aria-hidden="true" />
          </ToolbarButton>
        </HintTooltip>
      </ConfirmDialog>
      <DropdownMenuRoot v-if="splittable">
        <!-- The menu's trigger outside the tooltip: inside it, the trigger would anchor the tooltip, not the menu. -->
        <DropdownMenuTrigger as-child>
          <HintTooltip text="Split off one of the linked annotations">
            <ToolbarButton class="link link-primary ml-1.5 text-[0.9em]" :disabled="busy"
              >Split…</ToolbarButton
            >
          </HintTooltip>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent
            class="z-10 min-w-40 rounded-box border border-base-300 bg-base-100 p-1 shadow-md"
            align="start"
          >
            <DropdownMenuItem
              v-for="choice in splittable.choices"
              :key="choice.id"
              class="cursor-default rounded-field px-2.5 py-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary forced-colors:focus-visible:outline-[Highlight] data-highlighted:bg-base-200"
              @select="splitOff(choice.id)"
            >
              Split off {{ choice.label }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenuRoot>
      <ToolbarButton
        v-if="repairable"
        class="link link-primary ml-1.5 text-[0.9em]"
        :disabled="busy"
        @click="repair"
      >
        Repair with selection
      </ToolbarButton>
    </ToolbarRoot>

    <AnnotationEditor
      v-if="mode === 'reply'"
      :draft="replyDraft"
      submit-label="Reply"
      placeholder="Write a reply"
      :busy="busy"
      sharing
      :problem="problem"
      @save="saveReply"
      @cancel="setMode('view')"
    />
    <SharingPanel
      v-if="mode === 'share'"
      :annotation-id="annotationUuid(annotation.id)"
      :creator-id="creator.userId"
    />
  </article>
</template>

<style scoped>
/* Comments rendered from Markdown, whose elements carry no classes. */
.comment :deep(> :first-child) {
  margin-top: 0;
}

.comment :deep(> :last-child) {
  margin-bottom: 0;
}

.comment :deep(:is(p, ul, ol, pre, blockquote, table, h1, h2, h3, h4, h5, h6)) {
  margin: 0.4rem 0;
}

.comment :deep(:is(h1, h2, h3, h4, h5, h6)) {
  font-size: 1em;
  font-weight: 600;
}

.comment :deep(:is(ul, ol)) {
  padding-left: 1.4rem;
  list-style: revert;
}

.comment :deep(li.task-item) {
  list-style: none;
}

.comment :deep(input.task) {
  margin: 0 0.3rem 0 -1.2rem;
  vertical-align: middle;
}

.comment :deep(code) {
  font-family: ui-monospace, monospace;
  font-size: 0.9em;
  background: var(--color-base-200);
  border-radius: 3px;
  padding: 0.05rem 0.25rem;
}

.comment :deep(pre) {
  background: var(--color-base-200);
  border-radius: 4px;
  padding: 0.4rem 0.6rem;
  overflow-x: auto;
}

.comment :deep(pre code) {
  background: none;
  padding: 0;
}

.comment :deep(blockquote) {
  border-left: 3px solid var(--color-base-300);
  padding-left: 0.6rem;
  color: var(--color-muted);
}

.comment :deep(table) {
  display: block;
  overflow-x: auto;
  border-collapse: collapse;
}

.comment :deep(:is(th, td)) {
  border: 1px solid var(--color-base-300);
  padding: 0.15rem 0.4rem;
}

.comment :deep(a) {
  color: var(--color-primary);
}
</style>
