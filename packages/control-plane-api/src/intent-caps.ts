/**
 * B18 (K-74, owner decision 2026-12-08): which pushed apps' scopes refuse at nothing instead of at
 * the pending-intent caps (the drain reads in pages, #4183) while their intents are their broker's (`SUBSTRAT_INTENT_CAPS`, bound at
 * upload), from the control plane's `VERTICAL_INTENT_CAPS_BROKER`.
 *
 * Exact registry app IDs, comma-separated, or `all` for every app (owner decision 2026-12-11). The
 * setting only makes the lift possible: a scope still refuses at the caps unless it is told
 * `live` for production's broker on a version that binds the platform's broker (`intentCapsLifted`),
 * so naming an app before it is live, or `all`, changes nothing for the scopes the drain serves. The issuer whose mail the broker carries is
 * never bound (`wfp.ts`): its drain holds nothing for the broker until the issuer acknowledges the
 * live mail binding, so its intents are still the drain's.
 */
import { REGISTRY_APP } from './broker-delivery-lake.js';

export const INTENT_CAPS_SETTING = 'VERTICAL_INTENT_CAPS_BROKER';

/** Unset or blank selects no app; anything but `all` alone or a list of exact app IDs is refused, which also selects none. */
export function intentCapsBrokerApps(setting: unknown):
  | { state: 'none' }
  | { state: 'selected'; apps: ReadonlySet<string> | 'all' }
  | { state: 'refused'; reason: string } {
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
