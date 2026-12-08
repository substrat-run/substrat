/**
 * B18 (K-74, owner decision 2026-12-08): which pushed apps' scopes refuse at the one
 * broker-live ceiling (256 pending rows or 16 MiB of them, `brokerLiveRoomRefusal`) instead of the
 * pending-intent caps while their intents are their broker's (`SUBSTRAT_INTENT_CAPS`, bound at
 * upload), from the control plane's `VERTICAL_INTENT_CAPS_BROKER`.
 *
 * Exact registry app IDs, comma-separated, and nothing fleet-wide: the caps are lifted per app, as
 * each app is seen running live on the broker. A listed app's scope still refuses unless it is told
 * `live` for production's broker on a version that binds the platform's broker (`intentCapsLifted`),
 * so listing an app before it is live changes nothing. The issuer whose mail the broker carries is
 * never bound (`wfp.ts`): its drain holds nothing for the broker until the issuer acknowledges the
 * live mail binding, so its intents are still the drain's.
 */
import { REGISTRY_APP } from './broker-delivery-lake.js';

export const INTENT_CAPS_SETTING = 'VERTICAL_INTENT_CAPS_BROKER';

/** Unset or blank selects no app; anything but a list of exact app IDs is refused, which also selects none. */
export function intentCapsBrokerApps(setting: unknown):
  | { state: 'none' }
  | { state: 'selected'; apps: ReadonlySet<string> }
  | { state: 'refused'; reason: string } {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  if (typeof setting !== 'string') return { state: 'refused', reason: 'expected a comma-separated list of registry app IDs' };
  const apps = new Set(setting.split(',').map((app) => app.trim()));
  if ([...apps].some((app) => !REGISTRY_APP.test(app) || app === 'on' || app === 'all')) {
    return {
      state: 'refused',
      reason: 'expected exact registry app IDs, such as acme/todo; there is no fleet-wide value, since the caps are lifted app by app',
    };
  }
  return { state: 'selected', apps };
}
