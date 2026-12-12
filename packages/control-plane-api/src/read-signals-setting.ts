/**
 * #4361 row 6 (RFC live-client §4, §14): which pushed apps' scopes run read signals, from the control
 * plane's `VERTICAL_READ_SIGNALS`. The uploader binds `SUBSTRAT_READ_SIGNALS=on` (the kernel's
 * `READ_SIGNALS_BINDING`) on the scripts of the apps it names, at each app's next upload or serve.
 * Only TEST's control plane sets it; production leaves it unset, so no production script is bound.
 */
import { appsNamed, type AppSelection } from './app-selection.js';

export const READ_SIGNALS_SETTING = 'VERTICAL_READ_SIGNALS';

/** `all`, or exact registry app IDs, comma-separated. Unset selects none; anything else is refused and selects none. */
export function readSignalsApps(setting: unknown): AppSelection {
  return appsNamed(setting);
}
