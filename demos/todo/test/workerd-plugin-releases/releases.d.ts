/** What `vitest.plugin-releases.config.ts` writes: one scope host class per release, the facet switch, and what Notes
 * declares (read through here, since Notes is outside this package's root and depends on it). */
declare module 'plugin-releases' {
  type Release = 'now' | 'floor';
  export const sides: Record<Release, Pick<typeof import('@substrat-run/adapter-cloudflare'), 'CloudflareScopeHost'> & { RELEASE: string }>;
  export const MODULES: readonly import('@substrat-run/kernel').ModuleRegistration[];
  export const ROLES: import('@substrat-run/contracts').RoleDefinition[];
  export const permissions: ReturnType<typeof import('@substrat-run/contracts').definePermissions>;
  /** What Todo itself declares: the modules of the host a plugin runs inside. */
  export const TODO_MODULES: typeof MODULES;
  export const todoPermissions: typeof permissions;
  export const NOTEPAD_CONTRACT: string;
  export const facetOf: Map<string, Release>;
}
