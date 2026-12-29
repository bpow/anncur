<script setup lang="ts">
import { computed } from 'vue';
import type { LinkCandidate } from '../profiles/links';
import type { LoadState } from '../stores/annotations';

const props = defineProps<{
  modelValue: string[];
  candidates: LinkCandidate[];
  multiple: boolean;
  inputId: string;
  name: string;
  /** What one linked annotation is called, for the add menu ("individual"). */
  noun: string;
  required?: boolean | undefined;
  /** Whether the candidates are all there are; if not, a link to another may be to one missing. */
  loadState?: LoadState | undefined;
}>();
const MISSING = { loading: 'Still loading', failed: 'Not loaded', complete: 'Not on this page' };
const emit = defineEmits<{ 'update:modelValue': [ids: string[]] }>();

const byId = computed(() => new Map(props.candidates.map((c) => [c.id, c])));
// A link to an annotation that is not loaded, or that the reader cannot see, is kept as it is.
const chosen = computed(() =>
  props.modelValue.map(
    (id) =>
      byId.value.get(id) ?? {
        id,
        label: MISSING[props.loadState ?? 'complete'],
        quote: id,
        missing: true,
      },
  ),
);
const options = computed(() => [
  ...chosen.value.filter((c) => 'missing' in c),
  ...props.candidates,
]);
const remaining = computed(() => props.candidates.filter((c) => !props.modelValue.includes(c.id)));

function add(event: Event): void {
  const select = event.target as HTMLSelectElement;
  const id = select.value;
  select.value = '';
  if (id) emit('update:modelValue', [...props.modelValue, id]);
}

function remove(id: string): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((v) => v !== id),
  );
}
</script>

<template>
  <select
    v-if="!multiple"
    :id="inputId"
    class="select w-full"
    :name="name"
    :required="required"
    :value="modelValue[0] ?? ''"
    @change="
      emit('update:modelValue', [($event.target as HTMLSelectElement).value].filter(Boolean))
    "
  >
    <option value="">—</option>
    <option v-for="c in options" :key="c.id" :value="c.id" :title="c.quote">
      {{ c.label }}
    </option>
  </select>
  <div v-else class="grid gap-1">
    <ul
      v-if="chosen.length"
      class="m-0 flex list-none flex-wrap gap-1 p-0"
      :aria-label="`Chosen ${noun}s`"
    >
      <li
        v-for="c in chosen"
        :key="c.id"
        class="chip badge badge-soft badge-primary gap-0.5 pr-1"
        :class="{ 'missing border-dashed italic': 'missing' in c }"
        :title="c.quote"
      >
        {{ c.label }}
        <button
          type="button"
          class="remove cursor-pointer px-0.5"
          :aria-label="`Remove ${c.label}`"
          @click="remove(c.id)"
        >
          ×
        </button>
      </li>
    </ul>
    <select
      :id="inputId"
      class="select w-full"
      :name="name"
      :required="required && modelValue.length === 0"
      :aria-required="required || undefined"
      :disabled="remaining.length === 0"
      @change="add"
    >
      <option value="">{{ remaining.length ? `Add ${noun}…` : `No other ${noun}s` }}</option>
      <option v-for="c in remaining" :key="c.id" :value="c.id" :title="c.quote">
        {{ c.label }}
      </option>
    </select>
  </div>
</template>
