<script setup lang="ts">
import { annotationUuid, creatorOf, parentIri } from '@anncur/model';
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { Annotation } from '@anncur/api-client';
import { useAuthStore } from '../auth/store';
import { currentUserIri } from '../current-user';
import { useGuest, type GuestDocument } from '../guest';
import { useAnnotationsStore } from '../stores/annotations';
import { useBatchesStore } from '../stores/batches';
import AnnotationThread from './AnnotationThread.vue';
import DisclosurePrompt from './DisclosurePrompt.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';

const store = useAnnotationsStore();
const auth = useAuthStore();
const guest = useGuest();

/** One group per document with annotations when frames bring several; a flat list otherwise. */
const groups = computed(() => {
  const documents = guest.documents.value;
  if (documents.length < 2) return [{ document: undefined, roots: store.roots }];
  return documents
    .map((document) => ({ document, roots: store.rootsOf(document.uri) }))
    .filter((group) => group.roots.length > 0);
});

interface Row {
  key: string;
  heading?: GuestDocument;
  root?: Annotation;
}
/** One keyed list, so that a card that changes groups is moved with what is being written in it. */
const rows = computed(() =>
  groups.value.flatMap(({ document, roots }): Row[] => [
    ...(document ? [{ key: `document ${document.uri}`, heading: document }] : []),
    ...roots.map((root) => ({ key: root.id, root })),
  ]),
);

/** Cards drawn without waiting to come near the visible part of the list. */
const AT_ONCE = 50;
// A card stays drawn once it has been: it may hold a reply being written.
watch(
  groups,
  (now) => {
    for (const { roots } of now) for (const { id } of roots.slice(0, AT_ONCE)) store.draw(id);
  },
  { immediate: true },
);

/**
 * What a screen reader is told of the latest annotations from someone else, or of what the
 * reader has just done. Numbered, so that the same text is read out a second time.
 */
const announcement = ref<{ count: number; text: string }>();
let announcements = 0;
/** What has not been rendered yet. It is all said at once, since only the last render is heard. */
let messages: string[] = [];
let arrivals: Annotation[] = [];
function forgetUnsaid(): void {
  messages = [];
  arrivals = [];
}
function announceAll(): void {
  const text = [...messages, ...(arrivals.length ? [arrivalText(arrivals)] : [])].join('. ');
  announcement.value = { count: ++announcements, text };
  void nextTick(forgetUnsaid);
}
function announce(text: string): void {
  messages.push(text);
  announceAll();
}
const kindOf = (annotation: Annotation) =>
  parentIri(annotation) === undefined ? 'annotation' : 'reply';
function arrivalText(all: Annotation[]): string {
  const [first] = all;
  if (first && all.length === 1) return `New ${kindOf(first)} by ${creatorOf(first).name}`;
  const replies = all.filter((a) => kindOf(a) === 'reply').length;
  const others = all.length - replies;
  return [
    ...(others ? [`${others} new ${others === 1 ? 'annotation' : 'annotations'}`] : []),
    ...(replies ? [`${replies} new ${replies === 1 ? 'reply' : 'replies'}`] : []),
  ].join(' and ');
}
store.$onAction(({ name, args, after }) => {
  if (name === 'resetSession') {
    forgetUnsaid();
    announcement.value = undefined;
  }
  if (name === 'create' || name === 'update') {
    const done = name === 'create' ? 'posted' : 'saved';
    after((result) => {
      const what = kindOf(result.annotation);
      announce(`${what === 'reply' ? 'Reply' : 'Annotation'} ${done}`);
    });
  }
  if (name === 'destroy') {
    // Gone from the list afterwards.
    const annotation = store.items.get(args[0]);
    const what = annotation && kindOf(annotation) === 'reply' ? 'Reply' : 'Annotation';
    after(() => announce(`${what} deleted`));
  }
  if (name === 'evaluate') {
    const [iri, { verdict, comment }] = args;
    const mine = store.evaluationsOf(iri)?.mine;
    // Given again while it stands, a verdict brings only its comment.
    const same = mine?.verdict === verdict && !mine.stale;
    const given = verdict === 'agree' ? 'You agree' : 'You disagree';
    after(() => announce(same ? `Comment ${comment ? 'saved' : 'removed'}` : given));
  }
  if (name === 'withdrawEvaluation') after(() => announce('Verdict withdrawn'));
});
// The server makes these annotations, so `create` is not called.
useBatchesStore().$onAction(({ name, after }) => {
  if (name !== 'accept') return;
  after((saved) => {
    if (saved) announce(saved === 1 ? 'Annotation saved' : `${saved} annotations saved`);
  });
});
watch(
  () => store.arrived,
  async (annotation) => {
    if (!annotation) return;
    const { creator } = annotation;
    const iri =
      typeof creator === 'string' ? creator : (creator as { id?: string } | undefined)?.id;
    // One's own can come from another tab, or before the answer to the request that made it.
    if (auth.status === 'authenticated' && iri && iri === (await currentUserIri())) return;
    // Signed out, or in as someone else, meanwhile.
    if (!store.items.has(annotation.id)) return;
    arrivals.push(annotation);
    announceAll();
  },
  // Several can arrive before the next render, one's own among them.
  { flush: 'sync' },
);
watch(
  () => store.outdated,
  (now) => {
    if (!now) return;
    const { annotation, verdict } = now;
    const judged = verdict === 'agree' ? 'agreed' : 'disagreed';
    announce(
      `The ${kindOf(annotation)} by ${creatorOf(annotation).name} that you ${judged} with was edited`,
    );
  },
  { flush: 'sync' },
);

/**
 * Cards are taller or shorter than the room left for them. Most browsers keep what is in view
 * in place when that changes above it (scroll anchoring); this does it for those that do not.
 * Returns what to call once the cards have been drawn.
 */
function holdView(): () => void {
  const style = getComputedStyle(document.documentElement);
  if (style.getPropertyValue('overflow-anchor') === 'auto') return () => undefined;
  const inView = (card: Element | null | undefined) => {
    const rect = card?.getBoundingClientRect();
    return rect && rect.bottom > 0 && rect.top < window.innerHeight ? card : undefined;
  };
  // The focused card first, as after a click on its highlight; else the first one drawn.
  let held = inView(document.activeElement?.closest('article'));
  for (let y = 0; !held && y < window.innerHeight; y += 8) {
    held = document.elementFromPoint(window.innerWidth / 2, y)?.closest('article');
  }
  if (!held) return () => undefined;
  const card = held;
  const { top } = card.getBoundingClientRect();
  return () => {
    // It can have gone from the list.
    if (!card.isConnected) return;
    window.scrollBy({ top: card.getBoundingClientRect().top - top, behavior: 'instant' });
  };
}

// Older annotations of the page are added above those of its frames.
watch(
  () => store.loadingOlder,
  () => {
    if (window.scrollY > 0) void nextTick(holdView());
  },
);

let observer: IntersectionObserver | undefined;
const vDrawWhenNear = {
  mounted(el: HTMLElement) {
    observer ??= new IntersectionObserver(
      (entries) => {
        const near = entries.filter((e) => e.isIntersecting);
        if (near.length === 0) return;
        const restoreView = holdView();
        for (const { target } of near) {
          const { iri } = (target as HTMLElement).dataset;
          if (iri) store.draw(iri);
        }
        const focused = near.find(({ target }) => target === document.activeElement)?.target.id;
        void nextTick(() => {
          restoreView();
          if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
        });
      },
      // Without a root, the margin does not apply in a frame of another origin.
      { root: document, rootMargin: '1000px' },
    );
    observer.observe(el);
  },
  unmounted: (el: HTMLElement) => observer?.unobserve(el),
};
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <section class="flex flex-col gap-2" aria-label="Annotations">
    <!-- Not a grid: Firefox puts all rows past the 10,000th in the same place. -->
    <!-- Not around the cards, which would be read out as scrolling draws them. -->
    <div class="grid gap-2" aria-live="polite">
      <ProblemAlert :problem="store.problem" />
      <DisclosurePrompt />
      <p v-if="store.loading" class="text-muted">Loading annotations…</p>
      <p v-else-if="store.loadingOlder" class="text-muted" aria-live="off">
        Loading older annotations: {{ store.loadingOlder.loaded.toLocaleString() }} of
        {{ store.loadingOlder.total.toLocaleString() }}
      </p>
      <p v-else-if="!store.roots.length && !store.problem" class="text-muted">
        No annotations on this document yet.
      </p>
      <p v-if="announcement" :key="announcement.count" class="sr-only">{{ announcement.text }}</p>
    </div>
    <template v-for="{ key, heading, root } in rows" :key="key">
      <h2
        v-if="heading"
        class="mt-2 truncate text-[0.85em] font-semibold text-muted"
        :title="heading.uri"
      >
        {{ heading.title ?? heading.uri }}
      </h2>
      <template v-else-if="root">
        <AnnotationThread v-if="store.drawn.has(root.id)" :annotation="root" />
        <!-- To be found and tabbed to like the card, which takes over the focus once drawn. -->
        <div
          v-else
          :id="`annotation-${annotationUuid(root.id)}`"
          v-draw-when-near
          class="h-28"
          role="article"
          tabindex="0"
          :aria-label="`Annotation by ${creatorOf(root).name}`"
          :data-iri="root.id"
        ></div>
      </template>
    </template>
  </section>
</template>
