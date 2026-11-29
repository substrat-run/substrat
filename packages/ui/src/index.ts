// @substrat-run/ui — the shared design-system primitives.
//
// Token-driven React components (inline styles + CSS custom properties only, no
// external CSS beyond the token files): the app shell, the page layout, the icons and
// the few controls an app that registers no Web Awesome still draws. The form controls,
// tables and dialogs are in `@substrat-run/ui/wa`, drawn by Web Awesome. Consumed as
// source by the Vite apps — there is no build step; the app bundler transpiles the
// TSX. The design tokens ride along at `@substrat-run/ui/styles.css`.
export * from './components';
export * from './hooks';
export * from './request-state';
