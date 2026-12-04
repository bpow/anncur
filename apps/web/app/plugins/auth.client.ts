import { createApiClient } from '@anncur/api-client';
import { defineNuxtPlugin, useRuntimeConfig } from '#imports';
import { watch } from 'vue';
import { API_KEY } from '../api/client';
import { createAuthStore } from '../auth/store';
import { createUserManager } from '../auth/user-manager';
import { forgetLinkedAnnotations } from '../composables/link-labels';

/**
 * Browser only: the session and the API client exist where the token is.
 * Nothing on the server knows who the user is (ADR 0009).
 */
export default defineNuxtPlugin((nuxtApp) => {
  const { public: config } = useRuntimeConfig();
  const auth = createAuthStore(
    createUserManager({
      // Empty means the issuer is this site's own origin (the embedded issuer, ADR 0028).
      issuer: config.oidcIssuer || window.location.origin,
      clientId: config.oidcClientId,
      origin: window.location.origin,
    }),
  );
  const api = createApiClient({ baseUrl: config.apiBase, token: () => auth.token() });
  nuxtApp.vueApp.provide(API_KEY, api);
  // What another session could read is fetched again under this one.
  watch(() => auth.user.value?.profile.sub, forgetLinkedAnnotations);
  void auth.init(api);
  return { provide: { auth } };
});
