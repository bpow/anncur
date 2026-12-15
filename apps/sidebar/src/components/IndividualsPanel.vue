<script setup lang="ts">
import {
  caseIndividualProfile,
  individualProfile,
  structuredBodies,
  summarizeIndividuals,
} from '@anncur/model';
import { computed, watch } from 'vue';
import { useGuest } from '../guest';
import { entriesOf } from '@anncur/ui/entries';
import { fieldsOf } from '@anncur/ui/fields';
import { useAnnotationsStore } from '../stores/annotations';
import { namesOf, useMentionsStore } from '../stores/mentions';
import MentionsToggle from './MentionsToggle.vue';
import { useCurrentLinksStore } from '../stores/current-links';
import { useProfilesStore } from '../stores/profiles';

const store = useAnnotationsStore();
const profiles = useProfilesStore();
const guest = useGuest();
const current = useCurrentLinksStore();

const mentions = useMentionsStore();
// Which individuals are current, and whose mentions are drawn, only makes sense on the page
// they were chosen on.
watch(
  () => guest.document.value?.uri,
  () => {
    current.clear();
    mentions.hide(guest);
  },
);

/** The individual's label and aliases, from its own annotation (ADR 0052). */
function namesOfIndividual(iri: string): string[] {
  const annotation = store.all.find((a) => a.id === iri);
  const body = annotation
    ? structuredBodies(annotation).find((b) => b.profile === individualProfile.iri)
    : undefined;
  return namesOf(body?.value);
}
const isCurrent = (iri: string) => current.of(individualProfile.iri).includes(iri);

const fields = fieldsOf(caseIndividualProfile.schema);
// Without the profile loaded there is nothing to check a summary against.
const summaries = computed(() =>
  summarizeIndividuals(
    store.all,
    profiles.byIri(caseIndividualProfile.iri) ? (body) => profiles.validate(body) : undefined,
  ),
);
const individuals = computed(() =>
  summaries.value.individuals.map((s) => ({
    ...s,
    label: typeof s.value['case'] === 'string' ? s.value['case'] : 'Unnamed individual',
    entries: entriesOf(s.value, fields),
  })),
);
const shown = computed(() => individuals.value.length > 0 || summaries.value.unlinked.length > 0);
</script>

<template>
  <details v-if="shown" class="my-2 rounded-box border border-base-300 bg-base-100 px-2.5 py-1.5">
    <summary class="cursor-pointer font-semibold">
      Individuals <span class="text-muted">({{ individuals.length }})</span>
    </summary>
    <p class="my-1 text-[0.85em] text-muted">
      Computed from the facts on this page; nothing here is saved. New facts link to the individuals
      marked current.
    </p>
    <p v-if="store.loadState === 'loading'" class="my-1 text-[0.85em]">
      Older annotations are still loading, so individuals and facts may be missing.
    </p>
    <p v-else-if="store.loadState === 'failed'" class="my-1 text-[0.85em]">
      Not all annotations on this page could be loaded, so individuals and facts may be missing.
    </p>
    <article
      v-for="individual in individuals"
      :key="individual.individual"
      class="my-2 border-l-3 border-primary pl-2.5"
      :aria-label="individual.label"
    >
      <h2 class="m-0 flex items-baseline gap-2 text-[1em] font-semibold">
        <button
          type="button"
          class="link link-primary"
          title="Show in the page"
          @click="guest.scrollTo(individual.individual)"
        >
          {{ individual.label }}
        </button>
        <span class="text-muted">
          {{ individual.facts.length }} fact{{ individual.facts.length === 1 ? '' : 's' }}
        </span>
        <MentionsToggle
          :owner="individual.individual"
          :names="namesOfIndividual(individual.individual)"
          :document-uri="guest.document.value?.uri"
          :label="individual.label"
          class="font-normal"
        />
        <label
          class="ml-auto flex items-center gap-1 text-[0.85em] font-normal"
          title="New facts link to the current individuals"
        >
          <input
            class="checkbox checkbox-sm checkbox-primary"
            type="checkbox"
            :checked="isCurrent(individual.individual)"
            @change="current.toggle(individualProfile.iri, individual.individual)"
          />
          Current
        </label>
      </h2>
      <p
        v-if="store.loadState === 'complete' && individual.errors.length"
        class="incomplete my-1 text-[0.9em] text-error"
      >
        Incomplete: {{ individual.errors.map((e) => e.message).join('; ') }}
      </p>
      <dl
        class="my-1 grid grid-cols-[max-content_1fr] gap-x-2.5 gap-y-0.5 text-[0.95em] [&_dd]:wrap-anywhere"
      >
        <template v-for="entry in individual.entries" :key="entry.key">
          <dt>{{ entry.label }}</dt>
          <dd v-if="entry.items">
            <div v-for="(item, i) in entry.items" :key="i" class="variant">
              {{ item.map((sub) => sub.text).join(' · ') }}
              <button
                v-if="individual.sources[entry.key]?.[i]"
                type="button"
                class="link link-primary ml-1 text-[0.85em]"
                :aria-label="`Show where ${entry.label} ${i + 1} is stated`"
                @click="guest.scrollTo(individual.sources[entry.key]![i]!)"
              >
                show
              </button>
            </div>
          </dd>
          <dd v-else>
            {{ entry.text }}
            <button
              v-for="(source, i) in individual.sources[entry.key] ?? []"
              :key="source"
              type="button"
              class="link link-primary ml-1 text-[0.85em]"
              :aria-label="`Show where ${entry.label} is stated, passage ${i + 1}`"
              @click="guest.scrollTo(source)"
            >
              {{ (individual.sources[entry.key]?.length ?? 0) > 1 ? i + 1 : 'show' }}
            </button>
          </dd>
        </template>
      </dl>
    </article>
    <section v-if="store.loadState === 'complete' && summaries.unlinked.length" class="unlinked">
      <h2 class="m-0 text-[1em] font-semibold">Facts without an individual on this page</h2>
      <ul class="my-1">
        <li v-for="(id, i) in summaries.unlinked" :key="id">
          <button type="button" class="link link-primary" @click="guest.scrollTo(id)">
            Fact {{ i + 1 }}
          </button>
        </li>
      </ul>
    </section>
  </details>
</template>
