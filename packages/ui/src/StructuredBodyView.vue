<script setup lang="ts">
import type { BodyProfile, StructuredBody } from '@anncur/model';
import { computed } from 'vue';
import { entriesOf, isObject, type Entry, type LinkLabel } from './entries';
import { fieldsOf } from './fields';

/** Each linked annotation shows through the `link` slot, which gets its `iri` and `label`. */
const props = defineProps<{
  body: StructuredBody;
  /** Its profile, for the title and field labels; without it the keys show as they are. */
  profile?: Pick<BodyProfile, 'title' | 'schema'> | undefined;
  linkLabel?: LinkLabel | undefined;
}>();

const title = computed(() => props.profile?.title ?? props.body.profile);
const entries = computed<Entry[]>(() => {
  const value = props.body.value;
  if (!isObject(value)) return [{ key: 'value', label: 'value', text: JSON.stringify(value) }];
  const fields = props.profile ? fieldsOf(props.profile.schema) : [];
  return entriesOf(value, fields, props.linkLabel ? { linkLabel: props.linkLabel } : {});
});
</script>

<template>
  <dl
    class="my-1 grid grid-cols-[max-content_1fr] gap-x-2.5 gap-y-0.5 border-l-3 border-primary px-2.5 py-1 text-[0.95em] [&_dd]:wrap-anywhere"
  >
    <dt class="col-span-full font-semibold">{{ title }}</dt>
    <template v-for="entry in entries" :key="entry.key">
      <dt>{{ entry.label }}</dt>
      <dd v-if="entry.items">
        <dl
          v-for="(item, i) in entry.items"
          :key="i"
          class="mb-1 grid grid-cols-[max-content_1fr] gap-x-2.5 gap-y-0.5 border-l-3 border-primary px-2.5 py-1"
        >
          <template v-for="sub in item" :key="sub.key">
            <dt>{{ sub.label }}</dt>
            <dd>{{ sub.text }}</dd>
          </template>
        </dl>
      </dd>
      <dd v-else-if="entry.links">
        <template v-for="(link, i) in entry.links" :key="link.iri"
          ><template v-if="i > 0">, </template
          ><slot name="link" v-bind="link">{{ link.label }}</slot></template
        >
      </dd>
      <dd v-else>{{ entry.text }}</dd>
    </template>
  </dl>
</template>
