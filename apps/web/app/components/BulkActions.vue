<script setup lang="ts">
import type { BulkResult, Group, PrincipalRef } from '@anncur/api-client';
import { useElementSize, useIntersectionObserver } from '@vueuse/core';
import { computed, ref, useTemplateRef, watch } from 'vue';
import { useApi } from '../api/client';
import { useAction } from '../composables/request';
import ConfirmDialog from './ConfirmDialog.vue';
import PrincipalPicker from './PrincipalPicker.vue';
import ProblemAlert from './ProblemAlert.vue';

/**
 * Bulk actions on the selected annotations: delete and restore, share and
 * move between groups (ADR 0042), tags, term replacement, export, and
 * transfer for administrators (ADR 0043).
 */
const props = defineProps<{
  ids: string[];
  /** The selection comes from the deleted annotations: only restore applies. */
  deleted?: boolean;
  /** The caller's groups, to share with or move between. */
  groups: Group[];
  /** The group the results are filtered by, offered as the group to move from. */
  fromGroup?: string;
  /** The term the results are filtered by, offered as the term to replace. */
  fromTerm?: string;
  /** Whether the caller is an administrator, who may transfer annotations. */
  admin?: boolean;
}>();
const emit = defineEmits<{ done: [] }>();

const api = useApi();
const action = useAction();

const target = ref('');
const from = ref(props.fromGroup ?? '');
const allowEdit = ref(false);
watch(
  () => props.fromGroup,
  (g) => (from.value = g ?? ''),
);

const tagText = ref('');
const tagList = computed(() => [
  ...new Set(
    tagText.value
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t !== ''),
  ),
]);

const termFrom = ref(props.fromTerm ?? '');
const termTo = ref('');
const termLabel = ref('');
watch(
  () => props.fromTerm,
  (t) => (termFrom.value = t ?? ''),
);

const newOwner = ref<PrincipalRef | null>(null);

const result = ref<BulkResult | null>(null);
/** What the last delete removed, so that it can be undone. */
const undoable = ref<string[]>([]);

const REASONS: Record<string, string> = {
  'not-found': 'not found',
  forbidden: 'not permitted',
  deleted: 'already deleted',
  'not-deleted': 'not deleted',
  unchanged: 'unchanged',
};
const summary = computed(() => {
  const r = result.value;
  if (!r) return '';
  const counts = new Map<string, number>();
  for (const s of r.skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  const skipped = [...counts].map(([reason, n]) => `${n} ${REASONS[reason] ?? reason}`);
  return [`${r.done.length} done`, ...skipped].join(', ');
});

function finish(r: BulkResult | undefined): void {
  if (!r) return;
  result.value = r;
  emit('done');
}

async function remove(): Promise<void> {
  const r = await action.perform(() =>
    api.POST('/x/annotations/bulk-delete', { body: { ids: props.ids } }),
  );
  if (r) undoable.value = r.done;
  finish(r);
}

async function restore(ids: string[]): Promise<void> {
  const r = await action.perform(() => api.POST('/x/annotations/bulk-restore', { body: { ids } }));
  if (r) undoable.value = [];
  finish(r);
}

const grants = () => [
  { principal: target.value, permission: 'read' as const },
  ...(allowEdit.value ? [{ principal: target.value, permission: 'update' as const }] : []),
];

async function share(): Promise<void> {
  finish(
    await action.perform(() =>
      api.POST('/x/annotations/bulk-acl', { body: { ids: props.ids, grant: grants() } }),
    ),
  );
}

async function move(): Promise<void> {
  finish(
    await action.perform(() =>
      api.POST('/x/annotations/bulk-acl', {
        body: { ids: props.ids, revoke: [{ principal: from.value }], grant: grants() },
      }),
    ),
  );
}

async function tags(change: 'add' | 'remove'): Promise<void> {
  const r = await action.perform(() =>
    api.POST('/x/annotations/bulk-tags', { body: { ids: props.ids, [change]: tagList.value } }),
  );
  if (r) tagText.value = '';
  finish(r);
}

async function replaceTerm(): Promise<void> {
  const label = termLabel.value.trim();
  const r = await action.perform(() =>
    api.POST('/x/annotations/bulk-replace-term', {
      body: {
        ids: props.ids,
        from: termFrom.value.trim(),
        to: { id: termTo.value.trim(), ...(label ? { label } : {}) },
      },
    }),
  );
  finish(r);
}

function pickOwner(principal: PrincipalRef): Promise<boolean> {
  newOwner.value = principal;
  return Promise.resolve(true);
}

async function transfer(): Promise<void> {
  const to = newOwner.value;
  if (!to) return;
  const r = await action.perform(() =>
    api.POST('/x/annotations/bulk-transfer', { body: { ids: props.ids, to: to.id } }),
  );
  if (r) newOwner.value = null;
  finish(r);
}

const EXPORTS = {
  jsonld: { type: 'application/ld+json', file: 'annotations.jsonld' },
  tsv: { type: 'text/tab-separated-values', file: 'annotations.tsv' },
} as const;

/** Fetches the export and hands it to the browser as a download. */
async function exportAs(format: keyof typeof EXPORTS): Promise<void> {
  const text = await action.perform(() =>
    api.POST('/x/annotations/export', { body: { ids: props.ids, format }, parseAs: 'text' }),
  );
  if (text === undefined) return;
  const url = URL.createObjectURL(new Blob([text], { type: EXPORTS[format].type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = EXPORTS[format].file;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * While the bar is stuck to the top of the window, only its first row shows,
 * unless the curator asks for the rest, so that it doesn't cover the results.
 */
const stuck = ref(false);
const expanded = ref(false);
const compact = computed(() => stuck.value && !expanded.value);
const bar = useTemplateRef<HTMLElement>('bar');
useIntersectionObserver(useTemplateRef('sentinel'), ([entry]) => {
  const nowStuck = !!entry && !entry.isIntersecting && entry.boundingClientRect.top < 0;
  if (nowStuck && !stuck.value) fullHeight.value = bar.value?.offsetHeight ?? 0;
  stuck.value = nowStuck;
  if (!stuck.value) expanded.value = false;
});
/*
 * Collapsing shortens the page, and the browser's scroll anchoring then scrolls back up by as
 * much, which brings the sentinel back into view and expands the bar again. A spacer below it
 * keeps the page's height while it is collapsed.
 */
const fullHeight = ref(0);
const { height } = useElementSize(bar, undefined, { box: 'border-box' });
const spacer = computed(() => (compact.value ? Math.max(0, fullHeight.value - height.value) : 0));

const count = computed(() => `${props.ids.length} annotation${props.ids.length === 1 ? '' : 's'}`);
</script>

<template>
  <div ref="sentinel" aria-hidden="true"></div>
  <section
    v-if="ids.length > 0 || result"
    ref="bar"
    class="bulk card"
    :class="{ compact }"
    aria-label="Bulk actions"
  >
    <div v-if="ids.length > 0" class="row">
      <strong>{{ count }} selected</strong>
      <button
        v-if="deleted"
        type="button"
        class="primary"
        :disabled="action.busy.value"
        @click="restore(ids)"
      >
        Restore
      </button>
      <template v-else>
        <ConfirmDialog
          title="Delete annotations"
          :description="`Delete ${count}? You can undo this right after.`"
          action="Delete"
          @confirm="remove"
        >
          <button type="button" class="danger" :disabled="action.busy.value">Delete</button>
        </ConfirmDialog>
        <button type="button" :disabled="action.busy.value" @click="exportAs('jsonld')">
          Export JSON-LD
        </button>
        <button type="button" :disabled="action.busy.value" @click="exportAs('tsv')">
          Export TSV
        </button>
        <button
          v-if="stuck"
          type="button"
          class="link more"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          {{ expanded ? 'Fewer actions' : 'More actions' }}
        </button>
      </template>
    </div>
    <div v-if="ids.length > 0 && !deleted" v-show="!compact" class="rest">
      <div class="row" role="group" aria-label="Sharing">
        <label class="field">
          Group
          <select v-model="target" aria-label="Group to share with">
            <option value="" disabled>choose…</option>
            <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
          </select>
        </label>
        <label class="inline"> <input v-model="allowEdit" type="checkbox" /> may edit </label>
        <button type="button" :disabled="!target || action.busy.value" @click="share">Share</button>
        <label class="field">
          Move from
          <select v-model="from" aria-label="Group to move from">
            <option value="" disabled>choose…</option>
            <option v-for="g in groups" :key="g.id" :value="g.id" :disabled="g.id === target">
              {{ g.name }}
            </option>
          </select>
        </label>
        <button
          type="button"
          :disabled="!target || !from || from === target || action.busy.value"
          @click="move"
        >
          Move
        </button>
      </div>
      <div class="row" role="group" aria-label="Tagging">
        <label class="field">
          Tags
          <input v-model="tagText" type="text" placeholder="review, batch 3" />
        </label>
        <button
          type="button"
          :disabled="tagList.length === 0 || action.busy.value"
          @click="tags('add')"
        >
          Add tags
        </button>
        <button
          type="button"
          :disabled="tagList.length === 0 || action.busy.value"
          @click="tags('remove')"
        >
          Remove tags
        </button>
      </div>
      <div class="row" role="group" aria-label="Term replacement">
        <label class="field">
          Replace term
          <input v-model="termFrom" type="text" placeholder="HP:0000000" />
        </label>
        <label class="field">
          with
          <input v-model="termTo" type="text" placeholder="HP:0000000" />
        </label>
        <label class="field">
          Label (if not loaded)
          <input v-model="termLabel" type="text" />
        </label>
        <button
          type="button"
          :disabled="!termFrom.trim() || !termTo.trim() || action.busy.value"
          @click="replaceTerm"
        >
          Replace
        </button>
      </div>
      <div v-if="admin" class="row" role="group" aria-label="Transfer">
        <PrincipalPicker
          label="Transfer to"
          placeholder="Name or email"
          no-match="No users match."
          :offer="(p) => p.kind === 'user'"
          :add="pickOwner"
          :busy="action.busy.value"
        />
        <ConfirmDialog
          v-if="newOwner"
          title="Transfer annotations"
          :description="`Make ${newOwner.name ?? 'this user'} the creator of ${count}? Their current creators lose access.`"
          action="Transfer"
          @confirm="transfer"
        >
          <button type="button" class="danger" :disabled="action.busy.value">
            Transfer to {{ newOwner.name }}
          </button>
        </ConfirmDialog>
      </div>
    </div>
    <p v-if="result" class="row" role="status">
      <span>{{ summary }}</span>
      <button
        v-if="undoable.length > 0"
        type="button"
        :disabled="action.busy.value"
        @click="restore(undoable)"
      >
        Undo
      </button>
    </p>
    <ProblemAlert :problem="action.problem.value" />
  </section>
  <div v-if="spacer > 0" :style="{ height: `${spacer}px` }" aria-hidden="true"></div>
</template>

<style scoped>
.bulk {
  position: sticky;
  top: 0;
  z-index: 5;
  background: var(--bg);
  box-shadow: 0 2px 6px rgb(0 0 0 / 8%);
}

.bulk.compact {
  padding-block: 0.5rem;
}

.more {
  margin-left: auto;
}

.rest {
  margin-top: 0.5rem;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 0.5rem 0.8rem;
  margin: 0;
}

.row + .row,
.rest + .row {
  margin-top: 0.5rem;
}

.inline {
  display: flex;
  align-items: center;
  gap: 0.3rem;
}
</style>
