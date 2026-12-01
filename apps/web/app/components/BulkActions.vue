<script setup lang="ts">
import type { BulkResult, Group } from '@anncur/api-client';
import { computed, ref, watch } from 'vue';
import { useApi } from '../api/client';
import { useAction } from '../composables/request';
import ConfirmDialog from './ConfirmDialog.vue';
import ProblemAlert from './ProblemAlert.vue';

/** Bulk delete, restore, share and move for the selected annotations (ADR 0042). */
const props = defineProps<{
  ids: string[];
  /** The selection comes from the deleted annotations: only restore applies. */
  deleted?: boolean;
  /** The caller's groups, to share with or move between. */
  groups: Group[];
  /** The group the results are filtered by, offered as the group to move from. */
  fromGroup?: string;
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

const result = ref<BulkResult | null>(null);
/** What the last delete removed, so that it can be undone. */
const undoable = ref<string[]>([]);

const REASONS: Record<string, string> = {
  'not-found': 'not found',
  forbidden: 'not permitted',
  deleted: 'already deleted',
  'not-deleted': 'not deleted',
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

const count = computed(() => `${props.ids.length} annotation${props.ids.length === 1 ? '' : 's'}`);
</script>

<template>
  <section v-if="ids.length > 0 || result" class="bulk card" aria-label="Bulk actions">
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
      </template>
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
</template>

<style scoped>
.bulk {
  position: sticky;
  top: 0;
  z-index: 5;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 0.5rem 0.8rem;
  margin: 0;
}

.row + .row {
  margin-top: 0.5rem;
}

.inline {
  display: flex;
  align-items: center;
  gap: 0.3rem;
}
</style>
