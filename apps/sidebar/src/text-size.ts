/**
 * The text size of the sidebar, in pixels. Remembered in this origin's
 * storage, so it follows the user from page to page.
 *
 * It sets the root's font size, so that daisyUI's controls, sized in rem,
 * grow with the text (ADR 0047): the text is `text-sm`, 14/16 of the root.
 */
import { computed, ref, watch } from 'vue';

export const TEXT_SIZES = [12, 13, 14, 16, 18, 20, 22, 24] as const;
export const DEFAULT_TEXT_SIZE = 14;
const STORAGE_KEY = 'anncur.sidebar.textSize';

function stored(): number {
  try {
    const value = Number(localStorage.getItem(STORAGE_KEY));
    if ((TEXT_SIZES as readonly number[]).includes(value)) return value;
  } catch {
    // Storage blocked: the default it is.
  }
  return DEFAULT_TEXT_SIZE;
}

const size = ref(stored());
watch(
  size,
  (value, old) => {
    document.documentElement.style.fontSize = `${(value * 16) / 14}px`;
    if (old === undefined) return;
    try {
      localStorage.setItem(STORAGE_KEY, String(value));
    } catch {
      // Not remembered, still applied.
    }
  },
  { immediate: true },
);

export function useTextSize() {
  const index = computed(() => (TEXT_SIZES as readonly number[]).indexOf(size.value));
  return {
    size,
    canShrink: computed(() => index.value > 0),
    canGrow: computed(() => index.value < TEXT_SIZES.length - 1),
    shrink() {
      if (index.value > 0) size.value = TEXT_SIZES[index.value - 1]!;
    },
    grow() {
      if (index.value < TEXT_SIZES.length - 1) size.value = TEXT_SIZES[index.value + 1]!;
    },
  };
}
