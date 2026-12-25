/**
 * 25d, alternative A (scope-facets.md §9): the rest of the platform's door through the door handle
 * (`child`, `attachments`, `storeCall`, `peerAs`, the service accounts, the invite desk,
 * `grantDeclaredShape`) and the app's door hooks back through the routes facet. In node, over a
 * recording door: what is under test is which door function a routes call reaches, on which node, and
 * how a refusal travels. The real door behind the handle is `routes-facet.test.ts`'s; that the hooks'
 * scope target crosses a loader is the workerd proof's.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { principalId, scopeId, substratError, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type InvokeOptions, type ScopeStub } from '@substrat-run/kernel';
import { bridgedDoorOptions, pinnedNodeFor, routesDoorHooks, RoutesDoorCalls, ROUTES_FACET_DOOR_BINDING, ROUTES_NODE_HEADER } from '../src/routes-door.js';
import { routesFacetApp, routesFacetHooks } from '../src/routes-facet.js';

const tenant = tenantId.parse(ulid());
const scope = scopeId.parse(ulid());
const child = scopeId.parse(ulid());
const bot = principalId.parse(ulid());
const ann = principalId.parse(ulid());

type Node = { tenantId: TenantId; scopeId: ScopeId };
const pinned = pinnedNodeFor(() => {
  throw new Error('the door was reached on a request the handle did not pin');
});

let seen: { fn: string; node: Node; args: unknown[] }[];
let refuseWith: Error | null;

/** A platform door that records each call with the node the handle pinned on its request. */
function recordingDoor() {
  const note = (fn: string, c: { req: { raw: Request } } | Node, ...args: unknown[]): void => {
    if (refuseWith) throw refuseWith;
    seen.push({ fn, node: 'req' in c ? pinned(c.req.raw, {}) : c, args });
  };
  const stubAt = (c: { req: { raw: Request } }, label: string): ScopeStub =>
    ({
      tenantId: tenant,
      scopeId: scope,
      invoke: async (operation: string, input: unknown, options: InvokeOptions = {}) => {
        note(`${label}.invoke`, c, operation, input);
        options.onEntityVersion?.('v3');
        return { operation, input };
      },
    }) as unknown as ScopeStub;
  const verbs = (label: string, names: string[], c: { req: { raw: Request } }) =>
    Object.fromEntries(names.map((n) => [n, async (...args: unknown[]) => (note(`${label}.${n}`, c, ...args), `${n}-answer`)]));
  return {
    scope: async (c: never) => stubAt(c, 'scope'),
    child: async (c: never, id: string) => (note('child', c, id), stubAt(c, `child`)),
    attachments: async (c: never) => verbs('attachments', ['upload', 'list', 'open', 'openStream', 'remove', 'search'], c),
    storeCall: async (c: never, call: unknown) => (note('storeCall', c, call), { stored: true }),
    peerAs: async (c: never, ...args: unknown[]) => (note('peerAs', c, ...args), { peered: true }),
    service: async (c: never, role: string) => (role === 'bot' ? { principal: bot, scope: stubAt(c, 'service') } : null),
    services: async (_env: unknown, node: Node) => (note('services', node), { bot }),
    servicePrincipals: async (_env: unknown, node: Node) => (note('servicePrincipals', node), [bot]),
    inviteDesk: async (c: never) => ({
      node: pinned((c as { req: { raw: Request } }).req.raw, {}),
      directory: verbs('directory', ['listInvites', 'createInvite'], c),
      ...verbs('desk', ['assignScopeRoleBounded'], c),
    }),
  };
}

const handleFor = (options: ConstructorParameters<typeof RoutesDoorCalls<object>>[4] = {}) =>
  new RoutesDoorCalls(recordingDoor() as never, {}, tenant, undefined, options);

const routes = routesFacetApp((app, { door, grantDeclaredShape }) => {
  app.post('/child', async (c) => c.json(await (await door.child(c, child)).invoke('todo/add', { title: 'milk' })));
  app.post('/files', async (c) => c.json(await (await door.attachments(c)).list({ entity: 'todo:1' } as never)));
  app.post('/store', async (c) => c.json(await door.storeCall(c, { kind: 'get', key: 'k' } as never)));
  app.post('/peer', async (c) => c.json(await door.peerAs(c, 'notes', 'notes/list', { q: 1 })));
  app.post('/peer-contract', async (c) => c.json(await door.peerAs(c, { contract: '@notes/notepad@1' }, 'list', {})));
  app.post('/service', async (c) => {
    const service = await door.service(c, 'bot');
    return c.json({ principal: service?.principal, out: await service?.scope.invoke('todo/sweep', {}), none: await door.service(c, 'nobody') });
  });
  app.post('/services', async (c) => {
    const node = { scopeId: scope };
    return c.json({ services: await door.services(c.env, node), principals: await door.servicePrincipals(c.env, node) });
  });
  app.post('/desk', async (c) => {
    const desk = await door.inviteDesk(c);
    return c.json({
      list: await desk.directory.listInvites(scope),
      assign: await (desk.assignScopeRoleBounded as unknown as (...a: unknown[]) => Promise<unknown>)(ann, 'member'),
    });
  });
  app.post('/grant', async (c) => {
    await grantDeclaredShape(c, { kind: 'list', id: 'l1' } as never, ann);
    return c.json({ granted: true });
  });
});

/** A request as the dispatcher hands it on: with the routed node written, here one naming `asserted`. */
const routed = (path: string, handle: RoutesDoorCalls<object>, asserted: TenantId = tenant) =>
  routes.request(path, { method: 'POST', headers: { [ROUTES_NODE_HEADER]: JSON.stringify({ tenantId: asserted, scopeId: scope }) } }, {
    [ROUTES_FACET_DOOR_BINDING]: handle,
  });

beforeEach(() => {
  seen = [];
  refuseWith = null;
});

describe('the rest of the platform\'s door through the door handle (25d A)', () => {
  const node = { tenantId: tenant, scopeId: scope };
  it.each([
    ['/child', { operation: 'todo/add', input: { title: 'milk' } }, [
      { fn: 'child', node, args: [child] },
      { fn: 'child', node, args: [child] },
      { fn: 'child.invoke', node, args: ['todo/add', { title: 'milk' }] },
    ]],
    ['/files', 'list-answer', [{ fn: 'attachments.list', node, args: [{ entity: 'todo:1' }] }]],
    ['/store', { stored: true }, [{ fn: 'storeCall', node, args: [{ kind: 'get', key: 'k' }] }]],
    ['/peer', { peered: true }, [{ fn: 'peerAs', node, args: ['notes', 'notes/list', { q: 1 }, null] }]],
    // D-89: a contract target crosses the handle as itself, never read as an app's slug.
    ['/peer-contract', { peered: true }, [{ fn: 'peerAs', node, args: [{ contract: '@notes/notepad@1' }, 'list', {}, null] }]],
    ['/service', { principal: bot, out: { operation: 'todo/sweep', input: {} }, none: null }, [
      { fn: 'service.invoke', node, args: ['todo/sweep', {}] },
    ]],
    ['/services', { services: { bot }, principals: [bot] }, [
      { fn: 'services', node, args: [] },
      { fn: 'servicePrincipals', node, args: [] },
    ]],
    ['/desk', { list: 'listInvites-answer', assign: 'assignScopeRoleBounded-answer' }, [
      { fn: 'directory.listInvites', node, args: [scope] },
      { fn: 'desk.assignScopeRoleBounded', node, args: [ann, 'member'] },
    ]],
  ])('%s reaches the door function it names, on the handle\'s tenant whatever the routes assert', async (path, answer, calls) => {
    const res = await routed(path, handleFor(), tenantId.parse(ulid()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(answer);
    // RPC carries `undefined` as nothing; JSON here makes it `null`, so the comparison is on JSON too.
    expect(JSON.parse(JSON.stringify(seen))).toEqual(calls);
  });

  it('gives the shape a route grants through the entry\'s own grantDeclaredShape, and refuses it to an app given none', async () => {
    const granted: unknown[] = [];
    const res = await routed('/grant', handleFor({ grantDeclaredShape: async (c, entity, principal) => void granted.push([pinned(c.req.raw, {}), entity, principal]) }));
    expect(await res.json()).toEqual({ granted: true });
    expect(granted).toEqual([[node, { kind: 'list', id: 'l1' }, ann]]);
    expect((await routed('/grant', handleFor())).status).toBe(503);
  });

  it('answers the door\'s refusal on the routes side with its own code', async () => {
    refuseWith = substratError('forbidden', 'not on this child');
    const res = await routed('/child', handleFor());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'forbidden', detail: 'not on this child' });
  });

  it.each([
    ['a verb the door has none of', 'defineRole', []],
    ['an attachment verb the door has none of', 'attachments', ['purge']],
    ['a desk verb the door has none of', 'inviteDesk', ['defineRole', 'admin']],
    ['arguments that are not a list', 'storeCall', { 0: 'x' }],
  ])('refuses %s, reaching no door function', async (_label, verb, args) => {
    const request = { url: 'https://app.test/x', method: 'POST', headers: [], scopeId: scope };
    expect(await handleFor().call(request, verb as never, args as never)).toMatchObject({ ok: false, failure: { code: 'validation_failed' } });
    expect(seen).toEqual([]);
  });
});

describe('the app\'s door hooks through the routes facet (25d A)', () => {
  let invoked: { operation: string; input: unknown }[];
  let refuseInvoke: Error | null;
  const platformScope = {
    tenantId: tenant,
    scopeId: scope,
    invoke: async (operation: string, input: unknown, options: InvokeOptions = {}) => {
      if (refuseInvoke) throw refuseInvoke;
      invoked.push({ operation, input });
      options.onEntityVersion?.('v9');
      return { operation, input };
    },
  } as unknown as ScopeStub;

  const hooked = (impls: Parameters<typeof routesFacetHooks>[0]) => {
    const asked: TenantId[] = [];
    const hooks = routesDoorHooks({
      hooksFor: (t) => (asked.push(t), routesFacetHooks(impls)),
      target: (calls) => calls,
    });
    return { hooks, asked };
  };

  beforeEach(() => {
    invoked = [];
    refuseInvoke = null;
  });

  it('runs the app\'s hook on the stub\'s tenant, invoking back through the scope the platform opened', async () => {
    let version: string | null | undefined;
    const { hooks, asked } = hooked({
      me: async (s, who) => ({ me: await s.invoke('todo/me', { who: who.principal }, { onEntityVersion: (v) => (version = v) }) }),
      admits: async (s) => (await s.invoke('todo/open', {}), true),
    });
    const who = { node: { tenantId: tenant, scopeId: scope }, principal: ann } as never;
    expect(await hooks.me(platformScope, who)).toEqual({ me: { operation: 'todo/me', input: { who: ann } } });
    expect(await hooks.admits(platformScope)).toBe(true);
    expect(invoked).toEqual([
      { operation: 'todo/me', input: { who: ann } },
      { operation: 'todo/open', input: {} },
    ]);
    expect(version).toBe('v9');
    expect(asked).toEqual([tenant, tenant]);
  });

  it('answers as the door does without a hook where the app names none', async () => {
    const { hooks } = hooked({});
    const who = { node: { tenantId: tenant, scopeId: scope }, principal: ann, subject: { sub: 'ann' } } as never;
    expect(await hooks.me(platformScope, who)).toEqual({});
    expect(await hooks.admits(platformScope)).toBe(false);
    await expect(hooks.onClaimed(platformScope, who)).resolves.toBeUndefined();
    expect(await hooks.send(platformScope, { id: 'i1' } as never)).toBeNull();
  });

  it('carries a refusal back with its code: the platform\'s to the hook, the hook\'s to the door', async () => {
    refuseInvoke = substratError('forbidden', 'not yours');
    const { hooks } = hooked({ send: async (s, invitation) => s.invoke('todo/send', invitation) });
    await expect(hooks.send(platformScope, { id: 'i1' } as never)).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('not yours') });
  });

  it('hands the door the app\'s data with each hook it names bridged, and leaves the rest unnamed', () => {
    const { hooks } = hooked({});
    const own = async () => true;
    const options = bridgedDoorOptions(
      { me: own, inviteLinks: { roles: ['admin'], admits: own }, ownerClaim: { noun: 'desk' }, members: { roles: ['admin'] }, sites: true as const },
      hooks,
    );
    expect(options).toEqual({
      me: hooks.me,
      inviteLinks: { roles: ['admin'], admits: hooks.admits },
      ownerClaim: { noun: 'desk' },
      members: { roles: ['admin'] },
      sites: true,
    });
    expect(bridgedDoorOptions({ ownerClaim: { onClaimed: own }, invites: { roles: ['admin'], send: own, cancel: own } }, hooks)).toEqual({
      ownerClaim: { onClaimed: hooks.onClaimed },
      invites: { roles: ['admin'], send: hooks.send, cancel: hooks.cancel },
    });
  });

  it('refuses a door module handing the door any other code, which would run in the script', () => {
    const { hooks } = hooked({});
    expect(() => bridgedDoorOptions({ storeCalls: () => 'app', members: { roles: ['admin'] } } as never, hooks)).toThrow(/DOOR\.storeCalls is code/);
    expect(() => bridgedDoorOptions({ invites: { roles: ['a'], send: async () => null, cancel: async () => null, extra: [() => 1] } } as never, hooks)).toThrow(
      /DOOR\.invites\.extra\[0\] is code/,
    );
  });
});
