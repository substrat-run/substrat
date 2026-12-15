import { DurableObject } from 'cloudflare:workers';
import { readRoutedNode } from '@substrat-run/vertical-host';
import app, { IdentityDO, ScopeDO } from './src/worker.generated.js';

/** Only the object already selected by the supervisor is reachable. */
function localNamespace(name: string, object: unknown): DurableObjectNamespace {
  return {
    idFromName: (key: string) => key,
    get(key: string) {
      if (key !== name) throw new Error('Object outside this installation');
      return object;
    },
  } as unknown as DurableObjectNamespace;
}

export class AppFacet extends DurableObject {
  private readonly scope = new ScopeDO(this.ctx, {});
  private readonly directory = new IdentityDO(this.ctx, {});

  override async fetch(request: Request) {
    const node = readRoutedNode(request.headers, { allowUnsigned: true });
    if (!node) throw new Error('Missing routed scope');
    // Only the region's authenticated control hop can supply this header.
    const platform = request.headers.get('x-substrat-platform');
    const bindings = {
      ...(platform && new URL(request.url).pathname === '/internal/configure' ? { PLATFORM_SECRET: platform } : {}),
      SCOPE: localNamespace(node.scopeId, this.scope),
      AUTH: localNamespace(node.tenantId, this.directory),
      ALLOW_DEV_NODE: 'true',
      // A facet owns exactly one scope. Record its roster locally. There
      // is no hosted cross-scope alarm service on this test fleet.
      SWEEPER: localNamespace('scope-sweeper', {
        noteScope: (tenant: string, scope: string) => this.ctx.storage.put('roster', { tenant, scope }),
      }),
    };
    const execution: Parameters<typeof app.fetch>[2] = {
      waitUntil: (task) => this.ctx.waitUntil(task),
      passThroughOnException() { throw new Error('No origin behind a facet'); },
      props: {},
    };
    if (bindings.PLATFORM_SECRET) {
      const { adoption } = await request.clone().json<{ adoption?: { owner: string; ownerEmail: string; entitlements: unknown[] } }>();
      if (adoption && !(await this.ctx.storage.get('adopted'))) {
        const provision = await app.fetch(new Request(new URL('/internal/provision', request.url), {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-platform': bindings.PLATFORM_SECRET },
          body: JSON.stringify({ ...adoption, tenantId: node.tenantId, scopeId: node.scopeId }),
        }), bindings, execution);
        if (!provision.ok) return provision;
        if (provision.status !== 201) throw new Error('Regional provision was not acknowledged');
        const result = await provision.json<{ owner: string; ownerAddressReserved?: boolean }>();
        if (result.owner !== adoption.owner || !result.ownerAddressReserved) throw new Error('Regional owner reservation failed');
        await this.ctx.storage.put('adopted', true);
      }
    }
    return app.fetch(request, bindings, execution);
  }
}
