import { shallowRef } from 'vue';
import type { renderMarkdown } from './markdown';

/**
 * markdown-it is large, so it loads beside the first render rather than before
 * it; until it arrives a comment shows as the text it was typed as (`MarkdownText`).
 */
export const markdown = shallowRef<typeof renderMarkdown>();
export const markdownLoaded = import('./markdown').then(
  (m) => {
    markdown.value = m.renderMarkdown;
  },
  // Comments stay as typed. The sidebar offers a reload; Nuxt reloads the site on its next navigation.
  () => undefined,
);
