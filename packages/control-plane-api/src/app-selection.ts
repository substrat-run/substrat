/**
 * A control-plane setting that names the apps a platform switch is bound for: `all`, or exact registry
 * app IDs, comma-separated. `VERTICAL_INTENT_CAPS_BROKER` and `VERTICAL_READ_SIGNALS` read it this way.
 */
import { REGISTRY_APP } from './broker-delivery-lake.js';

export type AppSelection =
  | { state: 'none' }
  | { state: 'selected'; apps: ReadonlySet<string> | 'all' }
  | { state: 'refused'; reason: string };

/** Unset or blank selects no app; anything but `all` alone or a list of exact app IDs is refused, which also selects none. */
export function appsNamed(setting: unknown): AppSelection {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  if (typeof setting !== 'string') return { state: 'refused', reason: 'expected a comma-separated list of registry app IDs' };
  if (setting.trim() === 'all') return { state: 'selected', apps: 'all' };
  const apps = new Set(setting.split(',').map((app) => app.trim()));
  if ([...apps].some((app) => !REGISTRY_APP.test(app) || app === 'on' || app === 'all')) {
    return {
      state: 'refused',
      reason: 'expected `all` alone, or exact registry app IDs such as acme/todo',
    };
  }
  return { state: 'selected', apps };
}
