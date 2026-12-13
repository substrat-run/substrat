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
    return app.fetch(request, {
      SCOPE: localNamespace(node.scopeId, this.scope),
      AUTH: localNamespace(node.tenantId, this.directory),
      ALLOW_DEV_NODE: 'true',
    }, {
      waitUntil: (task) => this.ctx.waitUntil(task),
      passThroughOnException() { throw new Error('No origin behind a facet'); },
      props: {},
    });
  }
}
