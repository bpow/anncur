import { ref } from 'vue';

/**
 * Set when part of the sidebar fails to load. The parts load as they are first shown,
 * from files named after the build: once a new version is deployed, the files an open
 * sidebar was built with are gone, and only a reload brings the parts back. Vite reports
 * every failed dynamic import with `vite:preloadError`.
 */
export const partFailed = ref(false);

export function watchForFailedParts(target: Window = window): void {
  target.addEventListener('vite:preloadError', () => {
    partFailed.value = true;
  });
}
