/**
 * 25d A: the app's routes, as a routes facet carries them. Bundled by the suite's config into
 * `ROUTES_FACET_BUNDLE`, loaded as text by `routes-isolate.ts`, never imported by the script.
 *
 * Which scope and which principal are the app's own session resolution (here, query parameters).
 * The tenant it names is ignored: the handle's props carry the one the router asserted.
 */
import { PROBLEM_CONTENT_TYPE, problemForStatus, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { walkFrom } from './walk.js';
import { defineRoutesHooks, liveReadsThrough, type RoutesLiveHandle } from '../../src/routes-live.js';

interface RoutesEnv {
  SUBSTRAT_LIVE: RoutesLiveHandle & { subscribe(who: unknown, request: Request): Promise<Response> };
  SUBSTRAT_DOOR: {
    invoke(request: unknown, operation: string, input: unknown, options: unknown): Promise<unknown>;
    call(request: unknown, verb: string, args: unknown[]): Promise<unknown>;
  };
}

type Target = { invoke(operation: string, input: unknown, options: unknown): Promise<unknown> };
const unused = async () => ({ ok: true, value: null });

/**
 * The app's door hooks, as the platform's door calls them through the loader (`RoutesHooks`). `me`
 * invokes back through the scope it is handed, and answers with what came back.
 */
export const RoutesHooks = defineRoutesHooks({
  me: async (scope, who) => ({ ok: true, value: { who, back: await (scope as Target).invoke('fixture/me', { asked: true }, { idempotencyKey: 'm1' }) } }),
  admits: unused,
  onClaimed: unused,
  send: unused,
  cancel: unused,
  // The world's `build`: an invoke as a seated persona and a grant, each made back through the world it is handed.
  worldBuild: async (world, seated) => {
    const w = world as { invoke(sub: string, operation: string, input: unknown): Promise<unknown>; grantShape(input: unknown): Promise<unknown> };
    const { personas } = seated as { personas: { sub: string }[] };
    const back = await w.invoke(personas[0]!.sub, 'fixture/join', { seated: personas.length });
    await w.grantShape({ to: personas[0]!.sub, entity: { entityType: 'owner', entityId: 'x' }, permissions: ['fixture:read'], grantedBy: personas[0]!.sub });
    return { ok: true, value: back };
  },
});

export default {
  async fetch(request: Request, env: RoutesEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const who = {
      tenantId: (url.searchParams.get('tenant') ?? '') as TenantId,
      scopeId: url.searchParams.get('scope') as ScopeId,
      principal: url.searchParams.get('principal') as PrincipalId,
    };
    if (url.pathname === '/api/live') return liveReadsThrough(env.SUBSTRAT_LIVE).subscribe({ ...who, request });
    // The same subscription asked as an RPC method returning the `101`: refused, a socket does not cross RPC.
    if (url.pathname === '/api/live-rpc') return env.SUBSTRAT_LIVE.subscribe(who, request);
    if (url.pathname === '/api/door') {
      // The routes name a tenant in their facts too; the handle answers for the one its props pin.
      const facts = { url: request.url, method: 'POST', headers: [['x-substrat-tenant', who.tenantId]], scopeId: who.scopeId };
      return Response.json(await env.SUBSTRAT_DOOR.invoke(facts, 'fixture/op', { n: 1 }, { idempotencyKey: 'k1' }));
    }
    if (url.pathname === '/api/door-call') {
      const facts = { url: request.url, method: 'POST', headers: [], scopeId: who.scopeId };
      return Response.json(await env.SUBSTRAT_DOOR.call(facts, 'inviteDesk', ['listInvites', who.scopeId]));
    }
    if (url.pathname === '/api/reach') {
      const reached = await fetch('https://example.com/').then((r) => `status ${r.status}`, (e: unknown) => String(e));
      return Response.json({ reached, envKeys: Object.keys(env) });
    }
    if (url.pathname === '/api/walk') {
      // What this isolate can reach from everything it holds, and what each handle answers to a scope's call methods.
      const handleCalls: Record<string, string> = {};
      for (const [handle, h] of [['door', env.SUBSTRAT_DOOR], ['live', env.SUBSTRAT_LIVE]] as const) {
        for (const name of ['serveCall', 'serveSigned', 'holdCalls', 'releaseCalls']) {
          handleCalls[`${handle}.${name}`] = await Promise.resolve()
            .then(() => (h as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!('x', []))
            .then(() => 'answered', (e: unknown) => (e instanceof Error ? e.message : String(e)));
        }
      }
      return Response.json({ walked: await walkFrom({ env, ctx, globalThis }), handleCalls, envKeys: Object.keys(env).sort() });
    }
    return Response.json(problemForStatus(404, 'no such route'), { status: 404, headers: { 'content-type': PROBLEM_CONTENT_TYPE } });
  },
};
