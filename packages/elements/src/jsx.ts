/**
 * JSX types for every `wa-*` element, for a React or Preact app:
 * `import type {} from '@substrat-run/elements/jsx'`. Web Awesome generates them from its
 * custom-elements manifest; this only re-points the import so an app depends on this
 * package alone.
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      /** The views, filters and search of a read (`<sub-filter-bar>`): `views`, `filters` and `query` are properties, so set them through a ref in React 18; read `sub-filter-change` for the next query. */
      'sub-filter-bar': {
        searchable?: boolean;
        'search-label'?: string;
        'min-search'?: number;
        debounce?: number;
        searching?: boolean;
        lang?: string;
        id?: string;
        class?: string;
        slot?: string;
        children?: unknown;
        ref?: unknown;
        key?: unknown;
      };
      /** One record's read view (`<sub-entity-detail>`): `fields`, `load`, `record`, `actions` and `related` are properties, so set them through a ref in React 18. */
      'sub-entity-detail': {
        heading?: string;
        lang?: string;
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

export type {} from '@awesome.me/webawesome/dist/custom-elements-jsx.d.ts';
