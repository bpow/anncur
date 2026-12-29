<script setup lang="ts">
import type { Problem } from '@anncur/api-client';
import { CircleAlert } from '@lucide/vue';

/** A problem the API reported, with its validation errors; the slot adds a way out. */
defineProps<{ problem: Problem | null | undefined }>();
</script>

<template>
  <div v-if="problem" role="alert" class="alert alert-soft alert-error my-3 items-start">
    <CircleAlert class="size-5 shrink-0" aria-hidden="true" />
    <div>
      <strong>{{ problem.title }}</strong>
      <span v-if="problem.status === 401"> — sign in to continue.</span>
      <span v-else-if="problem.detail"> — {{ problem.detail }}</span>
      <ul v-if="problem.errors?.length" class="mt-1 list-disc pl-5">
        <li v-for="(e, i) in problem.errors" :key="i">
          <code v-if="e.instancePath">{{ e.instancePath }}</code> {{ e.message }}
        </li>
      </ul>
      <slot />
    </div>
  </div>
</template>
