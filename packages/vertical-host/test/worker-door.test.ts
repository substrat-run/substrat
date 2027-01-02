/**
 * The door a deployed worker mounts (K-61). What is under test is what a project no longer
 * writes: nobody gets a stub, a stub carries the address the issuer verified and no other, and a
 * person arriving is joined and given their own record. And, since K-61 phase 3, an invited person
 * is admitted by that verified address, and a member invite is made and withdrawn here — the
 * platform's half first, the vertical's operation as the caller, and the one unwound by the other.
 */
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { capabilityId, fromWireFailure, SCOPE_MOVED_HEADER, SCOPE_MOVED_REASON, toWireFailure, PLATFORM_SECRET_HEADER, principalId, scopeId, substratError, tenantId, WORLD_BUILD_FAILED, WORLD_BUILD_NONE, WORLD_BUILD_RUNNING, type AttachmentRecord, type Coverage, type PermissionKey } from '@substrat-run/contracts';
import {
  bytesStream,
  mintCapabilitySecret,
  openAttachmentByteStream,
  ulid,
  type ByteRangeSpec,
  type TenantBlobStore,
} from '@substrat-run/kernel';
import { HTTPException } from 'hono/http-exception';
import type { AuthSubject } from '@substrat-run/vertical-auth/provider';

let subject: AuthSubject | null = null;
/** The routed install's resolved settings, as `instanceAuthFor` answers them. */
let settings: Record<string, string | undefined> = { SHOP_NAME: 'delivered' };

vi.mock('@substrat-run/vertical-auth', async () => {
  const provider = await vi.importActual<typeof import('@substrat-run/vertical-auth/oidc-rp-provider')>(
    '@substrat-run/vertical-auth/oidc-rp-provider',
  );
  return {
    AuthConfigError: class extends Error {},
    IdentityDO: class {},
    instanceAuthFor: async () => ({
      identity: null,
      settings,
      provider: () => ({ resolve: async () => subject, handle: async () => new Response('login') }),
    }),
    mintOwnerClaimLink: vi.fn(),
    placesReporter: () => ({}),
    reportScopeMembers: vi.fn(),
    verifiedEmailOf: provider.verifiedEmailOf,
  };
});
vi.mock('@substrat-run/vertical-auth/owner-claim-routes', () => ({ mountOwnerClaim: vi.fn() }));
vi.mock('@substrat-run/vertical-auth/session-route', async () => ({
  ...(await vi.importActual<typeof import('@substrat-run/vertical-auth/session-route')>('@substrat-run/vertical-auth/session-route')),
  mountSession: vi.fn(),
}));

const { workerDoor } = await import('../src/worker-door.js');
const { routesWorldBuild } = await import('../src/routes-door.js');
const { mountPlatformSurface } = await import('../src/index.js');
const { reportScopeMembers } = await import('@substrat-run/vertical-auth');
const { mountSession } = await import('@substrat-run/vertical-auth/session-route');
const { mountOwnerClaim } = await import('@substrat-run/vertical-auth/owner-claim-routes');

const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const ann = principalId.parse(ulid());

function door(bound: string | null = ann, join?: (scope: unknown, who: { display: string }) => Promise<unknown>) {
  const stub = { tenantId: node.tenantId, scopeId: node.scopeId, invoke: vi.fn() };
  const getScope = vi.fn(async () => stub);
  const grantSelfShapesLocal = vi.fn(async () => []);
  const directory = {
    resolvePrincipal: async () => bound,
    // No member invite or reserved seat names anyone here: admission (K-61 phase 3) has its own cases below.
    openInviteFor: async () => null,
    claimOwnerByAddress: async () => null,
    setPendingOwner: vi.fn(),
    getOwnerOfRecord: async () => ann,
  };
  const built = workerDoor<object>({
    directory: () => directory as never,
    nodeFor: () => node,
    hostFor: () => ({ getScope, grantSelfShapesLocal }) as never,
    envSpec: [],
    ...(join ? { join } : {}),
  });
  return { built, getScope, directory, stub, grantSelfShapesLocal };
}

const statusOf = async (built: ReturnType<typeof door>['built']): Promise<number> => {
  const app = new Hono<{ Bindings: object }>();
  app.get('/', async (c) => {
    await built.scope(c);
    return c.text('in');
  });
  return (await app.request('/')).status;
};

const signedIn = (over: Partial<AuthSubject> = {}): AuthSubject => ({
  sub: 'ann', email: 'Ann@Example.com', name: null, emailVerified: true, ...over,
});

describe('workerDoor (K-61)', () => {
  it('hands getScope the verified address beside the principal', async () => {
    subject = signedIn();
    const { built, getScope } = door();
    expect(await statusOf(built)).toBe(200);
    expect(getScope).toHaveBeenCalledWith(ann, node.tenantId, node.scopeId, { verifiedEmail: 'Ann@Example.com' });
  });

  it('hands over null for an address the issuer did not verify', async () => {
    subject = signedIn({ emailVerified: false });
    const { built, getScope } = door();
    expect(await statusOf(built)).toBe(200);
    expect(getScope).toHaveBeenCalledWith(ann, node.tenantId, node.scopeId, { verifiedEmail: null });
  });

  it.each([
    ['nobody signed in', null, ann],
    ['a subject bound to nobody here', signedIn(), null],
  ])('answers 401 for %s, and opens no scope', async (_label, who, bound) => {
    subject = who;
    const { built, getScope } = door(bound);
    expect(await statusOf(built)).toBe(401);
    expect(getScope).not.toHaveBeenCalled();
  });

  describe('a person arriving', () => {
    it('is joined, then given their own record, once per isolate', async () => {
      subject = signedIn({ name: 'Ann' });
      const join = vi.fn(async () => ({}));
      const { built, stub, grantSelfShapesLocal } = door(ann, join);
      expect(await statusOf(built)).toBe(200);
      expect(await statusOf(built)).toBe(200);
      expect(join).toHaveBeenCalledOnce();
      expect(join).toHaveBeenCalledWith(stub, { display: 'Ann' });
      expect(grantSelfShapesLocal).toHaveBeenCalledOnce();
      expect(grantSelfShapesLocal).toHaveBeenCalledWith(node.scopeId, ann);
    });

    it.each([
      ['with a join, is not joined or given anything', true, 0],
      ['with no join, is given their own record', false, 1],
    ])('signed in with an address the issuer did not verify: %s', async (_label, withJoin, grants) => {
      subject = signedIn({ emailVerified: false });
      const join = vi.fn(async () => ({}));
      const { built, grantSelfShapesLocal } = door(ann, withJoin ? join : undefined);
      expect(await statusOf(built)).toBe(200);
      expect(join).not.toHaveBeenCalled();
      expect(grantSelfShapesLocal).toHaveBeenCalledTimes(grants);
    });

    it('is given nothing when the join refuses, and is tried again on the next request', async () => {
      subject = signedIn();
      const join = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue({});
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { built, grantSelfShapesLocal } = door(ann, join);
      expect(await statusOf(built)).toBe(200);
      expect(grantSelfShapesLocal).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledOnce();
      expect(await statusOf(built)).toBe(200);
      expect(join).toHaveBeenCalledTimes(2);
      expect(grantSelfShapesLocal).toHaveBeenCalledOnce();
      errors.mockRestore();
    });

    it('arrives through /api/me as well', async () => {
      subject = signedIn();
      const join = vi.fn(async () => ({}));
      const { built, grantSelfShapesLocal } = door(ann, join);
      built.mount(new Hono());
      const deps = vi.mocked(mountSession).mock.calls.at(-1)![1];
      expect(await deps.extra!({ env: {} } as never, { node, principal: ann, subject })).toEqual({});
      expect(join).toHaveBeenCalledOnce();
      expect(grantSelfShapesLocal).toHaveBeenCalledWith(node.scopeId, ann);
    });
  });

  it('records the pending owner at provision, and reads settings through the directory', async () => {
    const { built, directory } = door();
    const owner = ulid();
    await built.platform.onProvision({}, { ...node, owner } as never);
    expect(directory.setPendingOwner).toHaveBeenCalledWith(node.scopeId, owner, undefined, undefined);
    // #3202: a manager's provision for one person reserves the seat for their address, and the
    // hook hands the seat's word back for the provision route to check.
    directory.setPendingOwner.mockResolvedValueOnce({ ownerAddressReserved: true });
    expect(await built.platform.onProvision({}, { ...node, owner, ownerEmail: 'founder@example.com' } as never)).toEqual({
      ownerAddressReserved: true,
    });
    expect(directory.setPendingOwner).toHaveBeenLastCalledWith(node.scopeId, owner, undefined, 'founder@example.com');
    expect(await built.settings({}, node)).toEqual({ SHOP_NAME: 'delivered' });
    expect(await built.platform.resolveOwner({}, node)).toBe(ann);
  });
});

describe('an invited person (K-61 phase 3)', () => {
  const invited = principalId.parse(ulid());
  const link = capabilityId.parse(ulid());
  const COVERED: Coverage = { covered: true, missing: [] };
  const LACKS: Coverage = { covered: false, missing: ['deal:delete' as PermissionKey] };

  /** A door over a directory that knows nobody yet, and a host that records what it is asked. */
  function admitting(over: {
    exchanged?: unknown;
    open?: unknown;
    boundAfter?: string | null;
    /** The principal a seat reserved for the caller's address seats them as (#3202). */
    owner?: string;
    /** The worker's invites, given the log the fakes write to so its operations can write there too. */
    invites?: (calls: string[]) => NonNullable<Parameters<typeof workerDoor>[0]['invites']>;
    admitByAddress?: false;
  } = {}) {
    const calls: string[] = [];
    let bound: string | null = null;
    const stub = { tenantId: node.tenantId, scopeId: node.scopeId, invoke: vi.fn() };
    const directory = {
      resolvePrincipal: vi.fn(async () => bound ?? over.boundAfter ?? null),
      claimOwnerByAddress: vi.fn(async () => over.owner ?? null),
      openInviteFor: vi.fn(async (_scope: string, email: string) => {
        calls.push(`openInviteFor ${email}`);
        return over.open === undefined ? { principal: invited, capabilityId: link } : over.open;
      }),
      admitInvite: vi.fn(async (_scope: string, sub: string, _id: string, principal: string) => {
        calls.push(`bind ${sub}`);
        bound = principal;
        return principal;
      }),
      createInvite: vi.fn(async () => { calls.push('record'); }),
      unbindPrincipal: vi.fn(async () => { calls.push('unbind'); return []; }),
      getInvite: vi.fn(async () => ({ principal: invited, roleKey: 'rep', email: 'cleo@acme.example', createdAt: 0, capabilityId: link })),
      inviteLink: vi.fn(async () => link),
      revokeInvite: vi.fn(async () => { calls.push('revokeInvite'); return link; }),
    };
    const host = {
      getScope: vi.fn(async () => stub),
      grantSelfShapesLocal: vi.fn(async () => []),
      exchangeBecomeLinkById: vi.fn(async () => {
        calls.push('exchangeById');
        return over.exchanged === undefined ? { kind: 'principal', capabilityId: link, principal: invited } : over.exchanged;
      }),
      canAssign: vi.fn(async () => { calls.push('canAssign'); return COVERED; }),
      assignScopeRoleBounded: vi.fn(async () => { calls.push('grant'); return COVERED; }),
      mintBecomeCapabilityBounded: vi.fn(async () => {
        calls.push('mint');
        return { ok: true, minted: { id: link, secret: mintCapabilitySecret(), expiresAt: null } };
      }),
      revokeBecomeCapability: vi.fn(async () => { calls.push('revokeLink'); return { ok: true, revoked: true }; }),
      revokeScopeRole: vi.fn(async () => { calls.push('revokeRole'); return true; }),
      revokeScopeRolesBounded: vi.fn(async () => { calls.push('revokeRoles'); return { coverage: COVERED, revoked: ['rep'] }; }),
    };
    const built = workerDoor<object>({
      directory: () => directory as never,
      nodeFor: () => node,
      hostFor: () => host as never,
      envSpec: [],
      ...(over.invites ? { invites: over.invites(calls) } : {}),
      ...(over.admitByAddress === false ? { admitByAddress: false as const } : {}),
    });
    const app = new Hono<{ Bindings: object }>();
    built.mount(app);
    app.get('/', async (c) => {
      await built.scope(c);
      return c.text('in');
    });
    return { built, app, calls, directory, host, stub };
  }

  it('is bound to the invite naming the address their issuer verified, and gets a stub as that principal', async () => {
    subject = signedIn({ sub: 'cleo', email: 'Cleo@Acme.example' });
    const { app, calls, host } = admitting();
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await app.request('/')).status).toBe(200);
    logged.mockRestore();
    expect(calls).toEqual(['openInviteFor Cleo@Acme.example', 'exchangeById', 'bind cleo']);
    expect(host.exchangeBecomeLinkById).toHaveBeenCalledWith(node.tenantId, node.scopeId, link, 'member invite');
    expect(host.getScope).toHaveBeenCalledWith(invited, node.tenantId, node.scopeId, { verifiedEmail: 'Cleo@Acme.example' });
  });

  it('is seated as the owner when a manager reserved the seat for their verified address (#3202), and no invite is looked for', async () => {
    subject = signedIn({ sub: 'founder', email: 'Founder@Acme.example' });
    const owner = principalId.parse(ulid());
    const { app, calls, directory, host } = admitting({ owner });
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await app.request('/')).status).toBe(200);
    logged.mockRestore();
    expect(directory.claimOwnerByAddress).toHaveBeenCalledWith(node.scopeId, 'founder', 'Founder@Acme.example');
    expect(calls).toEqual([]);
    expect(host.getScope).toHaveBeenCalledWith(owner, node.tenantId, node.scopeId, { verifiedEmail: 'Founder@Acme.example' });
  });

  it.each([
    ['looks for no invite: 401', undefined, 401],
    ['still claims a seat a manager reserved for the address (#3202)', principalId.parse(ulid()), 200],
  ])('with admitByAddress off (#3524), %s', async (_label, owner, status) => {
    subject = signedIn({ sub: 'cleo', email: 'Cleo@Acme.example' });
    const { app, calls, host } = admitting({ admitByAddress: false, ...(owner ? { owner } : {}) });
    expect((await app.request('/')).status).toBe(status);
    expect(calls).toEqual([]);
    expect(host.getScope).toHaveBeenCalledTimes(owner ? 1 : 0);
  });

  it('with an address the issuer did not verify, no invite is looked for — 401', async () => {
    subject = signedIn({ sub: 'cleo', emailVerified: false });
    const { app, calls, directory } = admitting();
    expect((await app.request('/')).status).toBe(401);
    expect(calls).toEqual([]);
    expect(directory.claimOwnerByAddress).not.toHaveBeenCalled();
  });

  it.each([
    ['no invite names the address — and the directory is not asked twice', null, undefined, 1],
    ['the scope refuses its link (expired, withdrawn, used) — and the directory is asked again for a racing binding', undefined, null, 2],
  ])('answers 401 when %s', async (_label, open, exchanged, resolves) => {
    subject = signedIn({ sub: 'cleo' });
    const { app, host, directory } = admitting({ open, exchanged });
    expect((await app.request('/')).status).toBe(401);
    expect(host.getScope).not.toHaveBeenCalled();
    expect(directory.resolvePrincipal).toHaveBeenCalledTimes(resolves);
  });

  it('a first request that loses the single use to a concurrent one finds the binding it made', async () => {
    subject = signedIn({ sub: 'cleo' });
    const { app, host, directory } = admitting({ exchanged: null });
    directory.resolvePrincipal.mockResolvedValueOnce(null).mockResolvedValueOnce(invited);
    expect((await app.request('/')).status).toBe(200);
    expect(host.getScope).toHaveBeenCalledWith(invited, node.tenantId, node.scopeId, expect.anything());
  });

  describe('the invite routes', () => {
    const post = (app: Hono<{ Bindings: object }>, path: string, body?: unknown) =>
      app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    /** A door whose worker names its invites: the vertical's two operations write to the door's log. */
    const withInvites = (refuse: 'send' | 'cancel' | null = null) => {
      const op = (calls: string[], name: 'send' | 'cancel') =>
        vi.fn(async (_scope: unknown, _invitation: unknown) => {
          calls.push(name);
          if (refuse === name) throw new HTTPException(403, { message: `only a manager may ${name}` });
          return {};
        });
      let named!: { roles: string[]; send: ReturnType<typeof op>; cancel: ReturnType<typeof op> };
      const door = admitting({
        boundAfter: ann,
        open: null,
        invites: (calls) => (named = { roles: ['rep', 'manager'], send: op(calls, 'send'), cancel: op(calls, 'cancel') }),
      });
      return { ...door, named };
    };

    beforeEach(() => {
      subject = signedIn();
    });

    it('are not mounted unless the worker names its invites', async () => {
      const { app } = admitting({ boundAfter: ann });
      expect((await post(app, '/api/member-invites', { email: 'cleo@acme.example', roleKey: 'rep' })).status).toBe(404);
    });

    it('invite: the role and link first, then the vertical as the inviter, and only then the row that admits', async () => {
      const { app, calls, stub, host, named } = withInvites();
      const res = await post(app, '/api/member-invites', { email: 'cleo@acme.example', roleKey: 'rep' });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({ principal: expect.any(String), email: 'cleo@acme.example', roleKey: 'rep', expiresAt: expect.any(String) });
      expect(JSON.stringify(body)).not.toContain('sbcap_');
      expect(calls).toEqual(['openInviteFor cleo@acme.example', 'grant', 'mint', 'send', 'record']);
      expect(host.assignScopeRoleBounded).toHaveBeenCalledWith(node.tenantId, node.scopeId, ann, body.principal, 'rep');
      // The mail's link (#3345): the vertical's own login, asking for sign-up with the address.
      expect(named.send).toHaveBeenCalledWith(stub, { ...body, signInUrl: expect.stringMatching(/\/api\/auth\/login\?login_hint=cleo%40acme\.example&prompt=create&screen_hint=signup$/) });
    });

    it('invite: the vertical\'s refusal is the answer, no row is ever written, and the link and role go', async () => {
      const { app, calls } = withInvites('send');
      expect((await post(app, '/api/member-invites', { email: 'cleo@acme.example', roleKey: 'rep' })).status).toBe(403);
      expect(calls).toEqual(['openInviteFor cleo@acme.example', 'grant', 'mint', 'send', 'revokeLink', 'revokeRole']);
    });

    it('invite: on a host with no unbounded revoke, the refused invite\'s role goes by the inviter\'s bounded one', async () => {
      const { app, calls, host } = withInvites('send');
      delete (host as { revokeScopeRole?: unknown }).revokeScopeRole;
      expect((await post(app, '/api/member-invites', { email: 'cleo@acme.example', roleKey: 'rep' })).status).toBe(403);
      expect(calls).toEqual(['openInviteFor cleo@acme.example', 'grant', 'mint', 'send', 'revokeLink', 'revokeRoles']);
    });

    it('invite: a row that cannot be written after the vertical agreed takes the vertical\'s record back too', async () => {
      const { app, calls, directory } = withInvites();
      directory.createInvite.mockImplementationOnce(async () => {
        throw new Error('directory unavailable');
      });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect((await post(app, '/api/member-invites', { email: 'cleo@acme.example', roleKey: 'rep' })).status).toBe(500);
      errors.mockRestore();
      expect(calls).toEqual(['openInviteFor cleo@acme.example', 'grant', 'mint', 'send', 'cancel', 'revokeLink', 'revokeRole']);
    });

    it.each([
      ['a role the worker does not offer', { email: 'cleo@acme.example', roleKey: 'owner' }],
      ['no address', { roleKey: 'rep' }],
    ])('invite: refuses %s before anything is minted', async (_label, body) => {
      const { app, calls } = withInvites();
      expect((await post(app, '/api/member-invites', body)).status).toBe(400);
      expect(calls).toEqual([]);
    });

    it('invite: a role the inviter does not cover is refused by the bound, and the vertical is never asked', async () => {
      const { app, calls, host } = withInvites();
      host.assignScopeRoleBounded.mockResolvedValueOnce(LACKS);
      expect((await post(app, '/api/member-invites', { email: 'cleo@acme.example', roleKey: 'manager' })).status).toBe(403);
      expect(calls).not.toContain('send');
    });

    it('invite: an address an open invite already names is a 409, before anything is minted or mailed', async () => {
      const { app, calls, directory } = withInvites();
      directory.openInviteFor.mockResolvedValueOnce({ principal: invited, capabilityId: link });
      expect((await post(app, '/api/member-invites', { email: 'cleo@acme.example', roleKey: 'rep' })).status).toBe(409);
      expect(calls).toEqual([]);
    });

    it('withdraw: who may withdraw first — the bound, then the vertical — then the platform\'s half, and anyone it admitted', async () => {
      const { app, calls, stub, named } = withInvites();
      expect((await post(app, `/api/member-invites/${invited}/withdraw`)).status).toBe(204);
      expect(calls).toEqual(['canAssign', 'cancel', 'revokeRoles', 'revokeLink', 'revokeInvite', 'unbind']);
      expect(named.cancel).toHaveBeenCalledWith(stub, { principal: invited, email: 'cleo@acme.example', roleKey: 'rep' });
    });

    it('withdraw: a caller the bound refuses changes nothing, and the vertical is never asked', async () => {
      const { app, calls, host } = withInvites();
      host.canAssign.mockImplementationOnce(async () => {
        calls.push('canAssign');
        return LACKS;
      });
      expect((await post(app, `/api/member-invites/${invited}/withdraw`)).status).toBe(403);
      expect(calls).toEqual(['canAssign']);
    });

    it('withdraw: the vertical\'s refusal is the answer, and nothing of the invite is taken', async () => {
      const { app, calls } = withInvites('cancel');
      expect((await post(app, `/api/member-invites/${invited}/withdraw`)).status).toBe(403);
      expect(calls).toEqual(['canAssign', 'cancel']);
    });

    it('withdraw: an invite at a role the tenant no longer defines has no early bound, and still goes', async () => {
      const { app, calls, host } = withInvites();
      host.canAssign.mockRejectedValueOnce(new Error("unknown role 'rep'"));
      expect((await post(app, `/api/member-invites/${invited}/withdraw`)).status).toBe(204);
      expect(calls).toEqual(['cancel', 'revokeRoles', 'revokeLink', 'revokeInvite', 'unbind']);
    });

    it('withdraw: no open invite is answered 204, and nothing is asked', async () => {
      const { app, calls, directory } = withInvites();
      directory.getInvite.mockResolvedValueOnce(null as never);
      expect((await post(app, `/api/member-invites/${invited}/withdraw`)).status).toBe(204);
      expect(calls).toEqual([]);
    });
  });
});

/**
 * #3108: a seeded preview's personas, seated through the door. Each push binds a new script whose
 * identity directory starts empty while the scope's data is carried, so a re-seat links each
 * persona again as the same principal, and the world is built only where its people hold no role.
 */
describe('workerDoor — a seeded preview (#3108)', () => {
  const world = {
    personas: [
      { sub: 'dev|anna', name: 'Anna', email: 'anna@example.test', role: 'admin', note: 'admin' },
      { sub: 'dev|ivan', name: 'Ivan', email: 'ivan@example.test', invited: true },
      { sub: 'dev|eve', name: 'Eve', email: 'eve@example.test', role: 'admin', elsewhere: true },
    ],
    build: vi.fn(async () => undefined),
  };
  const deployment = () => {
    const links = new Map<string, string>();
    const roles = new Set<string>();
    const erased = new Set<string>();
    const host = {
      assignScopeRole: vi.fn(async (_s: string, principal: string) => void roles.add(principal)),
      revokeScopeRole: vi.fn(async (_s: string, principal: string, _role: string) => roles.delete(principal)),
      grantEntityShapeLocal: vi.fn(async () => undefined),
      hasScopeRoleLocal: vi.fn(async (_t: string, _s: string, principal: string) => roles.has(principal)),
      getScope: vi.fn(),
    };
    const directory = {
      boundPrincipal: vi.fn(async (_s: string, sub: string) => links.get(sub) ?? null),
      bindPersona: vi.fn(async (_s: string, sub: string, principal: string) => (links.set(sub, principal), true)),
      personErased: vi.fn(async (_s: string, principal: string) => erased.has(principal)),
    };
    const built = workerDoor<object>({
      directory: () => directory as never,
      nodeFor: () => node,
      hostFor: () => host as never,
      envSpec: [],
      world,
    });
    return { built, host, directory, links, erased, push: () => links.clear() };
  };

  it('offers the home cast, links it as the same principal after a push, and builds only where it is not seated', async () => {
    const d = deployment();
    const hook = d.built.platform.seedWorld!;
    expect(hook.personas.map((p) => p.sub)).toEqual(['dev|anna', 'dev|ivan']);

    await hook.seat({}, { ...node, build: false }); // a reused slot, first seeded: built anyway
    const anna = d.links.get('dev|anna');
    d.push();
    await hook.seat({}, { ...node, build: false }); // the next push: seated again, not built again
    expect(d.links.get('dev|anna')).toBe(anna);
    expect([...d.links.keys()]).toEqual(['dev|anna']);
    expect(d.host.assignScopeRole).toHaveBeenCalledWith(node.scopeId, anna, 'admin', 'person');
    expect(world.build).toHaveBeenCalledTimes(1);
  });

  it('gives someone erased there neither a role nor a login, and seats the rest', async () => {
    const d = deployment();
    const hook = d.built.platform.seedWorld!;
    await hook.seat({}, { ...node, build: false });
    const anna = d.links.get('dev|anna')!;
    d.push();
    d.host.assignScopeRole.mockClear();
    d.erased.add(anna);
    await hook.seat({}, { ...node, build: false });
    expect(d.host.assignScopeRole).not.toHaveBeenCalled();
    expect(d.links.size).toBe(0);
    d.erased.clear();
    // Erased between the look and the login: the role it was just given goes again.
    d.directory.bindPersona.mockResolvedValueOnce(false);
    await hook.seat({}, { ...node, build: false });
    expect(d.host.revokeScopeRole.mock.calls).toEqual([[node.scopeId, anna, 'admin']]);
    expect(d.links.size).toBe(0);
    await hook.seat({}, { ...node, build: false });
    expect(d.links.get('dev|anna')).toBe(anna);
    expect(d.host.revokeScopeRole).toHaveBeenCalledTimes(1);
  });

  // A build is not idempotent and the people are seated before it, so a build that did not finish
  // leaves a scope a later seating reads as built. Both ways in answer one refusal the platform
  // discards the preview on, never a retry over the records or a skip.
  it('refuses a build over seated people, and a build that throws, with WORLD_BUILD_FAILED', async () => {
    const d = deployment();
    const hook = d.built.platform.seedWorld!;
    const refusal = { code: 'conflict', extensions: { reason: WORLD_BUILD_FAILED } };
    world.build.mockClear();
    world.build.mockRejectedValueOnce(new Error('the build ran out of time'));
    await expect(hook.seat({}, { ...node, build: true })).rejects.toMatchObject({
      ...refusal,
      message: expect.stringContaining('the build ran out of time'),
    });
    expect(d.links.get('dev|anna')).toBeDefined(); // seated before the build threw
    // The retry a lost answer brings: the people hold their roles, so nothing is built again.
    await expect(hook.seat({}, { ...node, build: true })).rejects.toMatchObject(refusal);
    expect(world.build).toHaveBeenCalledTimes(1);
  });

  // 25d A, the reviewer's two cases, which the people's roles alone read as built: a host keeping the
  // world-build marker opens it before seating and closes it once the build completes.
  describe('with the scope keeping a world-build marker', () => {
    const marked = () => {
      const roles = new Set<string>();
      let open: string | null = null;
      const openBuild = async (_s: string, at: string) => (open === null ? ((open = at), true) : false);
      const closeBuild = async (_s: string, at: string) => (open === at ? ((open = null), true) : false);
      const host = {
        assignScopeRole: vi.fn(async (_s: string, principal: string) => void roles.add(principal)),
        grantEntityShapeLocal: vi.fn(async () => undefined),
        hasScopeRoleLocal: vi.fn(async (_t: string, _s: string, principal: string) => roles.has(principal)),
        getScope: vi.fn(),
        worldBuildOpenedAtLocal: vi.fn(async () => open),
        openWorldBuildLocal: vi.fn(openBuild),
        closeWorldBuildLocal: vi.fn(closeBuild),
      };
      let finish!: (failed?: Error) => void;
      const build = vi.fn(
        () => new Promise<void>((resolve, reject) => void (finish = (failed) => (failed ? reject(failed) : resolve()))),
      );
      const links = new Map<string, string>();
      const built = workerDoor<object>({
        directory: () => ({
          boundPrincipal: async (_s: string, sub: string) => links.get(sub) ?? null,
          bindPersona: async (_s: string, sub: string, principal: string) => void links.set(sub, principal),
          personErased: async () => false,
        }) as never,
        nodeFor: () => node,
        hostFor: () => host as never,
        envSpec: [],
        world: { personas: world.personas, build },
        worldBuildCloseDelaysMs: [0, 0],
      });
      const seat = (b: boolean, keepWorld?: true) =>
        built.platform.seedWorld!.seat({}, { ...node, build: b, ...(keepWorld ? { keepWorld } : {}) });
      return {
        seat,
        build,
        host,
        openBuild,
        closeBuild,
        roles,
        links,
        finish: (failed?: Error) => finish(failed),
        age: () => void (open = '2026-01-01T00:00:00.000Z'),
        opened: () => open,
      };
    };
    const running = { code: 'conflict', extensions: { reason: WORLD_BUILD_RUNNING } };
    const failed = { code: 'conflict', extensions: { reason: WORLD_BUILD_FAILED } };

    it('a retry on a reused preview after a lost answer is refused, as running and then as never finished', async () => {
      const d = marked();
      const first = d.seat(false); // a reused preview nobody is seated in: the door builds, and its answer is lost
      await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
      await expect(d.seat(false)).rejects.toMatchObject(running); // the retry, while that build may still run
      d.age(); // the build died with its isolate: its marker outlives the bound
      await expect(d.seat(false)).rejects.toMatchObject(failed);
      expect(d.build).toHaveBeenCalledTimes(1);
      d.finish(new Error('the isolate was reset'));
      await expect(first).rejects.toMatchObject(failed);
    });

    it('a push racing the build is refused as running, and seated once the build has completed', async () => {
      const d = marked();
      const a = d.seat(true); // push A: a fresh preview, building
      await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
      await expect(d.seat(false)).rejects.toMatchObject(running); // push B, at once
      d.finish();
      await a;
      expect(d.opened()).toBeNull();
      await d.seat(false); // push B again: seated, not built again
      await d.seat(true); // even asked to build: its people are seated and no build is open, so it was built
      expect(d.build).toHaveBeenCalledTimes(1);
    });

    it('a close that fails is tried again by the same instant, so a completed build reads as built', async () => {
      const d = marked();
      d.host.closeWorldBuildLocal.mockRejectedValueOnce(new Error('the scope was briefly unreachable'));
      const a = d.seat(true);
      await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
      d.finish();
      await a;
      expect(d.opened()).toBeNull();
      const [first, second] = d.host.closeWorldBuildLocal.mock.calls;
      expect(second).toEqual(first);
    });

    // A named environment holds a person's data, so an old open build is never a reason to discard it:
    // it is refused as never finished, and `keepWorld` is the way past it that keeps every record.
    it.each([
      ['every try at closing it failed', 'close'],
      ['its isolate was cancelled mid-build', 'cancel'],
    ] as const)('a build left open because %s is refused once old, and keepWorld closes it without building', async (_why, how) => {
      const d = marked();
      const a = d.seat(true);
      await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
      if (how === 'close') {
        d.host.closeWorldBuildLocal.mockRejectedValue(new Error('the scope is unreachable'));
        d.finish();
        await expect(a).rejects.toMatchObject({ code: 'unavailable' });
        expect(d.host.closeWorldBuildLocal).toHaveBeenCalledTimes(3);
        d.host.closeWorldBuildLocal.mockImplementation(d.closeBuild);
      } // `cancel`: the build never settles, as when the isolate running it is gone
      expect(d.opened()).not.toBeNull();
      await expect(d.seat(false, true)).rejects.toMatchObject(running); // within its bound: never closed under it
      d.age();
      await expect(d.seat(false)).rejects.toMatchObject(failed);
      await expect(d.seat(true)).rejects.toMatchObject(failed);
      d.links.clear(); // a new script's directory is empty: its people are seated again, by the same principals
      await d.seat(false, true);
      expect(d.opened()).toBeNull();
      expect(d.roles.size).toBe(1); // Anna
      expect(d.links.size).toBeGreaterThan(0);
      expect(d.build).toHaveBeenCalledTimes(1);
      await d.seat(false); // and the next ordinary push reads it as built
      expect(d.build).toHaveBeenCalledTimes(1);
    });

    // The reviewer of #5065: keepWorld keeps what a build left, and nothing else. A seating seats everyone
    // before it builds, so a build left open with nobody seated never reached the world's records: there is
    // no world to keep, and people are never seated over an unbuilt one. It is built, under a key of its own.
    it('keepWorld over a build left open with nobody seated builds the world under a key of its own', async () => {
      const d = marked();
      await d.openBuild(node.scopeId, '2026-01-01T00:00:00.000Z'); // the seating that opened it died before seating anyone
      const kept = d.seat(false, true);
      await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
      expect(d.opened()).not.toBe('2026-01-01T00:00:00.000Z'); // closed, and a key of its own opened
      expect(d.opened()).not.toBeNull();
      d.finish();
      await kept;
      expect(d.opened()).toBeNull();
      expect(d.roles.size).toBe(1);
    });

    // keepWorld keeps what a build left, and nothing else. A new scope is built as any: the platform never
    // sends it there, and a caller that does is not refused for it.
    it('keepWorld on a new scope is ignored: its world is built', async () => {
      const d = marked();
      const seated = d.seat(true, true);
      await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
      d.finish();
      await seated;
      expect(d.opened()).toBeNull();
      expect(d.roles.size).toBe(1);
    });

    // The reviewer of #5070: on a scope that is not new with no build open there is nothing to keep, so a
    // scope that was never seeded (a named environment holding a person's work) is not seeded by it, and
    // one that was is not touched either. Refused before anything is seated, built or opened.
    it.each([
      ['a scope never seeded', false],
      ['a seeded scope whose build completed', true],
    ] as const)('keepWorld with no build open on %s seats, builds and changes nothing, and says so', async (_case, seeded) => {
      const d = marked();
      if (seeded) {
        const first = d.seat(true);
        await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
        d.finish();
        await first;
      }
      const before = { roles: d.roles.size, links: d.links.size, built: d.build.mock.calls.length };
      d.host.assignScopeRole.mockClear();
      d.host.openWorldBuildLocal.mockClear();
      await expect(d.seat(false, true)).rejects.toMatchObject({ code: 'conflict', extensions: { reason: WORLD_BUILD_NONE } });
      expect({ roles: d.roles.size, links: d.links.size, built: d.build.mock.calls.length }).toEqual(before);
      expect(d.host.assignScopeRole).not.toHaveBeenCalled();
      expect(d.host.openWorldBuildLocal).not.toHaveBeenCalled();
      expect(d.opened()).toBeNull();
    });

    // CodeRabbit on #5065: a racing push opens its build and seats its people between this seating's read
    // of the marker and its read of the roles. The seats then read as a completed build unless the marker
    // is asked again after them. Both ways in: a build asked over them, and the ordinary reuse.
    it.each([
      ['a build asked over the seats', true],
      ['the ordinary reuse of a later push', false],
    ] as const)('refuses as running a seating that finds seats a racing build has just made: %s', async (_case, build) => {
      const d = marked();
      const roleRead = d.host.hasScopeRoleLocal.getMockImplementation()!;
      let racing!: Promise<unknown>;
      d.host.hasScopeRoleLocal.mockImplementationOnce(async (t: string, s: string, principal: string) => {
        racing = d.seat(true); // push B: opens, seats, and is still building
        await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
        return roleRead(t, s, principal);
      });
      await expect(d.seat(build)).rejects.toMatchObject(running);
      expect(d.build).toHaveBeenCalledTimes(1);
      d.finish();
      await racing;
      expect(d.opened()).toBeNull();
    });

    it('a push whose open comes after a racing push built and closed only seats its people', async () => {
      const d = marked();
      d.host.openWorldBuildLocal.mockImplementationOnce(async (s: string, at: string) => {
        const a = d.seat(true); // push A, run whole between push B's read and its open
        await vi.waitFor(() => expect(d.build).toHaveBeenCalledTimes(1));
        d.finish();
        await a;
        return d.openBuild(s, at);
      });
      await d.seat(true); // push B, a fresh preview as well
      expect(d.build).toHaveBeenCalledTimes(1);
      expect(d.opened()).toBeNull();
    });
  });

  // The other way a build fails partway: the routes facet's build (25d A) runs past its bound. The
  // people are seated by then, so it is answered as the throw is, and its retry is refused too.
  it('answers a routes-facet build past its bound with WORLD_BUILD_FAILED', async () => {
    const roles = new Set<string>();
    const host = {
      assignScopeRole: vi.fn(async (_s: string, principal: string) => void roles.add(principal)),
      grantEntityShapeLocal: vi.fn(async () => undefined),
      hasScopeRoleLocal: vi.fn(async (_t: string, _s: string, principal: string) => roles.has(principal)),
      getScope: vi.fn(),
    };
    const facetBuild = vi.fn(() => new Promise<never>(() => undefined)); // never settles
    const built = workerDoor<object>({
      directory: () => ({ boundPrincipal: async () => null, bindPersona: async () => undefined, personErased: async () => false }) as never,
      nodeFor: () => node,
      hostFor: () => host as never,
      envSpec: [],
      world: { personas: world.personas },
      worldBuild: routesWorldBuild({ hooksFor: () => ({ worldBuild: facetBuild }) as never, target: (calls) => calls, timeoutMs: 5 }),
    });
    const seat = (b: boolean) => built.platform.seedWorld!.seat({}, { ...node, build: b });
    await expect(seat(true)).rejects.toMatchObject({
      code: 'conflict',
      extensions: { reason: WORLD_BUILD_FAILED },
      message: expect.stringContaining('did not settle within 5 ms'),
    });
    await expect(seat(true)).rejects.toMatchObject({ code: 'conflict', extensions: { reason: WORLD_BUILD_FAILED } });
    expect(facetBuild).toHaveBeenCalledTimes(1);
  });
});

describe("the door's files (#3139)", () => {
  const BYTES = Uint8Array.from({ length: 10 }, (_, i) => i);
  const record = {
    id: 'att-1',
    entity: { entityType: 'item', entityId: 'i1' },
    filename: 'clip.mp3',
    contentType: 'audio/mpeg',
    visibility: 'internal',
    createdBy: String(ann),
    createdAt: '2026-11-13T00:00:00.000Z',
    size: BYTES.byteLength,
    sha256: createHash('sha256').update(BYTES).digest('hex'),
  } as AttachmentRecord;
  const store: TenantBlobStore = {
    put: async () => {},
    get: async () => null,
    getStream: async () => ({ stream: bytesStream(BYTES).stream, size: BYTES.byteLength }),
    getRangeStream: async (_key, { offset, length }) => ({
      stream: bytesStream(BYTES.slice(offset, offset + length)).stream,
      size: BYTES.byteLength,
    }),
    delete: async () => {},
    list: async () => [],
  };
  const sha256 = () => {
    const hash = createHash('sha256');
    return { update: (chunk: Uint8Array) => void hash.update(chunk), hex: async () => hash.digest('hex') };
  };

  /** A door with `attachments: true` over one file, `att-1`; the host verb is recorded. */
  function fileDoor(mount = true) {
    const files = {
      openStream: vi.fn(async (id: string, options?: { range?: ByteRangeSpec }) =>
        id === record.id ? openAttachmentByteStream(store, 'k', record, sha256, options?.range) : null,
      ),
      remove: vi.fn(async (id: string) => (id === record.id ? record : null)),
    };
    const attachments = vi.fn(async () => files);
    const openDownloadLink = vi.fn(async (_t: unknown, _s: unknown, _secret: string, id: string) => files.openStream(id));
    const built = workerDoor<object>({
      directory: () => ({ resolvePrincipal: async () => ann, openInviteFor: async () => null }) as never,
      nodeFor: () => node,
      hostFor: () => ({ getScope: async () => ({}), grantSelfShapesLocal: async () => [], attachments, openDownloadLink }) as never,
      envSpec: [],
      ...(mount ? { attachments: true as const } : {}),
    });
    const app = new Hono<{ Bindings: object }>();
    built.mount(app);
    const send = (method: string, headers: Record<string, string> = {}, id = record.id) =>
      app.request(`/api/attachments/${id}`, { method, headers });
    return { send, attachments, files, app };
  }

  // A read the scope's copy refused at its entry as no longer served names the scope to the router; a removal never does.
  it('a file read refused as moved answers 409 with the header naming the scope; a removal refused the same way has none', async () => {
    subject = signedIn();
    const { send, files } = fileDoor();
    const moved = () => fromWireFailure(toWireFailure(substratError('conflict', 'moved', { reason: SCOPE_MOVED_REASON })));
    files.openStream.mockImplementationOnce(async () => { throw moved(); });
    files.remove.mockImplementationOnce(async () => { throw moved(); });
    const read = await send('GET');
    expect([read.status, read.headers.get(SCOPE_MOVED_HEADER)]).toEqual([409, node.scopeId]);
    const removed = await send('DELETE');
    expect([removed.status, removed.headers.get(SCOPE_MOVED_HEADER)]).toEqual([409, null]);
  });

  it('serves the file as the person the session names, streamed and hardened', async () => {
    subject = signedIn();
    const { send, attachments } = fileDoor();
    const res = await send('GET');
    expect(res.status).toBe(200);
    expect(attachments).toHaveBeenCalledWith(ann, node.tenantId, node.scopeId);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...BYTES]);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'audio/mpeg',
      'content-length': '10',
      'content-disposition': expect.stringMatching(/^attachment; filename="clip\.mp3"/),
      'accept-ranges': 'bytes',
      etag: `"${record.sha256}"`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, no-store',
    });
  });

  it.each([
    ['a range', { Range: 'bytes=2-4' }, 206, 'bytes 2-4/10', [2, 3, 4]],
    ['a suffix', { Range: 'bytes=-3' }, 206, 'bytes 7-9/10', [7, 8, 9]],
    ['the whole file as a range, as a media element asks first', { Range: 'bytes=0-' }, 206, 'bytes 0-9/10', [...BYTES]],
    ['an If-Range naming another file', { Range: 'bytes=2-4', 'If-Range': `"${'0'.repeat(64)}"` }, 200, null, [...BYTES]],
    ['an If-Range that is a date', { Range: 'bytes=2-4', 'If-Range': 'Fri, 13 Nov 2026 00:00:00 GMT' }, 200, null, [...BYTES]],
    ['several ranges', { Range: 'bytes=0-1,4-5' }, 200, null, [...BYTES]],
  ])('answers %s', async (_label, headers, status, contentRange, body) => {
    subject = signedIn();
    const res = await fileDoor().send('GET', headers);
    expect(res.status).toBe(status);
    expect(res.headers.get('content-range')).toBe(contentRange);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual(body);
  });

  it('answers a range with no byte in the file with a 416 problem naming the size', async () => {
    subject = signedIn();
    const res = await fileDoor().send('GET', { Range: 'bytes=10-' });
    expect(res.status).toBe(416);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(res.headers.get('content-range')).toBe('bytes */10');
  });

  it('answers a HEAD with the headers and no body', async () => {
    subject = signedIn();
    const res = await fileDoor().send('HEAD');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('10');
    expect(await res.text()).toBe('');
  });

  it('removes the file as that person, and 404s an id it does not open, hardened all the same', async () => {
    subject = signedIn();
    const { send, files } = fileDoor();
    expect((await send('DELETE')).status).toBe(204);
    expect(files.remove).toHaveBeenCalledWith(record.id);
    expect((await send('DELETE', {}, 'nope')).status).toBe(404);
    const missing = await send('GET', {}, 'nope');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('answers 401 for nobody, and mints no file surface', async () => {
    subject = null;
    const { send, attachments } = fileDoor();
    expect((await send('GET')).status).toBe(401);
    expect(attachments).not.toHaveBeenCalled();
  });

  it('mounts no file route unless the worker names `attachments`', async () => {
    subject = signedIn();
    const { send, attachments, app } = fileDoor(false);
    expect((await send('GET')).status).toBe(404);
    expect((await app.request(`/api/attachment-downloads/${record.id}/sbdl_${'A'.repeat(43)}`)).status).toBe(404);
    expect(attachments).not.toHaveBeenCalled();
  });

  it('reads a download link with no session at all', async () => {
    subject = null;
    const res = await fileDoor().app.request(`/api/attachment-downloads/${record.id}/sbdl_${'A'.repeat(43)}`);
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...BYTES]);
  });
});

/** What a vertical adds to the door (#3524): `/api/me`'s own fields, invite links, the member verbs. */
describe("a vertical's own door options", () => {
  const stub = { tenantId: node.tenantId, scopeId: node.scopeId, invoke: vi.fn() };
  const directory = {
    resolvePrincipal: async () => ann,
    claimOwnerByAddress: async () => null,
    listInvites: vi.fn(async () => []),
  };
  const build = (over: Partial<Parameters<typeof workerDoor>[0]>) =>
    workerDoor<object>({
      directory: () => directory as never,
      nodeFor: () => node,
      hostFor: () => ({ getScope: async () => stub, grantSelfShapesLocal: async () => [], becomeLinkStates: async () => [] }) as never,
      envSpec: [],
      ...over,
    });

  it("adds the vertical's reading of the caller to /api/me, asked of their own scope", async () => {
    subject = signedIn();
    const me = vi.fn(async () => ({ can: { admin: true } }));
    build({ me }).mount(new Hono());
    const deps = vi.mocked(mountSession).mock.calls.at(-1)![1];
    expect(await deps.extra!({ env: {} } as never, { node, principal: ann, subject })).toEqual({ can: { admin: true } });
    expect(me).toHaveBeenCalledWith(stub, { node, principal: ann });
  });

  it.each([
    ['opts /api/me in to signed-out and no-access answers with `unbound`', { unbound: true as const }, {}],
    ['leaves it answering 401 without', {}, undefined],
  ])('%s (#4640)', (_label, over, unbound) => {
    build(over).mount(new Hono());
    expect(vi.mocked(mountSession).mock.calls.at(-1)![1].unbound).toEqual(unbound);
  });

  it.each([
    ['refuses a caller the vertical does not admit', false, 403],
    ['lists for one it does', true, 200],
  ])('invite links: %s, asking of their own scope', async (_label, admitted, status) => {
    subject = signedIn();
    const admits = vi.fn(async () => admitted);
    const app = new Hono<{ Bindings: object }>();
    build({ inviteLinks: { roles: ['author', 'admin'], admits } }).mount(app);
    const res = await app.request('/api/invites');
    expect(res.status).toBe(status);
    expect(admits).toHaveBeenCalledWith(stub);
    if (admitted) expect(await res.json()).toEqual({ roles: ['author', 'admin'], invites: [] });
  });

  it('hands the platform the member verbs only when named', () => {
    expect(build({}).platform.members).toBeUndefined();
    expect(build({ members: { roles: ['author', 'admin'] } }).platform.members?.roles).toEqual(['author', 'admin']);
  });

  it.each([
    ['invite links', { inviteLinks: { roles: [], admits: async () => true } }],
    ['the member verbs', { members: { roles: [] } }],
  ])('refuses %s for a vertical that takes its people from another app', (_label, over) => {
    const people = { master: 'todo', resolveOperation: 'todo/resolve-person', roles: () => [], delegations: [] };
    expect(() => build({ people, ...over })).toThrow(/owns none/);
  });
});

/** A tenant's scopes picked in-app (#3524): selected by header, signed in at the routed one. */
describe('sites', () => {
  const other = scopeId.parse(ulid());
  function siteDoor(sites: boolean) {
    const getScope = vi.fn(async () => ({ invoke: vi.fn() }));
    const directory = {
      resolvePrincipal: vi.fn(async () => ann),
      claimOwnerByAddress: async () => null,
      resolveSiteScope: vi.fn(async (slug: string) => (slug === 'blog' ? other : null)),
      setPendingOwner: vi.fn(async () => ({ ownerAddressReserved: false })),
      recordSite: vi.fn(async () => {}),
    };
    const built = workerDoor<object>({
      directory: () => directory as never,
      nodeFor: () => node,
      hostFor: () => ({ getScope, grantSelfShapesLocal: async () => [] }) as never,
      envSpec: [],
      ...(sites ? { sites: true as const } : {}),
    });
    return { built, getScope, directory };
  }

  it.each([
    ['a site slug the tenant registered', true, { 'x-site': 'blog' }, other],
    ['a scope id', true, { 'x-scope': other }, other],
    ['a slug the tenant has not', true, { 'x-site': 'nope' }, node.scopeId],
    ['a header, without sites', false, { 'x-site': 'blog' }, node.scopeId],
  ])('selects by %s', async (_label, sites, headers, selected) => {
    subject = signedIn();
    const { built, getScope, directory } = siteDoor(sites);
    const app = new Hono<{ Bindings: object }>();
    app.get('/', async (c) => (await built.scope(c), c.text('in')));
    expect((await app.request('/', { headers })).status).toBe(200);
    expect(directory.resolvePrincipal).toHaveBeenCalledWith(selected, 'ann');
    expect(getScope).toHaveBeenCalledWith(ann, node.tenantId, selected, { verifiedEmail: 'Ann@Example.com' });
  });

  it('reports only the routed scope as a place', async () => {
    subject = signedIn();
    siteDoor(true).built.mount(new Hono());
    const { caller } = vi.mocked(mountSession).mock.calls.at(-1)![1];
    const asked = (headers: Record<string, string>) => caller({ env: {}, req: { raw: new Request('http://x/', { headers }) } } as never);
    expect(await asked({})).toMatchObject({ node, place: true });
    expect(await asked({ 'x-site': 'blog' })).toMatchObject({ node: { scopeId: other }, place: false });
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('records a provisioned scope in the tenant site registry: sites %s', async (sites, writes) => {
    const { built, directory } = siteDoor(sites);
    await built.platform.onProvision({}, { ...node, owner: ulid(), slug: 'blog', name: 'Blog' } as never);
    expect(directory.recordSite).toHaveBeenCalledTimes(writes);
    if (writes) expect(directory.recordSite).toHaveBeenCalledWith(node.scopeId, 'blog', 'Blog');
  });
});

/** A vertical's service accounts (#3524): minted at provision, recorded first, acted as by a public door. */
describe('service accounts', () => {
  const SERVICES = { roles: ['widget', 'relay'], record: 'desk:services' };
  /** `lacks`: the roles the scope's type does not have (#2993) — a host that can answer, when given. */
  function serviceDoor(recorded?: Record<string, string>, lacks?: string[]) {
    const calls: string[] = [];
    const config: Record<string, string> = recorded ? { [SERVICES.record]: JSON.stringify(recorded) } : {};
    const directory = {
      setPendingOwner: vi.fn(async () => ({ ownerAddressReserved: false })),
      getScopeConfig: vi.fn(async (): Promise<Record<string, string>> => ({ ...config })),
      setScopeConfig: vi.fn(async (_scope: string, entries: { key: string; value: string }[]) => {
        calls.push('record');
        for (const e of entries) config[e.key] = e.value;
      }),
      removeScopeConfig: vi.fn(async (_scope: string, keys: string[]) => {
        for (const key of keys) delete config[key];
      }),
    };
    const getScope = vi.fn(async (principal: string) => ({ principal }));
    const assignScopeRole = vi.fn(async (_scope: string, _principal: string, role: string) => {
      // As a host refuses a role the scope's type does not have.
      if (lacks?.includes(role)) throw substratError('forbidden', `role '${role}' does not exist on this scope's type`);
      calls.push(`grant ${role}`);
    });
    const seatCopyScopeRole = vi.fn(async (_scope: string, _principal: string, role: string) => void calls.push(`seat ${role}`));
    const built = workerDoor<object>({
      directory: () => directory as never,
      nodeFor: () => node,
      hostFor: () =>
        ({
          getScope,
          grantSelfShapesLocal: async () => [],
          assignScopeRole,
          seatCopyScopeRole,
          ...(lacks ? { scopeTypeHasRole: async (_scope: string, role: string) => !lacks.includes(role) } : {}),
        }) as never,
      envSpec: [],
      services: SERVICES,
    });
    const recordNow = () => JSON.parse(config[SERVICES.record] ?? 'null') as Record<string, string> | null;
    return { built, calls, directory, getScope, assignScopeRole, seatCopyScopeRole, recordNow };
  }
  const provision = (built: ReturnType<typeof serviceDoor>['built']) => built.platform.onProvision({}, { ...node, owner: ulid() } as never);
  const ctx = { env: {}, req: { raw: new Request('http://x/') } } as never;

  it('removes delivered settings from the directory, never the service accounts record, and answers what it removed', async () => {
    const { built, directory, recordNow } = serviceDoor({ widget: ulid() });
    const kept = recordNow();
    const removed = await built.platform.onUnconfigure({}, { tenantId: node.tenantId, scopeId: node.scopeId, keys: ['THEME', SERVICES.record] });
    expect(directory.removeScopeConfig).toHaveBeenCalledWith(node.scopeId, ['THEME']);
    expect(removed).toEqual(['THEME']);
    expect(recordNow()).toEqual(kept);
  });

  it('records every missing one before granting any, and grants each its own role', async () => {
    const { built, calls, assignScopeRole, recordNow } = serviceDoor();
    await provision(built);
    expect(calls).toEqual(['record', 'grant widget', 'grant relay']);
    const record = recordNow()!;
    expect(Object.keys(record)).toEqual(['widget', 'relay']);
    expect(record.widget).not.toBe(record.relay);
    expect(assignScopeRole).toHaveBeenCalledWith(node.scopeId, record.widget, 'widget');
  });

  it('mints only a role the record lacks, keeps the rest, and grants every recorded one again', async () => {
    const widget = ulid();
    const { built, calls, recordNow } = serviceDoor({ widget });
    await provision(built);
    expect(calls).toEqual(['record', 'grant widget', 'grant relay']);
    expect(recordNow()!.widget).toBe(widget);
    calls.length = 0;
    await provision(built);
    expect(calls).toEqual(['grant widget', 'grant relay']);
  });

  it('mints and seats only the roles the scope’s type has, and finishes the provision (#2993)', async () => {
    const { built, calls, recordNow } = serviceDoor(undefined, ['widget']);
    // The seat is the last thing the hook answers, after the members report: the provision finished.
    expect(await provision(built)).toEqual({ ownerAddressReserved: false });
    expect(calls).toEqual(['record', 'grant relay']);
    expect(Object.keys(recordNow()!)).toEqual(['relay']);
  });

  it('keeps a recorded account the scope’s type has no role for, and does not seat it', async () => {
    const widget = ulid();
    const { built, calls, recordNow } = serviceDoor({ widget }, ['widget']);
    await provision(built);
    expect(calls).toEqual(['record', 'grant relay']);
    expect(recordNow()!.widget).toBe(widget);
  });

  it('provisions and reconciles a typed scope lacking one service role, and the sweeper notes it each time', async () => {
    const { built, calls } = serviceDoor(undefined, ['widget']);
    vi.mocked(reportScopeMembers).mockClear();
    const told: string[] = [];
    const env = {
      SUBSTRAT_SCOPE_SWEEPER: 'SWEEPER',
      SWEEPER: { idFromName: (name: string) => name, get: () => ({ noteScope: async (t: string, s: string) => void told.push(`note ${t} ${s}`) }) },
    };
    const owner = principalId.parse(ulid());
    const app = new Hono<{ Bindings: typeof env }>();
    mountPlatformSurface(app, {
      platformSecret: () => 'sekret',
      hostFor: () => ({ provisionScopeLocal: async () => undefined }) as never,
      roles: [],
      ownerRoleKey: 'admin',
      onProvision: built.platform.onProvision as never,
      resolveOwner: async () => owner,
    });
    const post = (path: string, body: object) =>
      app.request(path, { method: 'POST', headers: { [PLATFORM_SECRET_HEADER]: 'sekret', 'content-type': 'application/json' }, body: JSON.stringify(body) }, env);
    expect((await post('/internal/provision', { ...node, owner })).status).toBe(201);
    expect((await post('/internal/reconcile', node)).status).toBe(200);
    expect(calls).toEqual(['record', 'grant relay', 'grant relay']);
    expect(reportScopeMembers).toHaveBeenCalledTimes(2);
    expect(told).toEqual([`note ${node.tenantId} ${node.scopeId}`, `note ${node.tenantId} ${node.scopeId}`]);
  });

  it('acts as a recorded one, null for one not minted yet, and tells the host every one', async () => {
    const widget = principalId.parse(ulid());
    const { built, getScope } = serviceDoor({ widget });
    expect(await built.service(ctx, 'widget', { onIntentsEnqueued: () => {} } as never)).toEqual({ principal: widget, scope: { principal: widget } });
    expect(getScope).toHaveBeenCalledWith(widget, node.tenantId, node.scopeId, { onIntentsEnqueued: expect.any(Function) });
    expect(await built.service(ctx, 'relay')).toBeNull();
    expect(await built.servicePrincipals({}, node)).toEqual([widget]);
    expect(await built.services({}, node)).toEqual({ widget });
  });

  describe("on a copy of the app's data (#4322)", () => {
    const copy = (built: ReturnType<typeof serviceDoor>['built'], accounts: Record<string, string> | null) =>
      built.platform.serviceAccounts.carry({}, { ...node, accounts } as never);

    it("answers its own record, and nothing else of the scope's settings", async () => {
      const widget = ulid();
      const { built, directory } = serviceDoor({ widget });
      directory.getScopeConfig.mockResolvedValue({ [SERVICES.record]: JSON.stringify({ widget }), 'substrat:auth': 'SECRET' });
      expect(await built.platform.serviceAccounts.read({}, node)).toEqual({ widget });
      expect(await serviceDoor().built.platform.serviceAccounts.read({}, node)).toEqual({});
    });

    it('acts as the principals the source recorded, seated by the door that leaves a revoked role revoked', async () => {
      const [widget, relay] = [ulid(), ulid()];
      const { built, calls, assignScopeRole, seatCopyScopeRole, recordNow } = serviceDoor();
      expect(await copy(built, { widget, relay })).toEqual({ missing: [] });
      expect(recordNow()).toEqual({ widget, relay });
      expect(calls).toEqual(['record', 'seat widget', 'seat relay']);
      expect(seatCopyScopeRole).toHaveBeenCalledWith(node.scopeId, widget, 'widget');
      expect(assignScopeRole).not.toHaveBeenCalled();
      expect(await built.service(ctx, 'widget')).toMatchObject({ principal: widget });
    });

    it('mints one the pushed version adds, the same on every push', async () => {
      const widget = ulid();
      const [first, second] = [serviceDoor(), serviceDoor()];
      await copy(first.built, { widget });
      await copy(second.built, { widget });
      expect(first.recordNow()!.relay).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(second.recordNow()).toEqual(first.recordNow());
      expect(first.recordNow()!.relay).not.toBe(widget);
    });

    it('mints and seats nothing when the source could not say which it has, and names them', async () => {
      const { built, calls } = serviceDoor();
      expect(await copy(built, null)).toEqual({ missing: ['widget', 'relay'] });
      expect(calls).toEqual([]);
    });
  });

  it('reads a record that is not an object of principals as none', async () => {
    const { built } = serviceDoor({ widget: 'not-a-principal' });
    expect(await built.service(ctx, 'widget')).toBeNull();
    expect(await built.servicePrincipals({}, node)).toEqual([]);
  });
});

describe('open sign-up (#3378)', () => {
  const customer = { entityType: 'customer', entityId: ulid() };

  /** A door over a directory that knows nobody and holds no invite, opening sign-up as `shopper`. */
  function signingUp(over: { held?: boolean; winner?: string; invite?: boolean; record?: boolean; setting?: boolean; rate?: boolean; takes?: boolean; admits?: 'yes' | 'no' | 'broken' } = {}) {
    const calls: string[] = [];
    const stub = { tenantId: node.tenantId, scopeId: node.scopeId, invoke: vi.fn() };
    const directory = {
      resolvePrincipal: vi.fn(async () => null),
      claimOwnerByAddress: vi.fn(async () => null),
      openInviteFor: vi.fn(async () => (over.invite ? { principal: ann, capabilityId: capabilityId.parse(ulid()) } : null)),
      admitInvite: vi.fn(async (_scope: string, _sub: string, _id: string, principal: string) => principal),
      takeSignUp: vi.fn(async (_scope: string, _limit: number) => { calls.push('take'); return over.takes !== false; }),
      bindNewcomer: vi.fn(async (_scope: string, _sub: string, principal: string) => {
        calls.push('bind');
        return over.winner ?? principal;
      }),
    };
    const host = {
      getScope: vi.fn(async () => stub),
      grantSelfShapesLocal: vi.fn(async () => []),
      exchangeBecomeLinkById: vi.fn(async () => ({ kind: 'principal', capabilityId: ulid(), principal: ann })),
      assignScopeRole: vi.fn(async (_scope: string, _principal: string, role: string, by: string) => { calls.push(`seat ${role} as ${by}`); }),
      revokeScopeRole: vi.fn(async (_scope: string, _principal: string, role: string) => { calls.push(`unseat ${role}`); return true; }),
      grantSignUpShapesLocal: vi.fn(async () => { calls.push('shapes'); return !over.held; }),
    };
    const record = vi.fn(async () => { calls.push('record'); return customer; });
    const admits = vi.fn(async () => {
      calls.push('admits');
      if (over.admits === 'no') throw substratError('permission_denied', 'no invite here names this address');
      if (over.admits === 'broken') throw substratError('unavailable', 'the scope is away');
      return { invited: true };
    });
    const built = workerDoor<object>({
      directory: () => directory as never,
      nodeFor: () => node,
      hostFor: () => host as never,
      envSpec: [
        ...(over.setting ? [{ key: 'SIGN_UP', description: 'Open sign-up', default: 'open', required: false, secret: false }] : []),
        ...(over.rate ? [{ key: 'SIGN_UPS_PER_MINUTE', kind: 'count' as const, description: 'New people a minute', required: false, secret: false }] : []),
      ],
      signUp: {
        role: 'shopper',
        ...(over.admits ? { admits } : {}),
        ...(over.record === false ? {} : { record }),
        ...(over.setting ? { setting: 'SIGN_UP' } : {}),
        ...(over.rate ? { rateSetting: 'SIGN_UPS_PER_MINUTE' } : {}),
      },
    });
    const app = new Hono<{ Bindings: object }>();
    app.get('/', async (c) => {
      await built.scope(c);
      return c.text('in');
    });
    return { app, calls, directory, host, record, admits };
  }
  const quiet = () => [vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'error').mockImplementation(() => {})];

  it('seats a newcomer as a person, makes their record as them, gives its shapes, then binds them', async () => {
    subject = signedIn({ sub: 'nykund', email: 'Ny@Kund.example' });
    const { app, calls, host, record } = signingUp();
    const logs = quiet();
    expect((await app.request('/')).status).toBe(200);
    for (const l of logs) l.mockRestore();
    expect(calls).toEqual(['seat shopper as person', 'record', 'shapes', 'bind']);
    const newcomer = host.assignScopeRole.mock.calls[0]![1];
    expect(host.getScope).toHaveBeenNthCalledWith(1, newcomer, node.tenantId, node.scopeId, { verifiedEmail: 'Ny@Kund.example' });
    expect(record).toHaveBeenCalledTimes(1);
    expect(host.grantSignUpShapesLocal).toHaveBeenCalledWith(node.scopeId, newcomer, customer);
    expect(host.getScope).toHaveBeenLastCalledWith(newcomer, node.tenantId, node.scopeId, { verifiedEmail: 'Ny@Kund.example' });
  });

  it.each([
    ['an address the issuer did not verify', { emailVerified: false }, {}, []],
    ['a record somebody already holds a shape on', {}, { held: true }, ['seat shopper as person', 'record', 'shapes', 'unseat shopper']],
  ])('admits nobody for %s, and takes back any role it gave', async (_label, who, over, steps) => {
    subject = signedIn({ sub: 'nykund', ...who });
    const { app, calls } = signingUp(over);
    const logs = quiet();
    expect((await app.request('/')).status).toBe(401);
    for (const l of logs) l.mockRestore();
    expect(calls).toEqual(steps);
  });

  it.each([
    // #4578: the vertical's own word on whom sign-up is open to, asked as the newcomer before anything
    // is written for them: a stranger's refusal, every request they make, leaves no row behind.
    ['admits them, then seats them and makes their record', 'yes', 200, ['admits', 'seat shopper as person', 'record', 'shapes', 'bind']],
    ['refuses them: nothing is written, and nobody is admitted', 'no', 401, ['admits']],
    ['fails: the failure is the answer, and nothing is written', 'broken', 500, ['admits']],
  ] as const)('a sign-up whose admits %s', async (_label, admits, status, steps) => {
    subject = signedIn({ sub: 'nykund', email: 'Ny@Kund.example' });
    const { app, calls, host } = signingUp({ admits });
    const logs = quiet();
    expect((await app.request('/')).status).toBe(status);
    for (const l of logs) l.mockRestore();
    expect(calls).toEqual(steps);
    // Asked as the newcomer, with the address their issuer verified; the one seated, once admitted.
    const asked: unknown[] = host.getScope.mock.calls[0]!;
    expect(asked.slice(1)).toEqual([node.tenantId, node.scopeId, { verifiedEmail: 'Ny@Kund.example' }]);
    expect(host.assignScopeRole.mock.calls.map((call) => call[1])).toEqual(status === 200 ? [asked[0]] : []);
  });

  it('a first request that loses the binding to a concurrent one is the winner, and its own role is taken back', async () => {
    subject = signedIn({ sub: 'nykund' });
    const winner = principalId.parse(ulid());
    const { app, calls, host } = signingUp({ winner, record: false });
    expect((await app.request('/')).status).toBe(200);
    expect(calls).toEqual(['seat shopper as person', 'bind', 'unseat shopper']);
    expect(host.getScope).toHaveBeenCalledWith(winner, node.tenantId, node.scopeId, expect.anything());
  });

  it('an invite naming the address admits first: nobody signs up', async () => {
    subject = signedIn({ sub: 'cleo' });
    const { app, calls } = signingUp({ invite: true });
    const logs = quiet();
    expect((await app.request('/')).status).toBe(200);
    for (const l of logs) l.mockRestore();
    expect(calls).toEqual([]);
  });

  it.each([
    ['closed', 'closed', []],
    ['mistyped', 'yes please', []],
    ['blanks only', '   ', []],
    ['open', ' Open ', ['seat shopper as person', 'record', 'shapes', 'bind']],
    ['unset', undefined, ['seat shopper as person', 'record', 'shapes', 'bind']],
  ])('signs up on an install whose setting is %s only when it is open or unset', async (_label, value, steps) => {
    subject = signedIn({ sub: 'nykund' });
    settings = { SIGN_UP: value };
    try {
      const { app, calls } = signingUp({ setting: true });
      const logs = quiet();
      expect((await app.request('/')).status).toBe(steps.length ? 200 : 401);
      for (const l of logs) l.mockRestore();
      expect(calls).toEqual(steps);
    } finally {
      settings = { SHOP_NAME: 'delivered' };
    }
  });

  it.each([
    // #2773: the install's own limit. 0 and anything that is not a whole number admit nobody; only no value is no limit.
    ['unset', undefined, null, ['seat shopper as person', 'record', 'shapes', 'bind']],
    ['empty', '', null, ['seat shopper as person', 'record', 'shapes', 'bind']],
    ['5', ' 5 ', 5, ['take', 'seat shopper as person', 'record', 'shapes', 'bind']],
    ['0', '0', 0, []],
    ['mistyped', 'many', 0, []],
    ['negative', '-1', 0, []],
    ['fractional', '2.5', 0, []],
    ['blanks only', '   ', 0, []],
  ] as const)('signs up on an install whose rate setting is %s', async (_label, value, asked, steps) => {
    subject = signedIn({ sub: 'nykund' });
    settings = { SIGN_UPS_PER_MINUTE: value };
    try {
      const { app, calls, directory } = signingUp({ rate: true });
      const logs = quiet();
      expect((await app.request('/')).status).toBe(steps.length ? 200 : 401);
      for (const l of logs) l.mockRestore();
      expect(calls).toEqual(steps);
      // A limit of 0 never reaches the directory or the scope; any other is handed to the directory as written.
      if (asked !== null && asked > 0) expect(directory.takeSignUp).toHaveBeenCalledWith(node.scopeId, asked);
      else expect(directory.takeSignUp).not.toHaveBeenCalled();
    } finally {
      settings = { SHOP_NAME: 'delivered' };
    }
  });

  it('answers a newcomer past the limit as sign-up closed is, with nothing written and nothing said of a limit', async () => {
    subject = signedIn({ sub: 'nykund' });
    settings = { SIGN_UPS_PER_MINUTE: '1' };
    try {
      const { app, calls } = signingUp({ rate: true, takes: false });
      const logs = quiet();
      const answer = await app.request('/');
      for (const l of logs) l.mockRestore();
      expect(answer.status).toBe(401);
      expect(await answer.text()).not.toMatch(/limit|rate|minute|later/i);
      expect(calls).toEqual(['take']);
    } finally {
      settings = { SHOP_NAME: 'delivered' };
    }
  });

  it('spends none of the limit on a stranger its admits operation refuses', async () => {
    subject = signedIn({ sub: 'nykund' });
    settings = { SIGN_UPS_PER_MINUTE: '1' };
    try {
      const { app, calls } = signingUp({ rate: true, admits: 'no' });
      const logs = quiet();
      expect((await app.request('/')).status).toBe(401);
      for (const l of logs) l.mockRestore();
      expect(calls).toEqual(['admits']);
    } finally {
      settings = { SHOP_NAME: 'delivered' };
    }
  });

  it.each([
    ['a rate setting that is not declared', { envSpec: [], signUp: { role: 'shopper', rateSetting: 'N' } }],
    ['a rate setting that is not a count', { envSpec: [{ key: 'N', description: 'x', required: false, secret: false }], signUp: { role: 'shopper', rateSetting: 'N' } }],
    ['a rate setting that is a secret', { envSpec: [{ key: 'N', kind: 'count', description: 'x', required: false, secret: true }], signUp: { role: 'shopper', rateSetting: 'N' } }],
  ])('refuses to open sign-up with %s', (_label, extra) => {
    expect(() => workerDoor<object>({ directory: () => ({}) as never, nodeFor: () => node, hostFor: () => ({}) as never, ...extra } as never)).toThrow(/rateSetting/);
  });

  it.each([
    ['naming an undeclared setting', { envSpec: [], signUp: { role: 'shopper', setting: 'SIGN_UP' } }],
    [
      'naming a secret setting',
      { envSpec: [{ key: 'SIGN_UP', description: 'x', required: false, secret: true }], signUp: { role: 'shopper', setting: 'SIGN_UP' } },
    ],
    ['with `people`', { people: { master: 'todo', resolveOperation: 'todo/resolve-person', roles: () => [], delegations: [] } }],
    ["giving a service account's role", { services: { roles: ['shopper'], record: 'shop:services' } }],
  ])('refuses to open sign-up %s', (_label, extra) => {
    expect(() =>
      workerDoor<object>({
        directory: () => ({}) as never,
        nodeFor: () => node,
        hostFor: () => ({}) as never,
        envSpec: [],
        signUp: { role: 'shopper' },
        ...extra,
      }),
    ).toThrow(/signUp/);
  });
});

describe("the owner claim's options (#3524)", () => {
  it('names the claimed thing, and runs onClaimed as the owner just seated', async () => {
    const stub = { invoke: vi.fn() };
    const getScope = vi.fn(async () => stub);
    const onClaimed = vi.fn(async () => {});
    workerDoor<object>({
      directory: () => ({}) as never,
      nodeFor: () => node,
      hostFor: () => ({ getScope }) as never,
      envSpec: [],
      ownerClaim: { noun: 'desk', onClaimed },
    }).mount(new Hono());
    const deps = vi.mocked(mountOwnerClaim).mock.calls.at(-1)![1];
    expect(deps.noun).toBe('desk');
    const who = signedIn({ sub: 'owner' });
    await deps.onClaimed!({ env: {} } as never, { node, principal: ann, subject: who });
    expect(getScope).toHaveBeenCalledWith(ann, node.tenantId, node.scopeId, { verifiedEmail: 'Ann@Example.com' });
    expect(onClaimed).toHaveBeenCalledWith(stub, { node, principal: ann, subject: who });
  });
});
