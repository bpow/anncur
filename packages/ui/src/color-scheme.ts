/**
 * The colour scheme the reader chose: the browser's (`system`), or always light or dark. The
 * choice is kept in localStorage, which the sidebar and the site share when they are served from
 * one origin, and applied as daisyUI's `data-theme` on the root element.
 */
import { effectScope, ref, watch, type Ref } from 'vue';

export type ColorScheme = 'system' | 'light' | 'dark';

const KEY = 'anncur-color-scheme';

/**
 * Applies the stored choice before the first paint, for a page rendered on the server. It has to
 * be inline in the page's head, so it can't import anything.
 */
export const colorSchemeScript = `try{var s=localStorage.getItem('${KEY}');if(s==='light'||s==='dark')document.documentElement.dataset.theme='anncur-'+s}catch(e){}`;

function stored(): ColorScheme {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

export function applyColorScheme(scheme: ColorScheme = stored()): void {
  const root = document.documentElement;
  if (scheme === 'system') delete root.dataset['theme'];
  else root.dataset['theme'] = `anncur-${scheme}`;
}

let shared: Ref<ColorScheme> | undefined;

/** The reader's choice; setting it stores and applies it. */
export function useColorScheme(): Ref<ColorScheme> {
  if (shared) return shared;
  const scheme = ref(stored());
  // Detached, so that the first component to ask doesn't take the watcher with it when unmounted.
  effectScope(true).run(() =>
    watch(scheme, (value) => {
      try {
        if (value === 'system') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, value);
      } catch {
        // Without storage the choice lasts until the page is left.
      }
      applyColorScheme(value);
    }),
  );
  // A choice made in another tab, or in the sidebar on a page of the site.
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) scheme.value = stored();
  });
  return (shared = scheme);
}
