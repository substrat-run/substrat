/**
 * Track B (scope-facets.md §6, broker RFC §6.6): which pushed apps' scopes may move into a facet on
 * their own wake, from the control plane's `SCOPE_FACET_MOVE_APPS`. The uploader binds
 * `SUBSTRAT_SCOPE_FACET_MOVE=on` (`SCOPE_FACET_MOVE_VAR`) on the scripts of the apps it names that ship
 * the supervisor class beside the object form, at each app's next upload or serve, and the control
 * plane registers moves only for those apps. Withdrawing a move and rolling a moved scope back are open
 * whatever it names, so taking an app out of it, the way to stop, never shuts the way back: a rollback
 * needs the supervisor class on the script, not the switch. Unset in every environment, so no scope
 * moves; TEST sets it for a probe app first.
 */
import { appsNamed, type AppSelection } from './app-selection.js';

export const SCOPE_FACET_MOVE_SETTING = 'SCOPE_FACET_MOVE_APPS';

/** `all`, or exact registry app IDs, comma-separated. Unset selects none; anything else is refused and selects none. */
export function scopeFacetMoveApps(setting: unknown): AppSelection {
  return appsNamed(setting);
}
