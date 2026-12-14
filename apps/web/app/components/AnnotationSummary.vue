<script setup lang="ts">
import type { Annotation, EvaluationSummary } from '@anncur/api-client';
import AnchoringBadge from '@anncur/ui/AnchoringBadge.vue';
import MarkdownText from '@anncur/ui/MarkdownText.vue';
import StructuredBodyView from '@anncur/ui/StructuredBodyView.vue';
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
import { useLinkLabels } from '../composables/link-labels';
import { useProfiles } from '../composables/profiles';
import { formatDate } from '../util/time';
import EvaluationCounts from './EvaluationCounts.vue';

const props = defineProps<{
  annotation: Annotation;
  link?: boolean;
  /** The annotation's evaluations, when anyone has evaluated it (ADR 0050). */
  evaluations?: EvaluationSummary | undefined;
}>();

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
const structured = computed(() => structuredBodies(props.annotation));
const profileOf = useProfiles();
const links = useLinkLabels();
</script>

<template>
  <article class="my-3 rounded-box border border-base-300 px-4 py-3.5">
    <header class="flex flex-wrap items-baseline gap-2">
      <NuxtLink v-if="creator.userId" :to="`/users/${creator.userId}`">{{ creator.name }}</NuxtLink>
      <span v-else>{{ creator.name }}</span>
      <span class="text-muted">{{ formatDate(annotation.created) }}</span>
      <span v-for="m in motivations" :key="m" class="badge badge-sm badge-ghost">{{ m }}</span>
      <AnchoringBadge :state="anchoring" />
      <NuxtLink v-if="link" :to="`/browse/${id}`" class="ml-auto">Open</NuxtLink>
    </header>
    <p v-if="document" class="my-1 text-sm wrap-anywhere">
      on <a :href="document" rel="noopener" target="_blank">{{ document }}</a>
    </p>
    <p v-else-if="parent" class="my-1 text-sm wrap-anywhere">
      reply to <NuxtLink :to="`/browse/${parent}`">{{ parent }}</NuxtLink>
    </p>
    <blockquote v-if="quote">{{ link ? excerpt(quote) : quote }}</blockquote>
    <MarkdownText v-if="comment" :text="link ? excerpt(comment, 300) : comment" class="my-1.5" />
    <StructuredBodyView
      v-for="(body, i) in structured"
      :key="i"
      :body="body"
      :profile="profileOf(body.profile)"
      :link-label="links.label"
    >
      <template #link="{ iri, label }">
        <NuxtLink v-if="links.found(iri)" :to="`/browse/${annotationUuid(iri)}`">{{
          label
        }}</NuxtLink>
        <template v-else>{{ label }}</template>
      </template>
    </StructuredBodyView>
    <ul v-if="tags.length > 0" class="m-0 flex list-none flex-wrap gap-1 p-0" aria-label="Tags">
      <li v-for="tag in tags" :key="tag" class="badge badge-sm badge-soft badge-primary">
        {{ tag }}
      </li>
    </ul>
    <EvaluationCounts v-if="evaluations" :summary="evaluations" />
  </article>
</template>
