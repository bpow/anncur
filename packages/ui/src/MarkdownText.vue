<script setup lang="ts">
import { computed } from 'vue';
import { markdown } from './lazy-markdown';

/** A comment rendered as Markdown (`markdown.ts`), shown as typed until the renderer loads. */
const props = defineProps<{ text: string }>();
const html = computed(() => markdown.value?.(props.text));
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- markdown-it escapes raw HTML (markdown.ts) -->
  <div v-if="html !== undefined" class="markdown wrap-anywhere" v-html="html"></div>
  <p v-else class="wrap-anywhere whitespace-pre-wrap">{{ text }}</p>
</template>

<style scoped>
/* Its elements have no classes to put utilities on. */
.markdown :deep(> :first-child) {
  margin-top: 0;
}

.markdown :deep(> :last-child) {
  margin-bottom: 0;
}

.markdown :deep(:is(p, ul, ol, pre, blockquote, table, h1, h2, h3, h4, h5, h6)) {
  margin: 0.4rem 0;
}

.markdown :deep(:is(h1, h2, h3, h4, h5, h6)) {
  font-size: inherit;
  font-weight: 600;
  color: inherit;
}

.markdown :deep(:is(ul, ol)) {
  padding-left: 1.4rem;
}

.markdown :deep(ul) {
  list-style: disc;
}

.markdown :deep(ol) {
  list-style: decimal;
}

.markdown :deep(li.task-item) {
  list-style: none;
}

.markdown :deep(input.task) {
  margin: 0 0.3rem 0 -1.2rem;
  vertical-align: middle;
}

.markdown :deep(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--color-base-200);
  border-radius: 3px;
  padding: 0.05rem 0.25rem;
}

.markdown :deep(pre) {
  background: var(--color-base-200);
  border-radius: 4px;
  padding: 0.4rem 0.6rem;
  font-size: inherit;
  overflow-x: auto;
}

.markdown :deep(pre code) {
  background: none;
  padding: 0;
}

.markdown :deep(blockquote) {
  border-left: 3px solid var(--color-base-300);
  padding-left: 0.6rem;
  color: var(--color-muted);
}

.markdown :deep(table) {
  display: block;
  width: auto;
  overflow-x: auto;
  border-collapse: collapse;
  font-size: inherit;
}

.markdown :deep(:is(th, td)) {
  border: 1px solid var(--color-base-300);
  padding: 0.15rem 0.4rem;
}
</style>
