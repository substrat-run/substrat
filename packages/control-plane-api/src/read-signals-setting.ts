/**
 * K-78 (RFC live-client §4, §14): which pushed apps' scopes run read signals, from the control plane's
 * `VERTICAL_READ_SIGNALS`. The uploader binds `SUBSTRAT_READ_SIGNALS=on` (the kernel's
 * `READ_SIGNALS_BINDING`) on the scripts of the apps it selects, at each app's next upload or serve.
 *
 * On by default: unset or blank selects every app. `off` is the stop button and selects none. `all` and a
 * list of exact app IDs keep their meaning, and anything else is refused, which selects none, as before.
 */
import { appsNamed, type AppSelection } from './app-selection.js';

export const READ_SIGNALS_SETTING = 'VERTICAL_READ_SIGNALS';
/** The value that turns signals off for every app at its next upload. */
export const READ_SIGNALS_OFF = 'off';

/** Unset or blank: every app. `off`: none. `all`, or exact registry app IDs, comma-separated. Anything else is refused and selects none. */
export function readSignalsApps(setting: unknown): AppSelection {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'selected', apps: 'all' };
  if (typeof setting === 'string' && setting.trim() === READ_SIGNALS_OFF) return { state: 'none' };
  return appsNamed(setting);
}
