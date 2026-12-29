import { defineAsyncComponent } from 'vue';

/**
 * Parts of the sidebar that are not needed to show the annotations, loaded when
 * first rendered so that the sidebar does not load them all before it starts.
 */
export const AnnotationEditor = defineAsyncComponent(() => import('./AnnotationEditor.vue'));
export const SharingPanel = defineAsyncComponent(() => import('./SharingPanel.vue'));
export const SuggestPanel = defineAsyncComponent(() => import('./SuggestPanel.vue'));
export const BatchReview = defineAsyncComponent(() => import('./BatchReview.vue'));
export const IndividualsPanel = defineAsyncComponent(() => import('./IndividualsPanel.vue'));
export const FakeGuestPanel = defineAsyncComponent(() => import('./FakeGuestPanel.vue'));
