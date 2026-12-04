import { shallowRef } from 'vue';
import type { renderMarkdown } from './markdown';

/**
 * markdown-it is a large part of the sidebar, so it loads beside the first render
 * rather than before it; until it arrives a comment shows as the text it was typed as.
 */
export const markdown = shallowRef<typeof renderMarkdown>();
export const markdownLoaded = import('./markdown').then(
  (m) => {
    markdown.value = m.renderMarkdown;
  },
  // Comments stay as typed; the sidebar offers a reload (failed-parts.ts).
  () => undefined,
);
