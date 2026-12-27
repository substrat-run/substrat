/**
 * JSX types, for a React or Preact app: `import type {} from '@substrat-run/elements/jsx'`.
 *
 * **`wa-*`**: Web Awesome generates the types of its own elements from its custom-elements manifest;
 * this only re-points the import so an app depends on this package alone. They apply as soon as this is imported.
 *
 * **`sub-*`**: `SubstratElementsJsx` is a type, and nothing applies until the app writes its own line (the
 * recipe is in the reference). It is read off the `HTMLElementTagNameMap` each element file declares, so a new
 * element is in it with no entry here: the tags are the `sub-*` keys of that map, and each tag's properties are
 * the element's own public, writable, non-method members. A property holding a string, number or boolean is
 * also an attribute, named by the property in kebab-case (`pageSize` is `page-size`): every element names its
 * attribute that way, and a test holds it. An app that declares its own entry for a tag keeps it, and leaves
 * that tag out of the type it extends.
 */
export type {} from '@awesome.me/webawesome/dist/custom-elements-jsx.d.ts';
import type { LitElement } from 'lit';

/**
 * The modules that declare the `sub-*` elements. Naming them in a type that is exported brings each one's
 * `HTMLElementTagNameMap` entry into the program an app compiles, which an empty `import type {}` would not:
 * a declaration file drops it. A test holds that every element file is in this list.
 */
export type SubstratElementModules = [
  typeof import('./activity.js'),
  typeof import('./assistant.js'),
  typeof import('./attachments.js'),
  typeof import('./auth-gate.js'),
  typeof import('./avatar.js'),
  typeof import('./chart.js'),
  typeof import('./date-input.js'),
  typeof import('./entity-detail.js'),
  typeof import('./entity-form.js'),
  typeof import('./entity-table.js'),
  typeof import('./filter-bar.js'),
  typeof import('./kanban.js'),
  typeof import('./reference-picker.js'),
  typeof import('./row-menu.js'),
  typeof import('./stat-tile.js'),
  typeof import('./user-menu.js'),
];

/** `pageSize` as `page-size`. */
export type Kebab<S extends string> = S extends `${infer Head}${infer Tail}`
  ? `${Head extends Lowercase<Head> ? Head : `-${Lowercase<Head>}`}${Kebab<Tail>}`
  : S;

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Method = (...args: never[]) => unknown;

/** An element's own writable properties: not `HTMLElement`'s or Lit's, not methods, not `readonly`. */
export type ElementProps<E extends HTMLElement> = {
  [K in keyof E as K extends keyof LitElement | keyof HTMLElement
    ? never
    : E[K] extends Method
      ? never
      : Equal<{ [Q in K]: E[Q] }, { -readonly [Q in K]: E[Q] }> extends true
        ? K
        : never]?: E[K];
};

type Primitive = string | number | boolean | null | undefined;

/** The properties an HTML attribute can carry, under their attribute names. */
export type ElementAttributes<E extends HTMLElement> = {
  [K in keyof ElementProps<E> as K extends string ? (Exclude<ElementProps<E>[K], Primitive> extends never ? Kebab<K> : never) : never]?: ElementProps<E>[K];
};

/** The `sub-*` tags the elements in this package define. */
export type SubstratTag = Extract<keyof HTMLElementTagNameMap, `sub-${string}`>;

/**
 * Every `sub-*` element as a JSX intrinsic element: its properties, its attributes, and `Host`, the attributes the
 * framework gives every element (`class`, `id`, `ref`, `children`, event handlers), which the app names:
 * `SubstratElementsJsx<React.HTMLAttributes<HTMLElement>>`.
 */
export type SubstratElementsJsx<Host = object> = {
  [Tag in SubstratTag]: Host & ElementProps<HTMLElementTagNameMap[Tag]> & ElementAttributes<HTMLElementTagNameMap[Tag]>;
};
