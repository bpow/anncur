<script setup lang="ts">
import { ClientOnly, NuxtLink } from '#components';
import { useRoute } from '#imports';
import ColorSchemeMenu from '@anncur/ui/ColorSchemeMenu.vue';
import UserMenu from '../components/UserMenu.vue';
import AdminNav from '../components/AdminNav.vue';
import AccountStatusBanner from '../components/AccountStatusBanner.vue';

/** A page with `wide: true` in its meta lays out the window's whole width itself. */
const route = useRoute();
</script>

<template>
  <div class="flex min-h-screen flex-col">
    <header class="flex items-center gap-6 border-b border-base-300 bg-base-200 px-5 py-2.5">
      <NuxtLink to="/" class="font-semibold text-base-content! no-underline!">Annotations</NuxtLink>
      <nav
        aria-label="Main"
        class="flex flex-1 gap-4 [&_a]:text-muted [&_a]:no-underline [&_a]:hover:underline [&_a.router-link-active]:font-semibold [&_a.router-link-active]:text-base-content"
      >
        <NuxtLink to="/groups">Groups</NuxtLink>
        <NuxtLink to="/browse">Annotations</NuxtLink>
        <NuxtLink to="/suggestions">Suggestions</NuxtLink>
        <NuxtLink to="/variants">Variants</NuxtLink>
        <ClientOnly><AdminNav /></ClientOnly>
      </nav>
      <ClientOnly>
        <ColorSchemeMenu />
        <UserMenu />
      </ClientOnly>
    </header>
    <main class="my-6" :class="route.meta['wide'] ? 'px-5' : 'mx-auto w-[min(64rem,100%-2.5rem)]'">
      <ClientOnly><AccountStatusBanner /></ClientOnly>
      <slot />
    </main>
  </div>
</template>
