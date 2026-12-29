import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv, type PreviewServer, type ViteDevServer } from 'vite';
import { devPort } from '../../dev-ports.ts';

/**
 * In development the API is proxied under the sidebar's own origin, which is
 * how production serves the two as well (the OpenAPI document's server URL
 * is `/`). `frame-ancestors` is the clickjacking defence from ADR 0007: only
 * the listed host origins may embed the sidebar. The app lives under
 * `/sidebar/`, where the API serves it in production (ADR 0021), so the
 * development URLs are the deployed ones. See README.md.
 *
 * VITE_OIDC_* fall back to OIDC_ISSUER and OIDC_CLIENT_ID from the
 * repository .env, then from deploy/zitadel/.bootstrap/oidc.env, which the
 * compose stack's provisioner writes, so the API and the sidebar name the
 * same client. VITE_EXTRACT_ENDPOINTS and VITE_FRAME_ANCESTORS fall back to
 * EXTRACT_ENDPOINTS and FRAME_ANCESTORS there, which the API reads too. The
 * ports come from dev-ports.ts.
 */
function provisionedEnv(): Record<string, string | undefined> {
  try {
    return parseEnv(
      readFileSync(new URL('../../deploy/zitadel/.bootstrap/oidc.env', import.meta.url), 'utf8'),
    );
  } catch {
    return {};
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'VITE_');
  const own = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), [
    'OIDC_',
    'EXTRACT_ENDPOINTS',
    'FRAME_ANCESTORS',
    'AUTH_MODE',
    'PUBLIC_URL',
  ]);
  // With the embedded issuer (ADR 0028) the issuer is the site's origin, which proxies /oidc to the
  // API, and the client is the issuer's own: the compose provisioner's file does not apply.
  const embedded = own['AUTH_MODE'] === 'embedded';
  const repo = embedded ? own : { ...provisionedEnv(), ...own };
  for (const [name, fallback] of [
    [
      'VITE_OIDC_ISSUER',
      embedded
        ? (repo['PUBLIC_URL'] ?? `http://localhost:${devPort('WEB_PORT')}`).replace(/\/$/, '')
        : repo['OIDC_ISSUER'],
    ],
    ['VITE_OIDC_CLIENT_ID', embedded ? 'anncur' : repo['OIDC_CLIENT_ID']],
    ['VITE_PDF_VIEWER_ORIGIN', `http://localhost:${devPort('PDF_VIEWER_PORT')}`],
    ['VITE_EXTRACT_ENDPOINTS', repo['EXTRACT_ENDPOINTS']],
  ] as const) {
    if (!env[name] && fallback) process.env[name] = fallback;
  }
  const apiTarget = env['VITE_API_PROXY_TARGET'] || `http://localhost:${devPort('PORT')}`;
  const frameAncestors =
    env['VITE_FRAME_ANCESTORS'] ||
    own['FRAME_ANCESTORS'] ||
    "'self' http://localhost:* http://127.0.0.1:*";
  // As the API serves it (apps/api/src/static.ts): the sign-in popup's return is never framed.
  const framePolicy = (url = '') => {
    let pathname = url.split(/[?#]/)[0] ?? '';
    try {
      // The server decodes the path before it picks the file.
      pathname = decodeURIComponent(pathname);
    } catch {
      // Left as sent: it names no file.
    }
    // By its last segment, wherever the path says it is: these servers also answer with the file
    // for `/sidebar/popup-callback` and `/sidebar//popup-callback.html`.
    const topLevel = /(^|\/)popup-callback(\.html)?\/*$/i.test(pathname);
    return `frame-ancestors ${topLevel ? "'none'" : frameAncestors}`;
  };
  const sendFramePolicy = (server: PreviewServer | ViteDevServer): void => {
    server.middlewares.use((request, response, next) => {
      response.setHeader('Content-Security-Policy', framePolicy(request.url));
      next();
    });
  };
  const proxy = Object.fromEntries(
    ['/annotations', '/x'].map((prefix) => [prefix, { target: apiTarget, changeOrigin: false }]),
  );
  return {
    base: '/sidebar/',
    plugins: [
      vue(),
      // Tailwind and daisyUI (ADR 0047).
      tailwindcss(),
      {
        name: 'frame-policy',
        configureServer: sendFramePolicy,
        configurePreviewServer: sendFramePolicy,
      },
    ],
    // `@anncur/ui` is linked from the workspace: resolve what it shares with the app from the app,
    // so that both use one copy.
    resolve: { dedupe: ['vue', 'reka-ui'] },
    server: { port: devPort('SIDEBAR_PORT'), strictPort: true, proxy },
    preview: { port: 4173, strictPort: true, proxy },
    build: {
      rollupOptions: {
        input: {
          main: 'index.html',
          'popup-callback': 'popup-callback.html',
          'silent-renew': 'silent-renew.html',
        },
      },
    },
  };
});
