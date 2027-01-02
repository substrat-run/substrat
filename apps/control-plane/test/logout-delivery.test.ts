import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { DELIVER_LOGOUT_KIND, platformActorId, platformRequestId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker, { PlatformDrainKickDO } from '../src/worker.js';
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

/** An issuer and an app of one tenant, and the issuer's deployment holding `count` logouts, `room` of them in its journal at a time. */
const world = async (count: number, room: number) => {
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

  const rows = Array.from({ length: count }, () => ({
    id: platformRequestId.parse(ulid()), kind: DELIVER_LOGOUT_KIND, payload: { scopeId: app, logoutToken: TOKEN },
    requestedBy: { system: 'auth-server' }, impersonation: null, status: 'pending', attempts: 0,
    lastError: null, failure: null, result: null, requestedAt: new Date().toISOString(), settledAt: null,
  }));
  const settles: { id: string; status: string }[] = [];
  const listed = () => rows.filter((r) => !settles.some((x) => x.id === r.id && x.status !== 'pending')).slice(0, room);
  const bindings = {
    ...env,
    WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const { pathname } = new URL(request.url);
          if (pathname === '/internal/platform-requests/settle') {
            settles.push((await request.json()) as { id: string; status: string });
            return Response.json({ ok: true });
          }
          if (pathname !== '/internal/platform-requests') return new Response('not here', { status: 404 });
          // The app is another scope of the same deployment, with a journal of its own.
          const requests = request.url.includes(issuer) ? listed() : [];
          return Response.json({ requests, next: null, pending: requests.length });
        },
      }),
    },
  };
  const ns = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
  /** The scope's own drain object, asked for a drain and run now. */
  const kicked = () => runInDurableObject(ns.get(ns.idFromName(kickCoalescerName(t, issuer))), async (_i, state) => {
    const drain = new PlatformDrainKickDO(state, bindings as never);
    await drain.kick(t, issuer, ['intents']);
    await state.storage.setAlarm(Date.now() + 60_000);
    await drain.alarm!();
  });
  return { t, issuer, hostname, settles, bindings, kicked };
};

it('posts the token to the app of the same tenant, and says it nowhere else', async () => {
  const { hostname, settles, kicked } = await world(1, 1);
  const said: unknown[] = [];
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a) => void said.push(a));
  const posts: { url: string; redirect: string; body: string }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input as string, init as RequestInit);
    posts.push({ url: request.url, redirect: request.redirect, body: await request.text() });
    return new Response(TOKEN, { status: 200 });
  });

  await kicked();

  expect(posts).toEqual([{ url: `https://${hostname}/api/auth/backchannel-logout`, redirect: 'manual', body: `logout_token=${TOKEN}` }]);
  expect(settles).toEqual([expect.objectContaining({ status: 'done', result: { delivered: true, status: 200 } })]);
  expect(JSON.stringify([said, settles])).not.toContain(TOKEN);
});

it.each([
  ['an app that is back: the pass asks for the drain that delivers the rest', 200, 32, [['intents']]],
  ['an app still down: the pass asks for nothing', 503, 1, []],
] as const)('a scheduled pass over more logouts than the issuer lists at once, for %s', async (_which, answer, byPass, asked) => {
  const w = await world(40, 32);
  const posts: string[] = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const { hostname } = new URL(new Request(input as string).url);
    if (hostname === w.hostname) posts.push(hostname);
    return new Response(null, { status: hostname === w.hostname ? answer : 404 });
  });
  // The drain objects of every scope the pass reaches; only this issuer's asks are looked at.
  const kicks: unknown[] = [];
  const PLATFORM_DRAIN_KICK = {
    idFromName: (n: string) => n,
    get: () => ({
      claimScheduledPass: async () => 'claimed', releaseScheduledPass: async () => {}, scopeWokeAt: async () => null,
      kick: async (_t: string, s: string, wants: string[]) => { if (s === w.issuer) kicks.push(wants); return 'deferred'; },
    }),
  };
  await worker.scheduled({} as ScheduledController, { ...w.bindings, PLATFORM_DRAIN_KICK } as never);
  expect(posts).toHaveLength(byPass);
  expect(kicks).toEqual(asked);
  if (!kicks.length) return;
  await w.kicked();
  expect(posts).toHaveLength(40);
  expect(w.settles.filter((x) => x.status === 'done')).toHaveLength(40);
});
