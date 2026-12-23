/**
 * §8 of the target architecture (D-91, #3466): which pushed apps' scope facets reach the network
 * through the platform's egress gate, from the control plane's `FACET_EGRESS_APPS`. The uploader binds
 * `SUBSTRAT_FACET_EGRESS=gate` (contracts' `PLATFORM_FACET_EGRESS_VAR`) on the scripts of the apps it
 * names whose release carries a scope facet, at each app's next upload or serve, and refuses that
 * upload when the gate is not bound with the version's declared hosts or the release carries no facet
 * exit, so a named app never loses its network without being told. Unset in every environment, so no
 * facet has a network.
 */
import { appsNamed, type AppSelection } from './app-selection.js';

export const FACET_EGRESS_SETTING = 'FACET_EGRESS_APPS';

/** `all`, or exact registry app IDs, comma-separated. Unset selects none; anything else is refused and selects none. */
export function facetEgressApps(setting: unknown): AppSelection {
  return appsNamed(setting);
}
