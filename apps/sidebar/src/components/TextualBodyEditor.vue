<script setup lang="ts">
import TagInput from './TagInput.vue';

defineProps<{ modelValue: string; tags: string[]; placeholder?: string | undefined }>();
const emit = defineEmits<{
  'update:modelValue': [text: string];
  'update:tags': [tags: string[]];
}>();
</script>

<template>
  <div class="grid gap-1.5">
    <textarea
      class="textarea w-full"
      :value="modelValue"
      name="text"
      :placeholder="placeholder ?? 'Add a comment'"
      aria-label="Comment"
      @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
    ></textarea>
    <TagInput
      :model-value="tags"
      name="tag"
      label="Add tag"
      placeholder="Add tag"
      @update:model-value="emit('update:tags', $event)"
    />
  </div>
</template>
