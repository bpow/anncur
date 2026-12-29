<script setup lang="ts">
import { ref, watch } from 'vue';
import type { FakeGuest } from '../guest';

const props = defineProps<{ guest: FakeGuest }>();

const uri = ref(props.guest.document.value?.uri ?? '');
const quote = ref('');
watch(
  () => props.guest.document.value?.uri,
  (value) => {
    uri.value = value ?? '';
  },
);

function applyDocument(): void {
  const next = uri.value.trim();
  if (!next) return;
  props.guest.setDocument(next);
  const url = new URL(window.location.href);
  url.searchParams.set('uri', next);
  window.history.replaceState(null, '', url);
}

function select(): void {
  const text = quote.value.trim();
  if (text) props.guest.select(text);
}
</script>

<template>
  <aside aria-label="Development tools">
    <details class="border-b border-dashed border-base-300 bg-base-200 px-3 py-1.5">
      <summary class="cursor-pointer text-muted">Development guest</summary>
      <p class="text-muted">
        No page is attached. Pick the document to annotate and type a selection to annotate it.
      </p>
      <form class="my-1.5 flex items-end gap-2" @submit.prevent="applyDocument">
        <label class="block flex-1 text-[0.85em] text-muted">
          Document URI
          <input v-model="uri" class="input w-full" name="uri" type="url" required />
        </label>
        <button class="btn" type="submit">Open</button>
      </form>
      <form class="my-1.5 flex items-end gap-2" @submit.prevent="select">
        <label class="block flex-1 text-[0.85em] text-muted">
          Selected text
          <input
            v-model="quote"
            class="input w-full"
            name="quote"
            type="text"
            placeholder="Text selected in the page"
          />
        </label>
        <button class="btn" type="submit">Select</button>
      </form>
      <ul
        class="mt-1 mb-0 h-16 overflow-auto pl-4 font-mono text-[0.8em] text-muted"
        aria-label="Guest calls"
        tabindex="0"
      >
        <li v-for="(line, i) in guest.log.value" :key="i">{{ line }}</li>
      </ul>
    </details>
  </aside>
</template>
