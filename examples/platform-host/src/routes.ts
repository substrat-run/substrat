/**
 * The fixture's own routes, which run in the routes facet (`substrat.entry.routesFacet`,
 * scope-facets.md §9). `GET /api/fixture/where` answers who called and which tenant and scope the
 * platform routed the call to. The operation is the permission check; the node is the routed one,
 * read through the door handle. A route that reached one of the script's bindings would not compile:
 * `RoutesEnv` holds the two handles alone.
 *
 * `GET /api/fixture/mail-in` reads the scope's mail-in address through the door handle
 * (`door.platform.mailInAddress`), the read a routes facet cannot make on its own, since it has no network.
 * The platform's relay answers it only for a proven caller, so on a deployed dispatch a 200 (`address: null`
 * for a scope with no mail-in) shows the call from the door handle arrived as one, and a 403 shows it did
 * not. It writes nothing.
 *
 * `GET /api/fixture/outbound` and `GET /api/fixture/outbound-undeclared` each make one call to the outside by the
 * routes' own `fetch`: to a host package.json's `substrat.outbound` names, and to one it does not. Each answers what
 * its call got. The facet's only way out is the platform's egress gate, so without one both answer `no network`.
 *
 * `GET /api/fixture/outbound-credential` calls GitHub's API and names the workspace's connection
 * (`src/connectors.ts`), whose key the fence puts in. The same address answers 200 with no key at all, so a 401
 * from GitHub (`code: null`) shows a key was sent, and the app never saw it.
 *
 * Written against the `RoutesEnv` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`).
 */
import { credentialRefHeader } from '@substrat-run/contracts';
import type { Hono } from 'hono';
import type { EntryRoutes, RoutesEnv } from './worker.generated.js';

/** This repository's own licence, a fixed public text whose first line is `GNU AFFERO GENERAL PUBLIC LICENSE`. */
const DECLARED_URL = 'https://raw.githubusercontent.com/substrat-run/substrat/main/LICENSE';
const UNDECLARED_URL = 'https://example.com/';
const CREDENTIAL_URL = 'https://api.github.com/zen';
const WITH_CREDENTIAL = {
  headers: { 'user-agent': 'substrat-fixture', 'x-substrat-credential': credentialRefHeader({ provider: 'fixture.github', field: 'token' }) },
};

/** One outside call, as what it got: its status and first line, or the code of the refusal that stopped it. */
async function reached(url: string, init?: RequestInit): Promise<{ host: string; status: number | 'no network'; firstLine?: string; code?: string | null }> {
  const { host } = new URL(url);
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { host, status: 'no network' };
  }
  if (res.ok) return { host, status: res.status, firstLine: (await res.text()).split('\n', 1)[0]!.trim() };
  const problem = (await res.json().catch(() => null)) as { code?: unknown } | null;
  return { host, status: res.status, code: typeof problem?.code === 'string' ? problem.code : null };
}

export function mountRoutes(app: Hono<{ Bindings: RoutesEnv }>, { door, stub, nodeFor }: EntryRoutes): void {
  app.get('/api/fixture/where', async (c) => {
    const { principal } = await (await stub(c)).invoke<{ principal: string }>('fixture/whoami', {});
    const { tenantId, scopeId } = nodeFor(c.req.raw, c.env);
    return c.json({ principal, tenantId, scopeId });
  });

  app.get('/api/fixture/mail-in', async (c) => {
    // The operation is the authorizing act, as for every platform call: nobody signed in is refused first.
    await (await stub(c)).invoke('fixture/whoami', {});
    return c.json({ address: await door.platform.mailInAddress(c) });
  });

  const outside: [path: string, url: string, init?: RequestInit][] = [
    ['/api/fixture/outbound', DECLARED_URL],
    ['/api/fixture/outbound-undeclared', UNDECLARED_URL],
    ['/api/fixture/outbound-credential', CREDENTIAL_URL, WITH_CREDENTIAL],
  ];
  for (const [path, url, init] of outside) {
    app.get(path, async (c) => {
      await (await stub(c)).invoke('fixture/whoami', {});
      return c.json(await reached(url, init));
    });
  }
}
