/**
 * An app's installs, moved between two deployed scripts by the platform's own routes, as a person using the app and
 * platform staff see it. The control-plane API and its directory, the real `VerticalClient` over the mounted
 * `/internal/*` surface, and one Durable Object namespace per script. A test runs a step of its own between two of
 * the platform's requests through `steps`; nothing here waits for a clock.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import {
  platformActorId, principalId, scopeId, tenantId,
  type PermissionRegistryScopeType, type PrincipalId, type Scope, type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import { SCOPE_COPY_LEASE_MS, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  createControlPlaneApi, DEV_ACTOR_HEADER, openRoutedStore, retryScopeScriptCopies, settleExpiredScopeScriptCopies, STALE_ROUTE_MS,
  UNSAFE_devPlatformActorAuth, VerticalClient, type MoveSealTimes,
} from '@substrat-run/control-plane-api';
import { heldVersion } from '@substrat-run/contract-tests';
import { mountPlatformSurface, type PlatformSurfaceDeps } from '@substrat-run/vertical-host';
import type { IdentityDO } from '@substrat-run/vertical-auth';
import { identityCarry, IDENTITY_CARRY_PATH, type CarryOp } from '../../control-plane-api/platform-entry/identity-carry.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';
import { moveWindowMod, NOTE_READ, NOTE_WRITE } from './move-window-module.js';

const SECRET = 'move-window-platform-secret';
const staff = platformActorId.parse(ulid());
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));

export type Script = 'A' | 'B';
/** The tenant stores an app declares. */
export type Stores = { tenantStores: { binding: string }[]; blobStores: { binding: string }[] };
export type Node = { t: TenantId; s: ScopeId; owner: PrincipalId };
/** What runs around one request the platform sends a script: before the app sees it, or once it has answered. */
type Step = (at: { path: string; script: Script; s: ScopeId | undefined; act: string | undefined }) => Promise<void>;
type SurfaceEnv = { script: Script; ref: string };

/** The slice of an `R2Bucket` the attachment surface reaches through, in memory. */
const memoryBucket = () => {
  const held = new Map<string, Uint8Array>();
  return {
    put: async (key: string, value: Uint8Array) => void held.set(key, new Uint8Array(value)),
    get: async (key: string) => {
      const body = held.get(key);
      return body ? { arrayBuffer: async () => body.slice().buffer } : null;
    },
    delete: async (key: string) => void held.delete(key),
    list: async () => ({ objects: [...held.keys()].map((key) => ({ key })), truncated: false as const }),
  };
};

export const moveWorld = async (opts: {
  moveSealTimes?: MoveSealTimes;
  /** The app keeps who signs in to it: the real `IdentityDO`, one object per script and tenant. */
  signIn?: boolean;
} = {}) => {
  await warmControlPlane(env.PC_CONTROL_PLANE);
  const steps: { before?: Step; after?: Step } = {};
  /** Scripts whose deployment predates the seal: they answer its route as any they do not have, and an install is not moved to one. */
  const older = new Set<Script>();
  /** Scripts uploaded before the platform's identity module was in front of an app: the app answers its routes. */
  const withoutCarry = new Set<Script>();
  const scriptOf = new Map<string, { script: Script; app: string }>();
  const owners = new Map<string, PrincipalId>();
  // The tenant's own stores, by the ref the directory's ledger holds: what `create` mints, empty.
  const buckets = new Map<string, ReturnType<typeof memoryBucket>>();
  const databases = new Map<string, string[]>();
  const mint = <T>(into: Map<string, T>, empty: () => T) => ({
    create: async (name: string) => {
      if (!into.has(name)) into.set(name, empty());
      return name;
    },
    remove: async (ref: string) => void into.delete(ref),
  });

  /** `together`: a move begins while another is open, as one does whose lease has run out while its request goes on. */
  const moves = { together: false };
  /** What the host runs for a held scope that is active again, as the control plane kicks the scope's drain with it. */
  const returned: { run?: (at: { tenantId: TenantId; scopeId: ScopeId }) => Promise<void> } = {};
  const dir = new CloudflareScopeHost({
    scope: env.PC_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox,
    afterScopeReturns: async (at) => returned.run?.(at),
    blobStores: mint(buckets, memoryBucket),
    // One statement each way is all a test asks of a database: a parameter is a row put in, none reads them.
    tenantStores: {
      ...mint(databases, () => [] as string[]),
      query: async (ref, _sql, params = []) => {
        const rows = databases.get(ref)!;
        rows.push(...params.map(String));
        return { results: params.length ? [] : rows.map((body) => ({ body })), changes: params.length };
      },
    },
  });

  const recordCopy = dir.admin.recordScopeScriptCopy.bind(dir.admin);
  dir.admin.recordScopeScriptCopy = (actor, tenant, scope, ref, move, { unlessMoving, ...rest } = {}) =>
    recordCopy(actor, tenant, scope, ref, move, { ...rest, ...(unlessMoving && !moves.together ? { unlessMoving } : {}) });

  /** The app as script `ref` runs it: its own objects, and the bucket the ledger binds to that app for the tenant. */
  const hostAt = (ref: string) => {
    const { script, app } = scriptOf.get(ref)!;
    const host = new CloudflareScopeHost({
      scope: script === 'A' ? env.MOVE_WINDOW_A_SCOPE : env.MOVE_WINDOW_B_SCOPE, secretBox,
      attachmentBuckets: async (tenant) => {
        const [row] = await dir.admin.listBlobStores(staff, { tenantId: tenant as TenantId, vertical: app });
        return row ? buckets.get(row.ref)! : null;
      },
    });
    host.registerModule(moveWindowMod);
    return host;
  };
  const surface = new Hono<{ Bindings: SurfaceEnv }>();
  mountPlatformSurface(surface, {
    platformSecret: () => SECRET,
    hostFor: (e: SurfaceEnv) => hostAt(e.ref),
    roles: [{ key: 'boss', permissions: [NOTE_READ, NOTE_WRITE], source: 'vertical' }],
    ownerRoleKey: 'boss',
    // As the worker's door wires it.
    ...(opts.signIn ? { onDeleteScope: async (e: SurfaceEnv, s: string, t?: string) => { if (t) await identityAt(e.script, t).deleteScopeConfig(s); } } : {}),
    resolveOwner: async (_e: SurfaceEnv, r: { scopeId: ScopeId }) => owners.get(r.scopeId) ?? null,
  } satisfies PlatformSurfaceDeps<SurfaceEnv>);
  const identityAt = (script: Script, t: string) => env.AUTH.get(env.AUTH.idFromName(`${script}:${t}`)) as DurableObjectStub<IdentityDO>;
  /** The platform's identity routes, as its module answers them for a call it verified. */
  const carried = async (script: Script, op: CarryOp, body: { tenantId: string }): Promise<Response> => {
    const said = await runInDurableObject(identityAt(script, body.tenantId), (_app, state) => identityCarry(state.storage as never, op, body));
    return said.ok ? Response.json(said.value) : new Response(JSON.stringify({ status: 409, reason: said.reason, detail: said.detail }),
      { status: 409, headers: { 'content-type': 'application/problem+json' } });
  };
  const clientFor = (ref: string) => new VerticalClient({
    platformSecret: SECRET,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      const body = req.method === 'POST' ? ((await req.clone().json().catch(() => null)) as { scopeId?: ScopeId; act?: string } | null) : null;
      const { script } = scriptOf.get(ref)!;
      const at = { path: url.pathname, script, s: body?.scopeId ?? (url.searchParams.get('scopeId') as ScopeId | null) ?? undefined, act: body?.act };
      await steps.before?.(at);
      const op = url.pathname.startsWith(IDENTITY_CARRY_PATH) ? url.pathname.slice(IDENTITY_CARRY_PATH.length) as CarryOp : undefined;
      const missing = op ? withoutCarry.has(script) : older.has(script) && url.pathname === '/internal/move-seal';
      let res = missing ? new Response(null, { status: 404 })
        : op ? await carried(script, op, body as unknown as { tenantId: string })
          : await surface.fetch(req, { script, ref });
      // Nor does such a deployment know of a store that stays shut until it is served, or say since when one is.
      if (older.has(script) && url.pathname === '/internal/load-marker' && res.ok) {
        const { awaits: _later, shutSince: _since, ...marker } = (await res.json()) as Record<string, unknown>;
        res = Response.json(marker);
      }
      await steps.after?.(at);
      return res;
    }) as typeof fetch,
  });
  const versionRef = (app: string, id: string) => `${app}-${id.toLowerCase()}`;

  const api = createControlPlaneApi({
    host: dir,
    authenticate: UNSAFE_devPlatformActorAuth(),
    platformBaseDomains: ['global.substrat.run'],
    provisionRetryDelaysMs: [1],
    moveRetryWaitsMs: [1, 1],
    ...(opts.moveSealTimes ? { moveSealTimes: opts.moveSealTimes } : {}),
    // Every script here reads its bindings off the ledger, so there is nothing to patch.
    patchScriptBindings: async () => {},
    resolveVerticalVersion: async (app: string, id: string) => (scriptOf.has(versionRef(app, id)) ? clientFor(versionRef(app, id)) : undefined),
    resolveVerticalRef: async (ref: string) => (scriptOf.has(ref) ? clientFor(ref) : undefined),
  });
  const home = tenantId.parse(ulid());
  await dir.admin.createTenant(staff, { id: home, slug: `home-${home.toLowerCase()}`, name: 'Home' });

  /** An app with a version of its own script per entry of `versions`, and one script serving in place. */
  const publish = async (versions: Script[], live: Script, stores?: Stores, scopeTypes?: PermissionRegistryScopeType[]) => {
    const app = `mw-${ulid().toLowerCase()}`;
    await dir.admin.registerVertical(staff, { slug: app, name: 'Notes', source: 'cli', ownerTenant: home });
    const ids: string[] = [];
    for (const [i, script] of versions.entries()) {
      const id = ulid();
      const version = `1.0.${i}`;
      await dir.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: app, version, manifestDigest: `m${i}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: versionRef(app, id),
        manifestJson: JSON.stringify({
          version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: opts.signIn ? ['ScopeDO', 'IdentityDO'] : ['ScopeDO'],
          bindings: [
            { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
            ...(opts.signIn ? [{ type: 'durable_object_namespace', name: 'AUTH', class_name: 'IdentityDO' }] : []),
          ],
          ...stores,
          digests: { manifest: `m${i}`, permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [], ...(scopeTypes ? { scopeTypes } : {}) },
        }),
      }));
      scriptOf.set(versionRef(app, id), { script, app });
      ids.push(id);
    }
    await dir.admin.setVerticalServing(staff, app, { ref: `${app}-live`, versionId: ids[0]!, doClasses: [], migrationTag: 't1' });
    scriptOf.set(`${app}-live`, { script: live, app });
    return { app, versions: ids, live: `${app}-live` };
  };
  type App = Awaited<ReturnType<typeof publish>>;

  const send = async (path: string, body: object) => {
    const res = await api.request(path, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  };
  const path = (n: Node, verb: string) => `/tenants/${n.t}/scopes/${n.s}/${verb}`;
  const recordOf = async (n: Node) => (await dir.admin.getScopeRecord(staff, n.t, n.s)) as Scope;
  /** The script a request to the install reaches, as the router resolves it. */
  const refOf = async (n: Node) => {
    const scope = await recordOf(n);
    return scope.servingRef ?? versionRef(scope.vertical!, scope.verticalVersionId!);
  };

  /** An install in use by its owner, holding one note: on the app's first version's own script, or served in place. Or a preview of the app. */
  const install = async (a: App, on: 'own script' | 'live', what: 'install' | 'preview' = 'install'): Promise<Node> => {
    const n = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
    owners.set(n.s, n.owner);
    await dir.admin.createTenant(staff, { id: n.t, slug: `t-${n.t.toLowerCase()}`, name: 'Acme' });
    await dir.provisionScope(staff, { tenantId: n.t, scopeId: n.s, vertical: a.app, ...(what === 'preview' ? { kind: 'preview' as const, slug: `p-${n.s.toLowerCase()}` } : {}) });
    await dir.admin.activateScope(staff, n.t, n.s);
    await dir.admin.bindScopeVersion(staff, n.t, n.s, a.versions[0]!);
    await dir.admin.setScopeServingRef(staff, n.t, n.s, on === 'live' ? a.live : null);
    await dir.admin.grantEntitlement(staff, n.t, 'mwnote');
    await clientFor(await refOf(n)).provisionInstance({
      tenantId: n.t, scopeId: n.s, owner: n.owner, slug: 'acme', name: 'Acme',
    } as Parameters<VerticalClient['provisionInstance']>[0]);
    const ready = await send(path(n, 'provision'), {});
    if (ready.status !== 200) throw new Error(`the install did not come up: ${ready.status} ${ready.text}`);
    await save(n, 'first');
    if (opts.signIn) {
      const people = identityAt(scriptOf.get(await refOf(n))!.script, n.t);
      await people.bindPersona(n.s, 'sub|owner', n.owner);
      await people.setScopeConfig(n.s, [{ key: 'GREETING', value: 'hello' }]);
    }
    return n;
  };
  const appAt = async (n: Node) => (await hostAt(await refOf(n)).getScope(n.owner, n.t, n.s));
  /** The owner saves a note where the app is served now. Throws where the app refuses it. */
  const save = async (n: Node, body: string) => void (await (await appAt(n)).invoke('mwnote/save', { body } as never));
  /** The notes the owner sees, or the error the app answers instead. */
  const seen = async (n: Node): Promise<string[] | string> => {
    try {
      return (await (await appAt(n)).invoke('mwnote/list')) as string[];
    } catch (e) {
      return `the app answers: ${e instanceof Error ? e.message : String(e)}`;
    }
  };
  /** The notes one script's copy of the install holds, whether or not anything routes there. */
  const heldIn = async (n: Node, script: Script): Promise<string[]> => {
    const ref = [...scriptOf].find(([, at]) => at.script === script)![0];
    const notes = (await hostAt(ref).exportScopeLocal(n.s)).find((x) => x.name === 'mw_notes');
    return notes?.rows.map((r) => String(r[0])) ?? [];
  };
  const told = async (n: Node) => (await dir.admin.listOpsFailures(staff, { scopeId: n.s })).map((f) => `${f.stage}: ${f.message}`);
  const objectOf = (n: Node, script: Script) => {
    const ns = script === 'A' ? env.MOVE_WINDOW_A_SCOPE : env.MOVE_WINDOW_B_SCOPE;
    return ns.get(ns.idFromName(n.s));
  };
  /** Gives one script's own object for the install its door to the control plane, as an upload binds it. What it asks there. */
  const promptsOf = async (n: Node, script: Script): Promise<Record<string, unknown>[]> => {
    const asks: Record<string, unknown>[] = [];
    await runInDurableObject(objectOf(n, script), (instance) => {
      const own = instance as unknown as { env: object };
      own.env = { ...own.env, SUBSTRAT_SCOPE_PROMPTS: { fetch: async (_url: string, init: RequestInit) => (asks.push(JSON.parse(String(init.body))), Response.json({})) } };
    });
    return asks;
  };
  /** That object wakes, and the control plane answers what it asks for. What it asked. */
  const wake = async (n: Node, script: Script): Promise<Record<string, unknown>[]> => {
    const asks = await promptsOf(n, script);
    await runDurableObjectAlarm(objectOf(n, script));
    for (const ask of asks) {
      if (ask.awaits === true) await openRoutedStore({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) }, { tenantId: ask.tenantId as TenantId, scopeId: ask.scopeId as ScopeId });
    }
    return asks;
  };
  const cleanUp = { admin: dir.admin, actor: staff, resolveRef: async (ref: string) => clientFor(ref) };

  return {
    dir, steps, moves, returned, older, withoutCarry, identityAt, publish, install, save, seen, heldIn, recordOf, hostAt, refOf, staff, told, clientFor,
    adopt: (n: Node) => send(path(n, 'adopt-serving'), {}),
    rebind: (n: Node, to: App) => send(path(n, 'rebind-vertical'), { vertical: to.app }),
    bind: (n: Node, versionId: string) => send(path(n, 'version'), { versionId }),
    resolve: (n: Node, script: string) => send(path(n, 'kept-copy/resolve'), { script, action: 'release', acknowledge: { release: true } }),
    /** Staff put what a kept copy holds over the store the install is served from. */
    restoreForward: async (n: Node, script: string) => send(path(n, 'kept-copy/resolve'), {
      script, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: (await clientFor(script).keptCopy(n.s))!.keptAt },
    }),
    /** One script's own object for the install. */
    objectOf,
    wake,
    promptsOf,
    review: async (n: Node, to: App) =>
      (await api.request(`${path(n, 'rebind-review')}?vertical=${to.app}`, { headers: auth })).text(),
    /** Staff remove a person's data from the install, and the install itself. */
    shred: (n: Node, subject: string) => send(path(n, `subjects/${subject}/shred`), {}),
    /** The scheduled pass over the erasures still owed, at a time when each is due. */
    retryErasures: () => api.retryOwedErasures({ actor: staff, now: new Date(Date.now() + 2 * 24 * 3_600_000).toISOString() }),
    remove: async (n: Node) => {
      await dir.admin.archiveScope(staff, n.t, n.s);
      return send(path(n, 'reap'), { backup: false });
    },
    /** Who a login signs in as where the app is served, and in one script's own store. */
    signsIn: async (n: Node, sub: string, script?: Script) => identityAt(script ?? scriptOf.get(await refOf(n))!.script, n.t).resolvePrincipal(n.s, sub),
    /** The scheduled clean-up of moved scopes' old copies, at a time when no request comes by an earlier route any more; `at`, at another. */
    sweep: (at = new Date(Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS)) =>
      retryScopeScriptCopies(cleanUp, undefined, undefined, undefined, undefined, undefined, at),
    /** The same, for moves whose request died, at a time past every lease. */
    sweepExpired: () => settleExpiredScopeScriptCopies(cleanUp, { now: new Date(Date.now() + SCOPE_COPY_LEASE_MS + 60_000) }),
    /** Where the install's notes are and what staff can read of it: the message of an assertion about them. */
    account: async (n: Node) =>
      `served from ${scriptOf.get(await refOf(n))!.script}; A holds ${JSON.stringify(await heldIn(n, 'A'))}, B holds ` +
      `${JSON.stringify(await heldIn(n, 'B'))}; staff were told ${JSON.stringify(await told(n))}`,
    close: () => dir.close(),
  };
};
export type MoveWorld = Awaited<ReturnType<typeof moveWorld>>;
