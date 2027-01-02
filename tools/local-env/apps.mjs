/**
 * `start --apps todo,tock`: the platform's router in front of the apps, each at `<app>.localhost`.
 * What it writes is a route table and the router's workerd config; the router code is the platform's.
 */

/** The apps `--apps` takes, by their directory under `demos/`: the first named is served by node a, the second by node b. */
export const APPS = ['todo', 'tock'];

/** The person each app's proof signs in as: the first of the cast its own `personas.ts` declares. */
export const PERSON_OF = { todo: 'dev|ada', tock: 'dev|ines' };

/** Who each app's issuer page lists, for `status`. */
export const PEOPLE = { todo: 'ada, bjorn, cleo', tock: 'ines, tomas, wren, petra' };

/** The addresses the router listens on: loopback in both families, because `*.localhost` resolves to `::1` on some systems and `127.0.0.1` on others. Never all addresses. */
export const routerSockets = (port) => [`127.0.0.1:${port}`, `[::1]:${port}`];

/** One route per app: `node`, the tenant and scope the environment provisions, the app's slug as the dispatch target. */
export function routeTable(apps, node) {
  const route = (slug) => ({
    ...node,
    verticalSlug: slug,
    deploymentRef: `local-env-${slug}`,
    surface: 'app',
    region: null,
    outboundHosts: null,
    publicRead: null,
    calls: null,
    scopeStores: [],
    primary: true,
    hostnames: [],
    signIn: null,
    servingHeldUntil: null,
  });
  return Object.fromEntries(apps.map((a) => [`${a}.localhost`, route(a)]));
}

/** The router's config: the entry, the route table and the secret as vars, each app's public port as a service. */
export async function writeRouterConfig({ dir, entry, apps, node, ports, routerPort, secret, compat, writeCapnp, workerJs }) {
  const cfg = {
    main: entry,
    compatibility_date: compat.compatibility_date,
    compatibility_flags: [],
    vars: { LOCAL_ROUTES: JSON.stringify(routeTable(apps, node)), ROUTER_SECRET: secret },
  };
  return writeCapnp(cfg, dir, {
    sockets: routerSockets(routerPort),
    externals: apps.map((a) => ({ name: a, address: `127.0.0.1:${ports[a]}` })),
    internet: [],
    ...(workerJs ? { workerJs } : {}),
  });
}
