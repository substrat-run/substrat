/**
 * JSX types for every `wa-*` element, for a React or Preact app:
 * `import type {} from '@substrat-run/elements/jsx'`. Web Awesome generates them from its
 * custom-elements manifest; this only re-points the import so an app depends on this
 * package alone.
 */
export type {} from '@awesome.me/webawesome/dist/custom-elements-jsx.d.ts';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      /** The app frame (`<sub-app-shell>`): `items` is a property, so set it through a ref in React 18. */
      'sub-app-shell': {
        layout?: 'side' | 'top';
        current?: string;
        brand?: string;
        'mobile-breakpoint'?: string;
        id?: string;
        class?: string;
        slot?: string;
        children?: unknown;
        ref?: unknown;
        key?: unknown;
      };
    }
  }
}
