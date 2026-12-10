/**
 * K-67 (#3567): which pushed apps' generated entries make a route's store call as the signed-in
 * person (`SUBSTRAT_STORE_CALL_PERSON`, bound at upload), from the control plane's
 * `VERTICAL_STORE_CALL_PERSON`.
 *
 * Exact registry app IDs, comma-separated, and nothing fleet-wide. The router signs the actor
 * envelope (version 2) only for the store scripts `STORE_CALLER_ENVELOPE_V2_SCRIPT` selects (one, or
 * every one at `all`) and refuses a person's call to every other store, so an app is listed only once
 * every store its routes reach takes a person. A route of an app that is not listed keeps making the app's call, and so does
 * one whose entry a model-emit older than the door's `storeCalls` rendered: name an app once it is
 * re-pushed on a newer one.
 */
import { REGISTRY_APP } from './broker-delivery-lake.js';

export const STORE_CALL_PERSON_SETTING = 'VERTICAL_STORE_CALL_PERSON';

/** Unset or blank selects no app; anything but a list of exact app IDs is refused, which also selects none. */
export function storeCallPersonApps(setting: unknown):
  | { state: 'none' }
  | { state: 'selected'; apps: ReadonlySet<string> }
  | { state: 'refused'; reason: string } {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  if (typeof setting !== 'string') return { state: 'refused', reason: 'expected a comma-separated list of registry app IDs' };
  const apps = new Set(setting.split(',').map((app) => app.trim()));
  if ([...apps].some((app) => !REGISTRY_APP.test(app) || app === 'on' || app === 'all')) {
    return {
      state: 'refused',
      reason: 'expected exact registry app IDs, such as acme/todo; there is no fleet-wide value, since a store takes a person only once the router selects it',
    };
  }
  return { state: 'selected', apps };
}
