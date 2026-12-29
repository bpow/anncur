# 0047. daisyUI, Reka UI and a shared UI package for the sidebar and the management site

**Status:** Accepted (2026-12-04)

**Date:** 2026-12-03

## Context

The sidebar and the management site are styled with about 1,700 lines of hand-written CSS, which come to look less and less alike:

- They use two sets of colour variables (`--surface`/`--text` in the sidebar, `--fg`/`--bg` on the site). The sidebar has a dark mode; the site doesn't.
- Both use Reka UI directly for the few complex widgets: dialogs, comboboxes, collapsibles.
- Components that do the same job are written twice. `ConfirmDialog` is copied line for line; `ProblemAlert`, `UserMenu` and `SharingPanel` have drifted apart.

ADR 0009 made the sidebar a Vue + Vite app and the site a Nuxt app, and expected the two to share components. Nothing shares them yet.

ADR 0046, proposed on `feat/ui-trial`, answers this with Nuxt UI. Its trial worked, at a cost: about 90 KiB more JavaScript on the site, selects and checkboxes that have no native element, and setup that has to be kept right by hand (which components and icons to generate styles for, one copy of Nuxt UI shared by the apps and the package). This ADR is the alternative it is compared with: the same shared package, styled with daisyUI on top of the Reka UI and native controls the apps already use.

## Decision

- **daisyUI** (MIT) styles both apps. It is a Tailwind CSS v4 plugin made only of CSS: component classes (`btn`, `input`, `select`, `checkbox`, `badge`, `alert`, `modal`, `menu`, `table`) and themes as CSS variables. It brings no JavaScript.
  - Plain controls stay native elements (`<button>`, `<input>`, `<select>`, `<textarea>`, `<input type="checkbox">`) with daisyUI's classes, so they keep their native behaviour and accessibility, and tests set them as before.
  - Reka UI stays for what native elements don't do: dialogs, comboboxes, the tags input, collapsibles, tooltips and menus. daisyUI's classes give them their look; their state stays Reka's (`data-state`), not daisyUI's CSS-only mechanisms (focus for dropdowns, hidden checkboxes for collapses, `<dialog>` for modals).
- **`packages/ui` (`@anncur/ui`)** holds the components both apps use, as in ADR 0046: shipped as source (`.vue` and `.ts`), compiled by each app's build, with no `dist/`.
  - It lists Vue and Reka UI as peer dependencies, and each app resolves them from itself (`resolve.dedupe`), so the package and the app share one copy.
  - Each app tells Tailwind to scan the package (`@source`). Nothing else needs listing: Tailwind generates daisyUI's classes, like its own, for the class names it finds.
- **Icons** are Lucide's, imported as Vue components from `@lucide/vue` (ISC), so the bundle holds only those imported. Nothing is fetched from another server. Fonts are the system stack, as before.
- **One theme** for both apps, a light and a dark daisyUI theme defined in `@anncur/ui`'s `theme.css`. They follow the browser's colour scheme (`prefers-color-scheme`), as the sidebar does today.
  - A menu in each app's header (`ColorSchemeMenu`) lets the reader choose light or dark over the browser's scheme, or go back to matching it. The choice is kept in localStorage and set as daisyUI's `data-theme` on the root element. The sidebar and the site share it when they are served from one origin, as in production.
  - The choice applies before the first paint: the sidebar applies it before it mounts, and the site's server-rendered landing page by a one-line script in its head, which its policy allows (`script-src 'unsafe-inline'`). The sidebar's policy allows no inline script and needs none.
  - The colours are the sidebar's, chosen for contrast: text at 4.5:1 or more on every surface, and the edges that identify a control (`--color-control`) at 3:1. daisyUI's own defaults draw control borders fainter than that.
  - The sidebar's text-size control sets the root font size, so Tailwind's text sizes and daisyUI's controls, which are sized in `rem`, scale together. The toolbar scales with them.
- **Size budget for the sidebar**, as in ADR 0046: it loads everything up front (224 KiB gzipped of JavaScript today), and the migration mustn't grow that by more than an agreed amount. Splitting the sidebar into separately loaded parts comes with it.
- **The guest and the PDF viewer are left out.** The guest runs inside other people's pages and must not bring Tailwind with it.

## Consequences

- Both apps look the same and share dark mode. Most hand-written CSS is replaced by daisyUI's classes and Tailwind's utilities in templates.
- `ConfirmDialog`, `ProblemAlert` and the like exist once.
- New dependencies: Tailwind CSS v4, daisyUI and `@lucide/vue`.
- Components are ours to write: daisyUI has no Vue components, so the package holds the few wrappers the apps need, and their accessibility is ours to check. The axe checks in the e2e suites cover them.
- daisyUI's major versions rename classes (v4 to v5 did). An upgrade is a search-and-replace over templates, not a change of components.
- `@anncur/ui` is the first workspace package used from source rather than from `dist/`. AGENTS.md has to say so.
- Tailwind's base styles reset browser defaults (headings, lists, links). Each app keeps a small base layer for plain elements in page text.
- The site adds Tailwind through its Vite plugin, cast in `nuxt.config.ts`: Nuxt's config types come from the workspace's Vite 7 while Nuxt runs Vite 8. The cast can go once the workspace moves to Vite 8.
- Tailwind generates a daisyUI component whenever its name appears in the source, and names such as `status`, `label` and `list` appear there as ordinary words. `theme.css` excludes the components the apps don't use. A component that comes into use has to be taken off that list.

## Trial results

The trial branch (`feat/daisyui-trial`) ports every page of the site and every panel of the sidebar, and carries over from `feat/ui-trial` what doesn't depend on the library: the shared annotation display (`MarkdownText`, `StructuredBodyView`, `AnchoringBadge`, `HintTooltip`), names for linked annotations on the site, the split sidebar with its reload notice, and `sideEffects` in the workspace packages.

- Selects, checkboxes, inputs and textareas stay native, so the unit tests set them as before. Tests that found elements by the old class names now find them by role, label or text; a few classes are kept only as hooks for tests (`tag`, `term`, `chip`, `hovered`).
- daisyUI's defaults needed three corrections for contrast, kept in `theme.css`: control edges and plain button borders at 3:1, and table headings at 4.5:1. Links in text are underlined again, as they were before the port; axe flagged them otherwise.
- `pnpm check`, the site, sidebar and guest e2e suites (with their axe checks), the guest and extension browser suites and the production image build all pass.

Built from each branch with the same scripts. Sizes are gzipped.

| | `main` | Nuxt UI (`feat/ui-trial`) | daisyUI (`feat/daisyui-trial`) |
|---|---|---|---|
| Sidebar JavaScript before it first renders | 224 KiB | 172 KiB | 118 KiB |
| Sidebar JavaScript in all | 224 KiB | 329 KiB | 242 KiB |
| Sidebar CSS | 4 KiB | 12 KiB | 10 KiB |
| Site, JavaScript fetched loading `/` | 158 KiB | 300 KiB | 210 KiB |
| Site, CSS fetched loading `/` | 5 KiB | 15 KiB | 12 KiB |

- Of the site's 52 KiB more JavaScript, 44 KiB is markdown-it, which comes with rendering comments as Markdown (the shared display), not with daisyUI. Both trial branches include it. daisyUI itself brings no JavaScript; Lucide's icons and the shared components make up the rest.
- The sidebar's JavaScript in all grows by 18 KiB, mostly the shared display and the icons, and what it loads before the first render falls by 106 KiB, because Ajv, markdown-it and the editor load later.

## References

- ADR 0009, ADR 0020, ADR 0021, ADR 0022; ADR 0046 on `feat/ui-trial`
- [daisyUI](https://daisyui.com), [Reka UI](https://reka-ui.com), `docs/third-party-notices.md`
