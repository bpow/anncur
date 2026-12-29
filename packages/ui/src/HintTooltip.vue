<script setup lang="ts">
import { TooltipContent, TooltipPortal, TooltipRoot, TooltipTrigger } from 'reka-ui';

defineProps<{ text: string }>();
// The root renders nothing, so what a wrapping as-child trigger passes goes on to the button.
defineOptions({ inheritAttrs: false });
</script>

<template>
  <TooltipRoot>
    <TooltipTrigger as-child v-bind="$attrs">
      <slot />
    </TooltipTrigger>
    <TooltipPortal>
      <TooltipContent
        class="z-10 max-w-64 rounded-field border border-base-300 bg-base-100 px-2 py-1 text-xs shadow-md"
        side="bottom"
        :side-offset="4"
        :collision-padding="8"
      >
        {{ text }}
      </TooltipContent>
    </TooltipPortal>
  </TooltipRoot>
</template>
