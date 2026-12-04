<script setup lang="ts">
import type { Annotation } from '@anncur/api-client';
import { computed } from 'vue';
import { NuxtLink } from '#components';
import {
  anchoringOf,
  annotationUuid,
  commentOf,
  creatorOf,
  documentOf,
  motivationsOf,
  parentIri,
  quoteOf,
  structuredBodies,
  tagsOf,
} from '@anncur/model';
import { excerpt } from '../annotations/view';
import { formatDate } from '../util/time';

const props = defineProps<{ annotation: Annotation; link?: boolean }>();

const id = computed(() => annotationUuid(props.annotation.id));
const creator = computed(() => creatorOf(props.annotation));
const document = computed(() => documentOf(props.annotation));
const parent = computed(() => {
  const iri = parentIri(props.annotation);
  return iri && annotationUuid(iri);
});
const quote = computed(() => quoteOf(props.annotation));
const comment = computed(() => commentOf(props.annotation));
const tags = computed(() => tagsOf(props.annotation));
const motivations = computed(() => motivationsOf(props.annotation));
const anchoring = computed(() => anchoringOf(props.annotation));
const structured = computed(() => structuredBodies(props.annotation).length);
</script>

<template>
  <article class="my-3 rounded-box border border-base-300 px-4 py-3.5">
    <header class="flex flex-wrap items-baseline gap-2">
      <NuxtLink v-if="creator.userId" :to="`/users/${creator.userId}`">{{ creator.name }}</NuxtLink>
      <span v-else>{{ creator.name }}</span>
      <span class="text-muted">{{ formatDate(annotation.created) }}</span>
      <span v-for="m in motivations" :key="m" class="badge badge-sm badge-ghost">{{ m }}</span>
      <span v-if="anchoring && anchoring !== 'anchored'" class="badge badge-sm badge-ghost">{{
        anchoring
      }}</span>
      <NuxtLink v-if="link" :to="`/browse/${id}`" class="ml-auto">Open</NuxtLink>
    </header>
    <p v-if="document" class="my-1 text-sm wrap-anywhere">
      on <a :href="document" rel="noopener" target="_blank">{{ document }}</a>
    </p>
    <p v-else-if="parent" class="my-1 text-sm wrap-anywhere">
      reply to <NuxtLink :to="`/browse/${parent}`">{{ parent }}</NuxtLink>
    </p>
    <blockquote v-if="quote">{{ link ? excerpt(quote) : quote }}</blockquote>
    <p v-if="comment" class="my-1.5 whitespace-pre-wrap">
      {{ link ? excerpt(comment, 300) : comment }}
    </p>
    <p v-if="tags.length > 0 || structured > 0" class="flex flex-wrap gap-1 text-muted">
      <span v-for="tag in tags" :key="tag" class="badge badge-sm badge-ghost">{{ tag }}</span>
      <span v-if="structured > 0" class="badge badge-sm badge-ghost">
        {{ structured }} structured {{ structured === 1 ? 'body' : 'bodies' }}
      </span>
    </p>
  </article>
</template>
