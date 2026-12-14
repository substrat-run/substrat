// Local celld only. Drive the real router, release loader and SQLite facets.
import { routeKvKey } from '@substrat-run/adapter-cloudflare/routing';
import region from '../src/region.ts';
import issuer from '../.celld/releases/auth-server.txt';
import meridian from '../.celld/releases/meridian.txt';

export { AppSupervisor, DirectoryPublisher, RateLimitDO } from '../src/region.ts';

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/smoke') return new Response(null, { status: 404 });
    const run = crypto.randomUUID();
    const install = async (app, team, tenant, scope) => {
      const host = `${app}-${scope.toLowerCase()}.example.com`;
      await env.ROUTES.put(routeKvKey(host), JSON.stringify({
        v: 1, tenant_id: tenant, scope_id: scope, vertical_slug: app, surface: 'app',
        region: null, primary: true, scope_hostnames: [host],
        dispatch: { kind: 'version', ref: app, outbound_json: null, calls_json: null, scope_stores_json: null },
      }));
      await env.ROUTES.put(`install/${JSON.stringify([tenant, app, scope])}`, JSON.stringify({
        team: `${team}-${run}`, deploymentRef: app, release: run,
      }));
      return async (path, status, body) => {
        const request = new Request(`https://${host}${path}`, body && {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        const response = await region.fetch(request, env, ctx);
        if (response.status !== status) throw new Error(`${app} ${path} returned ${response.status}, expected ${status}`);
        return response.headers.get('content-type')?.startsWith('text/html') ? response.text() : response.json();
      };
    };

    await env.RELEASES.put(JSON.stringify(['auth-server', run]), issuer);
    await env.RELEASES.put(JSON.stringify(['meridian', run]), meridian);
    const tenant = '01JZ0000000000000000000001';
    const auth = await install('auth-server', 'demo', tenant, '01JZ0000000000000000000002');
    const other = await install('auth-server', 'other', '01JZ0000000000000000000003', '01JZ0000000000000000000004');
    const hr = await install('meridian', 'demo', tenant, '01JZ0000000000000000000005');
    if (!(await auth('/index.html', 200)).includes('<script')) throw new Error('Missing issuer SPA');
    const credentials = { email: 'demo@example.com', password: crypto.randomUUID() };
    await auth('/api/setup', 201, { ...credentials, name: 'Demo' });
    await auth('/api/auth/sign-in/email', 200, credentials);
    if (!(await other('/api/setup-state', 200)).needsSetup) throw new Error('Second issuer shared the first administrator');
    const refusal = await hr('/api/me', 503);
    if (!refusal.detail.includes('no sign-in configured')) throw new Error('Expected unconfigured Meridian');
    return new Response('Region smoke passed');
  },
};
