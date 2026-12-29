<script setup lang="ts">
import type { AclEntry, PrincipalRef, Problem } from '@anncur/api-client';
import type { JsonValue, Permission, ValidationError } from '@anncur/model';
import { computed, ref, shallowRef, watch } from 'vue';
import type { AnnotationDraft } from '../api/annotations';
import { writable } from '../profiles/schema';
import { useCurrentLinksStore } from '../stores/current-links';
import { useProfilesStore } from '../stores/profiles';
import AclEditor from './AclEditor.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import StructuredBodyEditor from './StructuredBodyEditor.vue';
import TextualBodyEditor from './TextualBodyEditor.vue';

const props = defineProps<{
  draft: AnnotationDraft;
  submitLabel?: string | undefined;
  busy?: boolean | undefined;
  /** Saving has to wait, while the draft can still be edited or given up. */
  held?: boolean | undefined;
  problem?: Problem | undefined;
  placeholder?: string | undefined;
  /** Offer sharing controls whose grants go out with the draft (new annotations only). */
  sharing?: boolean | undefined;
}>();
const emit = defineEmits<{ save: [draft: AnnotationDraft]; cancel: []; reload: [] }>();

const profiles = useProfilesStore();
const currentLinks = useCurrentLinksStore();

const text = ref(props.draft.text);
const tags = ref<string[]>([...props.draft.tags]);
const profileIri = ref(props.draft.structured?.profile ?? '');
const structuredValue = shallowRef<JsonValue>(props.draft.structured?.value ?? {});
const errors = ref<ValidationError[]>([]);
const acl = ref<AclEntry[]>([...(props.draft.acl ?? [])]);

// A reload after a conflict replaces the draft under the editor.
watch(
  () => props.draft,
  (draft) => {
    text.value = draft.text;
    tags.value = [...draft.tags];
    profileIri.value = draft.structured?.profile ?? '';
    structuredValue.value = draft.structured?.value ?? {};
    errors.value = [];
    acl.value = [...(draft.acl ?? [])];
  },
);

const profile = computed(() => (profileIri.value ? profiles.byIri(profileIri.value) : undefined));
// A body that already has a derived profile can still be edited; a new one cannot be given it.
const choices = computed(() => {
  const list = writable(profiles.profiles);
  const current = profile.value;
  return current && !list.includes(current) ? [...list, current] : list;
});
const conflict = computed(() => props.problem?.status === 412);
const empty = computed(
  () => !text.value.trim() && tags.value.length === 0 && profile.value === undefined,
);

function onProfileChange(event: Event): void {
  profileIri.value = (event.target as HTMLSelectElement).value;
  structuredValue.value = profile.value ? currentLinks.initialValue(profile.value) : {};
  errors.value = [];
}

function toggleGrant(principal: PrincipalRef, permission: Permission, grant: boolean): void {
  const rest = acl.value.filter(
    (e) => !(e.principal.id === principal.id && e.permission === permission),
  );
  acl.value = grant ? [...rest, { principal, permission }] : rest;
}

function submit(): void {
  const draft: AnnotationDraft = { text: text.value, tags: tags.value };
  if (profile.value) {
    // Who made the body stays with it while it keeps its profile (ADR 0034).
    const { creator, created } =
      props.draft.structured?.profile === profile.value.iri ? props.draft.structured : {};
    draft.structured = {
      profile: profile.value.iri,
      value: structuredValue.value,
      ...(creator !== undefined ? { creator } : {}),
      ...(created !== undefined ? { created } : {}),
    };
    errors.value = profiles.validate({
      type: 'StructuredBody',
      profile: profile.value.iri,
      value: structuredValue.value,
    });
    if (errors.value.length) return;
  }
  if (props.sharing && acl.value.length) draft.acl = acl.value;
  emit('save', draft);
}
</script>

<template>
  <form class="my-1.5 grid gap-2" @submit.prevent="submit">
    <TextualBodyEditor v-model="text" v-model:tags="tags" :placeholder="placeholder" />
    <label v-if="choices.length" class="flex items-center gap-2 text-[0.9em] text-muted">
      Structured data
      <select class="select w-auto" name="profile" :value="profileIri" @change="onProfileChange">
        <option value="">None</option>
        <option v-for="p in choices" :key="p.iri" :value="p.iri">{{ p.title }}</option>
      </select>
    </label>
    <StructuredBodyEditor
      v-if="profile"
      v-model="structuredValue"
      :profile="profile"
      :errors="errors"
    />
    <details v-if="sharing" class="group">
      <summary class="cursor-pointer text-[0.9em] text-muted group-open:mb-1.5">
        Sharing
        <span class="text-muted">{{
          acl.length ? `(${new Set(acl.map((e) => e.principal.id)).size} shared)` : '(only you)'
        }}</span>
      </summary>
      <AclEditor :entries="acl" :busy="busy" @toggle="toggleGrant" />
    </details>
    <ProblemAlert :problem="conflict ? undefined : problem" />
    <!-- One child: the alert is a grid that lays each child out as a column. -->
    <div v-if="conflict" class="alert alert-soft alert-error" role="alert">
      <p class="m-0">
        Someone else changed this annotation since you opened it.
        <button type="button" class="link link-primary" @click="emit('reload')">
          Load the latest version
        </button>
        and apply your change again.
      </p>
    </div>
    <div class="flex items-center gap-2">
      <button type="submit" class="btn btn-primary" :disabled="busy || held || empty">
        {{ submitLabel ?? 'Save' }}
      </button>
      <button class="btn" type="button" :disabled="busy" @click="emit('cancel')">Cancel</button>
    </div>
  </form>
</template>
