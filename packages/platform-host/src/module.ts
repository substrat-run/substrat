/**
 * The platform host as a worker module (RFC §6.4): what `build-host.mjs` bundles into
 * `dist/platform-host.js`, the one self-contained file a release carries in place of an app's entry.
 *
 * It imports the app's data from a text module beside it (`PLATFORM_HOST_DATA_MODULE` in contracts),
 * which the bundle leaves external and the upload supplies, and exports what the rendered entry
 * exports. A digest of these bytes, never of the app's, is what the platform trusts
 * (`PLATFORM_HOST_BUILDS` in contracts).
 */
// @ts-expect-error — a text module the upload supplies; the bundle leaves it external.
import DATA from './substrat-platform-host-data.txt';
import { PROBLEM_CONTENT_TYPE, problemForStatus } from '@substrat-run/contracts';
import { definePlatformHost } from './index.js';
import { DurableObject } from 'cloudflare:workers';

const host = definePlatformHost(JSON.parse(DATA as string));

export const ScopeDO = host.ScopeDO;
/**
 * The same supervisor under the name a script with `scopes: "new-supervised"` has run it by. Cloudflare refuses a
 * script that stops exporting a class it still has objects of. The name is no permission to run the host there: on
 * such a script `ScopeDO` is the object form, whose scopes this module cannot serve, and the platform has to refuse
 * the host while one is left.
 */
export const SupervisedScopeDO = host.ScopeDO;
export const IdentityDO = host.IdentityDO;
export const SweeperDO = host.SweeperDO;
export const RoutesLiveDoor = host.RoutesLiveDoor;
export const RoutesDoorHandle = host.RoutesDoorHandle;

/**
 * The delivery broker's supervisor where the data serves one (`broker`). A worker's exports are fixed,
 * so an app without one still has the class, which refuses every call; nothing binds it then.
 */
class NoDeliveryBroker extends DurableObject {
  override fetch(): Response {
    return new Response(JSON.stringify(problemForStatus(404, 'this app version serves no delivery broker')), {
      status: 404,
      headers: { 'content-type': PROBLEM_CONTENT_TYPE },
    });
  }
}
export const DeliveryBrokerDO = host.DeliveryBrokerDO ?? NoDeliveryBroker;

export default host.app;
