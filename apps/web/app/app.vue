<script setup lang="ts">
import { NuxtLayout, NuxtPage } from '#components';
import { TooltipProvider } from 'reka-ui';
</script>

<template>
  <!-- HintTooltip, from @anncur/ui, needs a provider above it. -->
  <TooltipProvider>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </TooltipProvider>
</template>
