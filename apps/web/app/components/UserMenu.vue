<script setup lang="ts">
import { NuxtLink } from '#components';
import { useRoute } from '#imports';
import { useAuth } from '../composables/auth';

const auth = useAuth();
const route = useRoute();
</script>

<template>
  <div class="flex items-center gap-2.5">
    <template v-if="auth.status.value === 'authenticated'">
      <NuxtLink to="/me">{{ auth.displayName.value }}</NuxtLink>
      <span v-if="auth.isAdmin.value" class="badge badge-sm">admin</span>
      <button type="button" class="btn" @click="auth.logout()">Sign out</button>
    </template>
    <button
      v-else-if="auth.status.value === 'anonymous'"
      type="button"
      class="btn btn-primary"
      @click="auth.login(route.fullPath)"
    >
      Sign in
    </button>
  </div>
</template>
