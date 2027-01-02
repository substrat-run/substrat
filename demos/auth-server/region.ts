import { DurableObject } from 'cloudflare:workers';
import { REGION_UNAVAILABLE_BINDING } from '@substrat-run/contracts';
import { AuthServerDO } from './src/auth-do.js';
import app from './src/routes.js';

const regionEnvOf = (env: unknown): { SUBSTRAT_REGION_UNAVAILABLE?: string } => {
  const value = (env as Record<string, unknown> | undefined)?.[REGION_UNAVAILABLE_BINDING];
  return typeof value === 'string' ? { SUBSTRAT_REGION_UNAVAILABLE: value } : {};
};

/** The supervisor already selected the installed issuer. Every route, including
 * setup and discovery, goes through the same HTTP surface as the hosted app. */
export class AppFacet extends DurableObject {
  // What this region does not offer reaches the issuer from the facet's own env, so its mail can refuse in words.
  private readonly issuer = new AuthServerDO(this.ctx, regionEnvOf(this.env));

  override async fetch(request: Request) {
    // Only the region's authenticated control hop can supply this header.
    const platform = request.headers.get('x-substrat-platform');
    return app.fetch(request, {
      ...(platform && new URL(request.url).pathname === '/internal/configure' ? { PLATFORM_SECRET: platform } : {}),
      ...regionEnvOf(this.env),
      AUTH: { idFromName: (name) => name, get: () => this.issuer },
    }, {
      waitUntil: (task) => this.ctx.waitUntil(task),
      passThroughOnException() { throw new Error('No origin behind a facet'); },
      props: {},
    });
  }
}
