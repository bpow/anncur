<script setup lang="ts">
import { stableStringify } from '@anncur/model';
import { toProblem, type AclEntry, type Problem, type SuggestionBatch } from '@anncur/api-client';
import { linkFieldsOf, quoteOf, structuredBodies } from '@anncur/model';
import { computed, provide, ref } from 'vue';
import { useGuest } from '../guest';
import { EXTRA_LINKS, linkCandidates, type ExtraLink } from '../profiles/links';
import { groupForReview, localLinksOf } from '../profiles/review-groups';
import { useAnnotationsStore } from '../stores/annotations';
import { draftOf, useBatchesStore, type ReviewItem } from '../stores/batches';
import { useProfilesStore } from '../stores/profiles';
import { formatTime } from '../util/time';
import BatchItemCard from './BatchItemCard.vue';
import ConfirmDialog from '@anncur/ui/ConfirmDialog.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';

const props = defineProps<{ batch: SuggestionBatch; documentUri: string }>();

const guest = useGuest();
const batches = useBatchesStore();
const annotations = useAnnotationsStore();
const profiles = useProfilesStore();
const busy = ref(false);
const problem = ref<Problem>();

const profileOf = (iri: string) => profiles.byIri(iri);
const reviews = computed(() => batches.pending.filter((r) => r.batch.id === props.batch.id));
const byLocal = computed(() => new Map(reviews.value.map((r) => [r.item.id, r])));
const groups = computed(() => groupForReview(reviews.value, profileOf));

// The batch's items, so that link fields can show and offer them by local id.
provide(
  EXTRA_LINKS,
  computed<ExtraLink[]>(() =>
    props.batch.items.map((i) => {
      const quote = quoteOf({ target: { source: props.documentUri, selector: i.selector } });
      return { id: i.id, profile: i.body.profile, value: i.body.value, quote: quote ?? '' };
    }),
  ),
);

/** Saved annotations start out readable by the batch's group, whose suggestions they were. */
const acl = computed<AclEntry[]>(() => [
  {
    principal: { id: props.batch.group, kind: 'group', name: props.batch.groupName },
    permission: 'read',
  },
]);

/** The pending items `review` links to, which have to be saved with it. */
const needs = (review: ReviewItem): ReviewItem[] =>
  localLinksOf(review.item, profileOf).flatMap((id) => byLocal.value.get(id) ?? []);

const loadState = computed(() => annotations.loadStateOf(props.documentUri));
/** Until all are here, a duplicate or the individual to link to may be among the rest. */
const held = computed(() => loadState.value === 'loading');

const onDocument = computed(() => annotations.savedOn(props.documentUri));
const saved = computed(
  () =>
    new Set(
      onDocument.value.flatMap((a) =>
        structuredBodies(a).map((b) => `${b.profile}\n${stableStringify(b.value)}`),
      ),
    ),
);
const isDuplicate = (review: ReviewItem): boolean =>
  localLinksOf(review.item, profileOf).length === 0 &&
  saved.value.has(`${review.item.body.profile}\n${stableStringify(review.item.body.value)}`);

/** Saved annotations a head item might be the same as, by its profile: those of that profile. */
const candidates = computed(() => {
  const heads = groups.value.flatMap(({ head }) => (head ? [head.item.body.profile] : []));
  return new Map(
    [...new Set(heads)].map((profile) => {
      const label = profiles.profiles
        .flatMap((p) => linkFieldsOf(p.schema))
        .find((f) => f.link.profile === profile)?.link.label;
      const link = { profile, ...(label ? { label } : {}) };
      return [profile, linkCandidates(onDocument.value, link)];
    }),
  );
});
const sameAs = (head: ReviewItem) => candidates.value.get(head.item.body.profile) ?? [];

/** The saved annotation picked for each head item, by its key; nothing is accepted until confirmed. */
const picked = ref<Record<string, string>>({});
const pickedFor = (head: ReviewItem) =>
  sameAs(head).find((c) => c.id === picked.value[head.key])?.id;

async function run(work: () => Promise<unknown>): Promise<void> {
  busy.value = true;
  try {
    await work();
    problem.value = undefined;
  } catch (err) {
    problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}

/** The head and its members; the store resolves every draft's dependencies. */
const saveGroup = (head: ReviewItem, members: ReviewItem[]) =>
  run(() =>
    batches.accept(guest, [
      { item: head, draft: { ...draftOf(head), acl: acl.value } },
      ...members.map((m) => ({ item: m, draft: { ...draftOf(m), acl: acl.value } })),
    ]),
  );

async function useExisting(head: ReviewItem): Promise<void> {
  const existing = pickedFor(head);
  if (existing) await run(() => batches.accept(guest, [{ item: head, existing }]));
}

const discard = () => run(() => batches.discardBatch(guest, props.batch, props.documentUri));
</script>

<template>
  <section
    class="mb-3 rounded-box border border-dashed border-primary px-3 py-2"
    :aria-label="`Suggestions from ${batch.engine.nickname ?? batch.engine.name}`"
  >
    <header class="mb-1.5 flex flex-wrap items-baseline gap-1.5">
      <strong>{{ batch.engine.nickname ?? batch.engine.name }}</strong>
      <span class="text-muted">for {{ batch.groupName }}, {{ formatTime(batch.created) }}</span>
      <span class="text-muted">· {{ batch.counts.pending }} to review</span>
      <ConfirmDialog
        title="Discard these suggestions?"
        :description="`${batch.counts.pending} suggestion${batch.counts.pending === 1 ? '' : 's'} still to review will be deleted for everyone in ${batch.groupName}. This cannot be undone. Annotations already saved from them stay.`"
        action="Discard"
        @confirm="discard"
      >
        <button type="button" class="link link-primary ml-auto" :disabled="busy">
          Discard all
        </button>
      </ConfirmDialog>
    </header>
    <ProblemAlert :problem="problem" />
    <p v-if="held" class="my-1 text-[0.85em]">
      Older annotations are still loading. Suggestions can be saved once all are here to compare
      with.
    </p>
    <p v-else-if="loadState === 'failed'" class="my-1 text-[0.85em]">
      Not all annotations on this page could be loaded, so one that already says the same may not be
      pointed out.
    </p>
    <template v-for="(group, g) in groups" :key="group.head?.key ?? `rest-${g}`">
      <ul v-if="group.head" class="m-0 p-0">
        <BatchItemCard
          :review="group.head"
          :needs="needs(group.head)"
          :acl="acl"
          :held="held"
          :duplicate="isDuplicate(group.head)"
        >
          <div class="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              v-if="group.members.length"
              class="btn btn-sm"
              type="button"
              :disabled="busy || held"
              @click="saveGroup(group.head, group.members)"
            >
              Save with its {{ group.members.length }} suggestion{{
                group.members.length > 1 ? 's' : ''
              }}
            </button>
            <template v-if="sameAs(group.head).length">
              <label class="flex items-center gap-1 text-[0.9em]">
                Same as
                <select
                  class="select select-sm w-auto"
                  :value="pickedFor(group.head) ?? ''"
                  :disabled="busy"
                  @change="picked[group.head.key] = ($event.target as HTMLSelectElement).value"
                >
                  <option value="">an annotation on this page…</option>
                  <option v-for="c in sameAs(group.head)" :key="c.id" :value="c.id">
                    {{ c.label }}
                  </option>
                </select>
              </label>
              <button
                class="btn btn-sm"
                type="button"
                :disabled="busy || !pickedFor(group.head)"
                @click="useExisting(group.head)"
              >
                Use that one
              </button>
            </template>
          </div>
        </BatchItemCard>
        <ul class="members m-0 ml-4 p-0">
          <BatchItemCard
            v-for="member in group.members"
            :key="member.key"
            :review="member"
            :needs="needs(member)"
            :acl="acl"
            :held="held"
          />
        </ul>
      </ul>
      <ul v-else class="m-0 p-0">
        <BatchItemCard
          v-for="member in group.members"
          :key="member.key"
          :review="member"
          :needs="needs(member)"
          :acl="acl"
          :held="held"
          :duplicate="isDuplicate(member)"
        />
      </ul>
    </template>
  </section>
</template>
