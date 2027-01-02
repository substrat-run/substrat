/**
 * The entry of the router's workerd: the platform's own router (`apps/router/src/worker.ts`, the module
 * the regional router (celld) also runs), unchanged, with the two things a region hands it itself.
 * `regionResolve` answers a hostname from the table the environment wrote (`LOCAL_ROUTES`), and
 * `regionDispatch` hands the request to the app's node over a service binding. Nothing else is
 * supplied: no directory (a name not in the table has no route, and answers 404 as in production),
 * no KV, no analytics. `ROUTER_SECRET` is the one the app nodes check, so an app really verifies
 * what the router signs.
 */
import router from '../../apps/router/src/worker.ts';

const noDirectory = { idFromName: (name) => name, get: () => ({ readRoute: async () => undefined }) };

export default {
  fetch(request, env, ctx) {
    const routes = JSON.parse(env.LOCAL_ROUTES);
    return router.fetch(
      request,
      {
        ROUTER_SECRET: env.ROUTER_SECRET,
        CONTROL_PLANE: noDirectory,
        regionResolve: async (hostname) => routes[hostname.toLowerCase()],
        regionDispatch: (target, forwarded) => env[`APP_${target.verticalSlug}`].fetch(forwarded),
      },
      ctx,
    );
  },
};
