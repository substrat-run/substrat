/**
 * K-69: which pushed apps' scripts get the two alarm-side switches that nothing bound before, from the
 * control plane's settings. Both are read by the uploader at each app's next upload or in-place serve;
 * a script already deployed keeps what it was bound with until then. No environment sets either.
 *
 * - `VERTICAL_EXECUTOR_FIRST_DUE`: `all`, or exact registry app IDs, comma-separated. Their scripts get
 *   `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`, so a first attempt an operation's own tail missed is made by the
 *   scope's alarm, a grace after its event, rather than by the next pass.
 * - `VERTICAL_SWEEP_NET`: `compare:`, `on:` or `retired:` followed by `all` or the same list. Their scripts get
 *   `SUBSTRAT_SWEEP_NET` with that mode, so the sweeper becomes the net under the alarms. It proves a
 *   scope where the first-attempt switch is bound too, or where the app's script registers no executor
 *   (no connector events), so it has no first attempts to make. `retired` is no sweeper: each scope visits
 *   itself. A build that cannot keeps its sweeper as if nothing were bound. After a serve under a mode changed
 *   to or from `retired`, reconcile the app's scopes: that is when each takes its work, or the sweeper its own.
 *
 * Unset selects none, and the upload is exactly what it was without these settings. Anything else that
 * does not parse is refused and also selects none.
 */
import { SWEEP_NET_MODES, type SweepNetMode } from '@substrat-run/kernel';
import { appsNamed, type AppSelection } from './app-selection.js';

export const EXECUTOR_FIRST_DUE_SETTING = 'VERTICAL_EXECUTOR_FIRST_DUE';
export const SWEEP_NET_SETTING = 'VERTICAL_SWEEP_NET';

/** A switch's own value written where its apps go, which `appsNamed` would read as an app called that. */
const SWITCH_VALUES: ReadonlySet<string> = new Set(['alarm', ...SWEEP_NET_MODES]);
const naming = (setting: unknown): AppSelection => {
  const apps = appsNamed(setting);
  return apps.state === 'selected' && apps.apps !== 'all' && [...apps.apps].some((app) => SWITCH_VALUES.has(app))
    ? { state: 'refused', reason: 'expected `all` alone, or exact registry app IDs such as acme/todo, not the switch value' }
    : apps;
};

/** `all`, or exact registry app IDs, comma-separated. */
export function executorFirstDueApps(setting: unknown): AppSelection {
  return naming(setting);
}

export type SweepNetSelection =
  | { state: 'none' }
  | { state: 'selected'; mode: SweepNetMode; apps: ReadonlySet<string> | 'all' }
  | { state: 'refused'; reason: string };

/** `<mode>:<apps>`, the mode `compare`, `on` or `retired` and the apps as `executorFirstDueApps` reads them. */
export function sweepNetApps(setting: unknown): SweepNetSelection {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  const refused = { state: 'refused', reason: 'expected `compare:`, `on:` or `retired:` followed by `all` or exact registry app IDs, such as compare:acme/todo' } as const;
  if (typeof setting !== 'string') return refused;
  const colon = setting.indexOf(':');
  if (colon < 0) return refused;
  const mode = setting.slice(0, colon).trim();
  if (!(SWEEP_NET_MODES as readonly string[]).includes(mode)) return refused;
  const apps = naming(setting.slice(colon + 1));
  if (apps.state !== 'selected') return refused;
  return { state: 'selected', mode: mode as SweepNetMode, apps: apps.apps };
}
