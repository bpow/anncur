<script setup lang="ts">
import type { Annotation } from '@anncur/api-client';
import { useAnnotationsStore } from '../stores/annotations';
import AnnotationCard from './AnnotationCard.vue';

defineOptions({ name: 'AnnotationThread' });
defineProps<{ annotation: Annotation; reply?: boolean }>();

const store = useAnnotationsStore();
</script>

<template>
  <div>
    <AnnotationCard :annotation="annotation" :reply="reply" />
    <div v-if="store.repliesTo(annotation.id).length" class="ml-4 grid gap-1">
      <AnnotationThread
        v-for="child in store.repliesTo(annotation.id)"
        :key="child.id"
        :annotation="child"
        reply
      />
    </div>
  </div>
</template>
