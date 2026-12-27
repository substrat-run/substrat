import { DurableObject } from 'cloudflare:workers';
import { AuthServerDO } from './src/auth-do.js';
import app from './src/routes.js';

/** The supervisor already selected the installed issuer. Every route, including
 * setup and discovery, goes through the same HTTP surface as the hosted app. */
export class AppFacet extends DurableObject {
  private readonly issuer = new AuthServerDO(this.ctx, {});

  override async fetch(request: Request) {
    // Only the region's authenticated control hop can supply this header.
    const platform = request.headers.get('x-substrat-platform');
    return app.fetch(request, {
      ...(platform && new URL(request.url).pathname === '/internal/configure' ? { PLATFORM_SECRET: platform } : {}),
      AUTH: { idFromName: (name) => name, get: () => this.issuer },
    }, {
      waitUntil: (task) => this.ctx.waitUntil(task),
      passThroughOnException() { throw new Error('No origin behind a facet'); },
      props: {},
    });
  }
}
