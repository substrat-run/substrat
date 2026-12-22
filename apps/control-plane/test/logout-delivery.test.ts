import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { DELIVER_LOGOUT_KIND, platformActorId, platformRequestId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PlatformDrainKickDO } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * An issuer's logout through the worker's own drain, on workerd: read from the issuer's journal (a fake
 * deployment holds it), posted to the app's hostname from the real directory, and settled. Only the
 * network is stood in for. What no test here can say is that the deployed control plane reaches an app's
 * hostname over it.
 */
const actor = platformActorId.parse(ulid());
const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJl';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));
afterEach(() => vi.restoreAllMocks());

it('posts the token to the app of the same tenant, and says it nowhere else', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const { admin } = host;
  const t = tenantId.parse(ulid());
  const issuer = scopeId.parse(ulid());
  const app = scopeId.parse(ulid());
  const vertical = `issuer-${t.toLowerCase()}`;
  const hostname = `app-${app.toLowerCase()}.substrat.run`;
  const ref = `${vertical}-serving`;
  const versionId = ulid();
  await admin.createTenant(actor, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await admin.registerVertical(actor, { slug: vertical, name: 'Issuer', source: 'cli' });
  await admin.publishVersion(actor, {
    id: versionId, verticalSlug: vertical, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref, manifestJson: '{}',
  });
  await admin.setVerticalServing(actor, vertical, { versionId, ref, doClasses: [], migrationTag: 'v1' });
  for (const s of [issuer, app]) {
    await host.provisionScope(actor, { tenantId: t, scopeId: s, vertical });
    await admin.activateScope(actor, t, s);
  }
  await admin.bindHostname(actor, { hostname, tenantId: t, scopeId: app, surface: 'app', region: 'eu', canonical: true });
  await admin.setHostnameStatus(actor, hostname, 'active');

  const row = {
    id: platformRequestId.parse(ulid()), kind: DELIVER_LOGOUT_KIND, payload: { scopeId: app, logoutToken: TOKEN },
    requestedBy: { system: 'auth-server' }, impersonation: null, status: 'pending', attempts: 0,
    lastError: null, failure: null, result: null, requestedAt: new Date().toISOString(), settledAt: null,
  };
  const settles: { status: string }[] = [];
  const bindings = {
    ...env,
    PLATFORM_SECRET: 'test-secret',
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const { pathname } = new URL(request.url);
          if (pathname === '/internal/platform-requests/settle') {
            settles.push((await request.json()) as { status: string });
            return Response.json({ ok: true });
          }
          if (pathname !== '/internal/platform-requests') return new Response('not here', { status: 404 });
          return Response.json({ requests: settles.length ? [] : [row], next: null, pending: settles.length ? 0 : 1 });
        },
      }),
    },
  };
  const said: unknown[] = [];
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a) => void said.push(a));
  const posts: { url: string; redirect: string; body: string }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input as string, init as RequestInit);
    posts.push({ url: request.url, redirect: request.redirect, body: await request.text() });
    return new Response(TOKEN, { status: 200 });
  });

  const ns = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
  await runInDurableObject(ns.get(ns.idFromName(kickCoalescerName(t, issuer))), async (_i, state) => {
    const drain = new PlatformDrainKickDO(state, bindings as never);
    await drain.kick(t, issuer, ['intents']);
    await state.storage.setAlarm(Date.now() + 60_000);
    await drain.alarm!();
  });

  expect(posts).toEqual([{ url: `https://${hostname}/api/auth/backchannel-logout`, redirect: 'manual', body: `logout_token=${TOKEN}` }]);
  expect(settles).toEqual([expect.objectContaining({ status: 'done', result: { delivered: true, status: 200 } })]);
  expect(JSON.stringify([said, settles])).not.toContain(TOKEN);
});
