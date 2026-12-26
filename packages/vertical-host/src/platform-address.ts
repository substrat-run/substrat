/**
 * The platform's address a call to its relay is made to (`CONTROL_PLANE_URL`, scope-facets.md §9).
 * Not exported from the package: the helpers that call the relay share it.
 *
 * A routes facet has no network and no such setting, so an app whose routes pass its env's value gets
 * `undefined` there. Only a value that is not a string is refused, and said plainly instead of as a
 * `TypeError` from the first string method; any string, an empty one included, is used as it always was,
 * so an app on its own worker, with its own `fetchImpl`, answers as before.
 */
import { substratError } from '@substrat-run/contracts';

export function platformAddressOf(controlPlaneUrl: unknown): string {
  if (typeof controlPlaneUrl === 'string') return controlPlaneUrl.replace(/\/+$/, '');
  throw substratError(
    'unavailable',
    "This call needs the platform's address (CONTROL_PLANE_URL), and none was given. Routes that run in their facet have no network and no such setting, so they cannot make it yet.",
  );
}
