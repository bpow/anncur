<script setup lang="ts">
import { Check, Monitor, Moon, Sun } from '@lucide/vue';
import {
  DropdownMenuContent,
  DropdownMenuItemIndicator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  ToolbarButton,
} from 'reka-ui';
import { computed } from 'vue';
import { useColorScheme, type ColorScheme } from './color-scheme';
import HintTooltip from './HintTooltip.vue';

/** In a Reka toolbar, the trigger is one of its buttons, so arrow keys reach it. */
defineProps<{ toolbar?: boolean }>();

const scheme = useColorScheme();
const choices: { value: ColorScheme; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'Match the system', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
];
const current = computed(() => choices.find((c) => c.value === scheme.value) ?? choices[0]!);
</script>

<template>
  <DropdownMenuRoot :modal="false">
    <!-- The menu's trigger outside the tooltip: inside it, the trigger would anchor the tooltip, not the menu. -->
    <DropdownMenuTrigger as-child>
      <HintTooltip :text="`Colour scheme: ${current.label.toLowerCase()}`">
        <component
          :is="toolbar ? ToolbarButton : 'button'"
          type="button"
          class="btn btn-sm btn-square btn-ghost"
          aria-label="Colour scheme"
        >
          <component :is="current.icon" class="size-5" aria-hidden="true" />
        </component>
      </HintTooltip>
    </DropdownMenuTrigger>
    <!-- Not portalled: inside the header, the menu stays in its landmark. -->
    <DropdownMenuContent
      class="z-10 min-w-44 rounded-box border border-base-300 bg-base-100 p-1 text-sm shadow-md"
      align="end"
    >
      <DropdownMenuRadioGroup v-model="scheme">
        <DropdownMenuRadioItem
          v-for="choice in choices"
          :key="choice.value"
          :value="choice.value"
          class="flex cursor-default items-center gap-2 rounded-field relative py-1 pr-2.5 pl-7 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary forced-colors:focus-visible:outline-[Highlight] data-highlighted:bg-base-200"
        >
          <DropdownMenuItemIndicator class="absolute left-2">
            <Check class="size-4" aria-hidden="true" />
          </DropdownMenuItemIndicator>
          <component :is="choice.icon" class="size-4" aria-hidden="true" />
          {{ choice.label }}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenuRoot>
</template>
