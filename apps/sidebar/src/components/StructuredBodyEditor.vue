<script setup lang="ts">
import type { BodyProfile, JsonValue, ValidationError } from '@anncur/model';
import { computed } from 'vue';
import { fieldsOf } from '../profiles/schema';
import SchemaFields from './SchemaFields.vue';

const props = defineProps<{
  profile: BodyProfile;
  modelValue: JsonValue;
  errors?: ValidationError[] | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: JsonValue] }>();

const fields = computed(() => fieldsOf(props.profile.schema));
</script>

<template>
  <fieldset class="grid gap-2 rounded-box border border-base-300 px-3 py-2">
    <legend class="px-1 font-semibold">{{ profile.title }}</legend>
    <p v-if="profile.description" class="text-muted">{{ profile.description }}</p>
    <SchemaFields
      :fields="fields"
      :model-value="modelValue"
      path="/value"
      id-prefix=""
      :errors="errors"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </fieldset>
</template>
