/**
 * The platform's address a call to its relay is made to (`CONTROL_PLANE_URL`, scope-facets.md §9).
 * Not exported from the package: the helpers that call the relay share it.
 *
 * A routes facet has no network and no such setting, so an app whose routes pass its env's value gets
 * `undefined` there. Said plainly, here, instead of as a `TypeError` from the first string method.
 */
import { substratError } from '@substrat-run/contracts';

export function platformAddressOf(controlPlaneUrl: unknown): string {
  if (typeof controlPlaneUrl === 'string' && controlPlaneUrl !== '') return controlPlaneUrl.replace(/\/+$/, '');
  throw substratError(
    'unavailable',
    'This call needs the platform address (CONTROL_PLANE_URL), which this code does not have. Routes that run in their facet have no network and no such setting, so they cannot make it yet.',
  );
}
