import { BROKER_FACETS_SETTING, facetApps, SCOPE_FACETS_SETTING } from '@substrat-run/control-plane-api';
import { switchOf, type SwitchLineEnv } from './switch-line.js';

export interface FacetSettingsEnv extends SwitchLineEnv {
  SCOPE_FACETS?: string;
}

const refusalsLogged = new Set<string>();

/**
 * Track B (scope-facets.md §7, §8): the apps whose pushes may carry a scope's facet, and those whose pushes
 * may carry a broker's, each from its own setting alone. A setting that cannot be read opens none, once logged.
 */
export function facetUploadOptions(env: FacetSettingsEnv): { scopeFacetApps?: ReadonlySet<string> | 'all'; brokerFacetApps?: ReadonlySet<string> | 'all' } {
  const named = (setting: string, value: string | undefined) => {
    const selection = facetApps(value);
    if (selection.state === 'refused' && !refusalsLogged.has(setting)) {
      refusalsLogged.add(setting);
      console.warn(`No app is opened by ${setting}: ${selection.reason}`);
    }
    return selection.state === 'selected' ? selection.apps : undefined;
  };
  return { scopeFacetApps: named(SCOPE_FACETS_SETTING, env.SCOPE_FACETS), brokerFacetApps: named(BROKER_FACETS_SETTING, switchOf(env, BROKER_FACETS_SETTING)) };
}
