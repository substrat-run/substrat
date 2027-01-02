/** Notes' provision module, by the name `vitest.notes-both-forms.config.ts` gives it: Notes is outside this package's root. */
declare module 'notes-provision' {
  export const MODULES: readonly import('@substrat-run/kernel').ModuleRegistration[];
  export const permissions: ReturnType<typeof import('@substrat-run/contracts').definePermissions>;
}
