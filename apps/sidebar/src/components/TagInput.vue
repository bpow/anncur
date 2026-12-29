<script setup lang="ts">
import {
  TagsInputInput,
  TagsInputItem,
  TagsInputItemDelete,
  TagsInputItemText,
  TagsInputRoot,
} from 'reka-ui';
import { useId } from 'vue';

const props = defineProps<{
  modelValue: string[];
  name: string;
  inputId?: string | undefined;
  /** Accessible name, when no `<label for>` points at `inputId`. */
  label?: string | undefined;
  placeholder?: string | undefined;
  required?: boolean | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [tags: string[]] }>();

const id = props.inputId ?? useId();

const trimmed = (text: string): string => text.trim();

// Text that was only spaces trims to nothing, which is not a tag.
function update(tags: string[]): void {
  emit('update:modelValue', tags.filter(Boolean));
}
</script>

<template>
  <TagsInputRoot
    :id="id"
    class="input h-auto min-h-(--size) w-full flex-wrap gap-1 py-1"
    :model-value="modelValue"
    :convert-value="trimmed"
    add-on-blur
    add-on-paste
    @update:model-value="update"
  >
    <TagsInputItem
      v-for="tag in modelValue"
      :key="tag"
      :value="tag"
      class="tag badge badge-soft badge-primary gap-0.5 pr-1 data-[state=active]:outline-2 data-[state=active]:outline-offset-1 data-[state=active]:outline-primary"
    >
      <TagsInputItemText />
      <TagsInputItemDelete class="cursor-pointer px-0.5">×</TagsInputItemDelete>
    </TagsInputItem>
    <!-- The input empties as each tag is added, so only an empty list leaves it unanswered. -->
    <TagsInputInput
      class="min-w-24 flex-1"
      :name="name"
      :placeholder="placeholder ?? ''"
      :aria-label="label"
      :required="required && modelValue.length === 0"
      :aria-required="required || undefined"
    />
  </TagsInputRoot>
</template>
