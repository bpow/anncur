<script setup lang="ts">
import { useAuthStore } from '../auth/store';

const auth = useAuthStore();
</script>

<template>
  <div class="ml-auto flex items-center gap-2">
    <template v-if="auth.status === 'loading'">
      <span class="text-muted">Checking session…</span>
    </template>
    <template v-else-if="auth.status === 'authenticated'">
      <span class="max-w-40 truncate" :title="auth.subject">{{ auth.displayName }}</span>
      <button class="btn btn-sm" type="button" @click="auth.logout()">Log out</button>
    </template>
    <template v-else>
      <button type="button" class="btn btn-sm btn-primary" @click="auth.login()">Log in</button>
    </template>
  </div>
</template>
