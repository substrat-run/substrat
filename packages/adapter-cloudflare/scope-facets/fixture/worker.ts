/**
 * The fixture script: platform code only. Its scope class is the supervisor, and the app's code
 * (`facet.ts`, bundled by the suite's config) arrives as a var holding text, never imported here.
 * `ScratchDO` is a plain object whose storage the fence tests fill by hand.
 */
import { DurableObject } from 'cloudflare:workers';
import { defineScopeSupervisorDO, type ScopeSupervisorEnv } from '../../src/scope-supervisor-do.js';

export interface FixtureEnv extends ScopeSupervisorEnv {
  /** The inert facet bundle (`facet.ts`, bundled), as text. */
  FACET_BUNDLE: string;
  SCOPE: DurableObjectNamespace;
  SCRATCH: DurableObjectNamespace;
}

/** Short, so a test sees the pre-armed alarm fire; production's default is `DEFAULT_PREARM_MS`. */
export const FIXTURE_PREARM_MS = 400;

export const ScopeDO = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: 'facets-fixture',
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['probe', 'hold', 'claimTenant'],
});

export class ScratchDO extends DurableObject {}

/** No routes: the suite reaches the scope through the host, the way the platform does. */
export default {};
