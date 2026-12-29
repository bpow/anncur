<script setup lang="ts">
import { AArrowDown, AArrowUp, Eye, EyeOff, RefreshCw } from '@lucide/vue';
import { Toggle, ToolbarButton, ToolbarRoot, TooltipProvider } from 'reka-ui';
import { watch } from 'vue';
import { useAuthStore } from './auth/store';
import AnnotationList from './components/AnnotationList.vue';
import AnnotationComposer from './components/AnnotationComposer.vue';
import ColorSchemeMenu from '@anncur/ui/ColorSchemeMenu.vue';
import HintTooltip from '@anncur/ui/HintTooltip.vue';
import { BatchReview, FakeGuestPanel, IndividualsPanel, SuggestPanel } from './components/lazy';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import UndoList from './components/UndoList.vue';
import UserMenu from './components/UserMenu.vue';
import { forgetCurrentUser } from './current-user';
import { partFailed } from './failed-parts';
import { createGuest, isFakeGuest, provideGuest } from './guest';
import { useAnnotationsStore } from './stores/annotations';
import { useProfilesStore } from './stores/profiles';
import { useBatchesStore } from './stores/batches';
import { useSuggestionsStore } from './stores/suggestions';
import { useUndoStore } from './stores/undo';
import { useTextSize } from './text-size';
import { useGuestSync } from './use-guest-sync';

const guest = createGuest();
provideGuest(guest);

const auth = useAuthStore();
const store = useAnnotationsStore();
const profiles = useProfilesStore();
const suggestions = useSuggestionsStore();
const batches = useBatchesStore();
const undo = useUndoStore();
const textSize = useTextSize();
const reload = () => location.reload();

// Everything the list shows depends on who is asking (ADR 0006), so a new
// identity (signing in or out, or another account) starts the store afresh,
// and the set of documents follows the frames that have guests.
let identity: string | undefined;
watch(
  () => [auth.status, auth.subject, guest.documents.value.map((d) => d.uri).join('\n')] as const,
  ([status, subject, joined]) => {
    if (status === 'loading') return;
    const who = status === 'authenticated' ? `user ${subject ?? ''}` : 'anonymous';
    if (who !== identity) {
      identity = who;
      store.resetSession();
      forgetCurrentUser();
      suggestions.clear();
      batches.clear(guest);
      undo.clear();
    }
    if (!joined) return;
    const uris = joined.split('\n');
    void profiles.load();
    const register = status === 'authenticated' ? guest.documents.value : [];
    void store.load(uris, { register }).then((current) => {
      if (current) store.startLive(uris);
    });
  },
  { immediate: true },
);

useGuestSync(guest, store);
</script>

<template>
  <TooltipProvider>
    <header
      class="flex flex-wrap items-center gap-2 border-b border-base-300 bg-base-200 px-3 py-2"
    >
      <h1 class="text-base font-semibold">AnnCur</h1>
      <ToolbarRoot class="flex gap-1" aria-label="Display">
        <HintTooltip :text="guest.highlightsVisible.value ? 'Hide highlights' : 'Show highlights'">
          <ToolbarButton as-child>
            <Toggle
              class="btn btn-sm btn-square btn-ghost aria-pressed:bg-base-200 aria-pressed:text-primary"
              aria-label="Hide highlights"
              :model-value="!guest.highlightsVisible.value"
              @update:model-value="guest.showHighlights(!$event)"
            >
              <component
                :is="guest.highlightsVisible.value ? Eye : EyeOff"
                class="size-5"
                aria-hidden="true"
              />
            </Toggle>
          </ToolbarButton>
        </HintTooltip>
        <HintTooltip text="Smaller text">
          <ToolbarButton
            class="btn btn-sm btn-square btn-ghost aria-pressed:bg-base-200 aria-pressed:text-primary"
            aria-label="Smaller text"
            :disabled="!textSize.canShrink.value"
            @click="textSize.shrink()"
          >
            <AArrowDown class="size-5" aria-hidden="true" />
          </ToolbarButton>
        </HintTooltip>
        <HintTooltip text="Larger text">
          <ToolbarButton
            class="btn btn-sm btn-square btn-ghost aria-pressed:bg-base-200 aria-pressed:text-primary"
            aria-label="Larger text"
            :disabled="!textSize.canGrow.value"
            @click="textSize.grow()"
          >
            <AArrowUp class="size-5" aria-hidden="true" />
          </ToolbarButton>
        </HintTooltip>
        <ColorSchemeMenu toolbar />
      </ToolbarRoot>
      <UserMenu />
    </header>
    <FakeGuestPanel v-if="isFakeGuest(guest)" :guest="guest" />
    <p v-if="auth.error" class="alert alert-soft alert-error mx-3 my-2" role="alert">
      {{ auth.error }}
    </p>
    <div v-if="partFailed" class="alert alert-soft alert-warning mx-3 my-2" role="alert">
      <RefreshCw class="size-5" aria-hidden="true" />
      <div>
        <p class="m-0 font-semibold">Part of the sidebar could not be loaded</p>
        <p class="m-0">
          It may have been updated since you opened it. Reloading brings it back; anything you have
          not saved is lost.
        </p>
      </div>
      <button type="button" class="btn btn-sm btn-warning" @click="reload">Reload</button>
    </div>
    <main class="p-3">
      <p
        v-if="guest.document.value"
        class="mb-2 truncate text-xs text-muted"
        :title="guest.document.value.uri"
      >
        <span
          class="mr-1 inline-block size-2 rounded-full"
          :class="store.live === 'open' ? 'bg-success' : 'bg-muted'"
          aria-hidden="true"
        ></span>
        <span class="sr-only" role="status">Live updates: {{ store.live }}.</span>
        {{ guest.document.value.title ?? guest.document.value.uri }}
        <span v-if="guest.documents.value.length > 1">
          and {{ guest.documents.value.length - 1 }} framed document{{
            guest.documents.value.length > 2 ? 's' : ''
          }}
        </span>
      </p>
      <ProblemAlert :problem="profiles.problem" />
      <UndoList />
      <AnnotationComposer v-if="auth.status === 'authenticated' && guest.document.value" />
      <SuggestPanel v-if="auth.status === 'authenticated' && guest.document.value" />
      <BatchReview v-if="auth.status === 'authenticated' && guest.document.value" />
      <p v-else-if="auth.status === 'anonymous'" class="text-muted">
        Public annotations are shown. Log in to annotate.
      </p>
      <IndividualsPanel />
      <AnnotationList />
    </main>
  </TooltipProvider>
</template>
