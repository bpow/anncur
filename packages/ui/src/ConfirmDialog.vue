<script setup lang="ts">
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
  AlertDialogTrigger,
} from 'reka-ui';

/** Asks before a destructive action; the slot is the button that opens it. */
defineProps<{ title: string; description: string; action: string }>();
const emit = defineEmits<{ confirm: [] }>();
</script>

<template>
  <AlertDialogRoot>
    <AlertDialogTrigger as-child>
      <slot />
    </AlertDialogTrigger>
    <AlertDialogPortal>
      <AlertDialogOverlay class="fixed inset-0 z-50 bg-black/35" />
      <AlertDialogContent
        class="fixed top-1/2 left-1/2 z-50 w-[min(24rem,calc(100vw-2rem))] -translate-1/2 rounded-box border border-base-300 bg-base-100 p-4 shadow-lg"
      >
        <AlertDialogTitle class="font-semibold">{{ title }}</AlertDialogTitle>
        <AlertDialogDescription class="mt-1 text-sm text-muted">{{
          description
        }}</AlertDialogDescription>
        <div class="mt-4 flex justify-end gap-2">
          <AlertDialogCancel type="button" class="btn">Cancel</AlertDialogCancel>
          <AlertDialogAction type="button" class="btn btn-error" @click="emit('confirm')">
            {{ action }}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
