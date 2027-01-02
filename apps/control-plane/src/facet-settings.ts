import { BROKER_FACETS_SETTING, facetApps, SCOPE_FACETS_SETTING } from '@substrat-run/control-plane-api';

export interface FacetSettingsEnv {
  SCOPE_FACETS?: string;
  BROKER_FACETS?: string;
}

const refusalsLogged = new Set<string>();

/**
 * Track B (scope-facets.md §7, §8): the apps whose pushes may carry a scope's facet, and those whose pushes
 * may carry a broker's, each from its own setting alone. A setting that cannot be read opens none, once logged.
 */
export function facetUploadOptions(env: FacetSettingsEnv): { scopeFacetApps?: ReadonlySet<string> | 'all'; brokerFacetApps?: ReadonlySet<string> | 'all' } {
  const named = (setting: keyof FacetSettingsEnv) => {
    const selection = facetApps(env[setting]);
    if (selection.state === 'refused' && !refusalsLogged.has(setting)) {
      refusalsLogged.add(setting);
      console.warn(`No app is opened by ${setting}: ${selection.reason}`);
    }
    return selection.state === 'selected' ? selection.apps : undefined;
  };
  return { scopeFacetApps: named(SCOPE_FACETS_SETTING), brokerFacetApps: named(BROKER_FACETS_SETTING) };
}
