/**
 * An install moved with its data between two deployed scripts of an app whose scopes run in facets, by the platform's
 * own routes: the real control-plane API and directory, and its client over the app's mounted platform surface. Who
 * signs in to the app goes along, from its own store beside the scopes. Both
 * supervisors hold each of the move's calls to what the control plane signed, which the move suites over plain
 * objects cannot show.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, SUPERVISOR_SIGNED_PLATFORM_VAR } from '@substrat-run/contracts';
import { recordWireVerifiedCaller, WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from '@substrat-run/contracts/wire-signing';
import { heldVersion } from '@substrat-run/contract-tests';
import {
  ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, openRoutedStore, retryScopeScriptCopies, STALE_ROUTE_MS, UNSAFE_devPlatformActorAuth, VerticalClient,
} from '@substrat-run/control-plane-api';
import { SCOPE_COPY_LEASE_MS, ulid } from '@substrat-run/kernel';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import type { IdentityDO } from '@substrat-run/vertical-auth';
import { identityCarry, IDENTITY_CARRY_PATH, type CarryOp } from '../../control-plane-api/platform-entry/identity-carry.js';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, OWNER_ROLE_KEY, permissions, ROLES } from './fixture/module.js';
import { e, signed } from './signed-support.js';

const SECRET = 'secret';
const staff = platformActorId.parse(ulid());
const directory = env as unknown as Record<'DIRECTORY_SCOPE' | 'FACET_DIRECTORY' | 'AUTH', DurableObjectNamespace>;

it('an install in facets is moved with its data and its people, opened where it is served, and its old copy wiped', async () => {
  const [t, s, owner] = [tenantId.parse(ulid()), scopeId.parse(ulid()), principalId.parse(ulid())];
  const asked: string[] = [];
  /** One script: the app over its supervised scopes, and the control plane's signing client to it. */
  const script = (name: string, scope: DurableObjectNamespace) => {
    const host = new CloudflareScopeHost({ scope, permissions });
    for (const m of MODULES) host.registerModule(m);
    const surface = new Hono<{ Bindings: Record<string, string> }>();
    mountPlatformSurface(surface, {
      platformSecret: () => SECRET, hostFor: () => host, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY, resolveOwner: async () => owner,
    });
    const people = directory.AUTH.get(directory.AUTH.idFromName(`${name}:${t}`)) as DurableObjectStub<IdentityDO>;
    const client = new VerticalClient({
      platformSecret: SECRET,
      fetch: (async (url: string, init: RequestInit = {}) => {
        const at = new URL(url);
        const body = (init.body as string | undefined) ?? '';
        const { act } = (body ? JSON.parse(body) : {}) as { act?: string };
        asked.push(`${name} ${init.method ?? 'GET'} ${at.pathname}${act ? ` ${act}` : ''}`);
        const proof = await signed(t, s, { method: (init.method ?? 'GET') as 'GET' | 'POST', target: at.pathname + at.search, body });
        const headers = new Headers(init.headers);
        headers.set(WIRE_ENVELOPE_HEADER, proof.envelope);
        headers.set(WIRE_SIGNATURE_HEADER, proof.signature);
        const req = new Request(url, { ...init, headers });
        // The platform's module in front of the app answers these for a call it verified.
        if (at.pathname.startsWith(IDENTITY_CARRY_PATH)) {
          const said = await runInDurableObject(people, (_app, state) => identityCarry(state.storage as never, at.pathname.slice(IDENTITY_CARRY_PATH.length) as CarryOp, JSON.parse(body)));
          return said.ok ? Response.json(said.value) : Response.json({ status: 409, reason: said.reason, detail: said.detail }, { status: 409 });
        }
        recordWireVerifiedCaller(req, { iss: 'platform', actor: 'platform' } as never);
        return surface.fetch(req, { [SUPERVISOR_SIGNED_PLATFORM_VAR]: 'on' });
      }) as typeof fetch,
    });
    return { client, people, app: () => host.getScope(owner, t, s) };
  };
  const from = script('from', e.SIGNED_MOVE_SCOPE);
  const to = script('to', e.SIGNED_NEXT_SCOPE);

  const dir = new CloudflareScopeHost({ scope: directory.DIRECTORY_SCOPE, controlPlane: directory.FACET_DIRECTORY });
  const app = `facet-move-${ulid().toLowerCase()}`;
  const versionId = ulid();
  const [own, live] = [`${app}-own`, `${app}-live`];
  const resolve = async (ref: string) => (ref === own ? from.client : ref === live ? to.client : undefined);
  const api = createControlPlaneApi({
    host: dir, authenticate: UNSAFE_devPlatformActorAuth(), patchScriptBindings: async () => {},
    resolveVerticalVersion: async (_app: string, id: string) => (id === versionId ? from.client : undefined),
    resolveVerticalRef: resolve,
  });
  await dir.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
  await dir.admin.registerVertical(staff, { slug: app, name: 'Notes', source: 'cli', ownerTenant: t });
  await dir.admin.publishVersion(staff, await heldVersion({
    id: versionId, verticalSlug: app, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: own,
    manifestJson: JSON.stringify({
      version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO', 'IdentityDO'],
      bindings: [['SCOPE', 'ScopeDO'], ['AUTH', 'IdentityDO']].map(([name, class_name]) => ({ type: 'durable_object_namespace', name, class_name })),
      digests: { manifest: 'm', permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
    }),
  }));
  await dir.admin.setVerticalServing(staff, app, { ref: live, versionId, doClasses: [], migrationTag: 't1' });
  await dir.provisionScope(staff, { tenantId: t, scopeId: s, vertical: app });
  await dir.admin.activateScope(staff, t, s);
  await dir.admin.bindScopeVersion(staff, t, s, versionId);
  await dir.admin.setScopeServingRef(staff, t, s, null);
  await dir.admin.grantEntitlement(staff, t, 'facets');
  await from.client.provisionInstance({ tenantId: t, scopeId: s, owner, slug: 'acme', name: 'Acme' });
  const post = (verb: string) => api.request(`/tenants/${t}/scopes/${s}/${verb}`, {
    method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' }, body: '{}',
  });
  const ready = await post('provision');
  expect(ready.status, await ready.text()).toBe(200);
  await (await from.app()).invoke('facets/touch', { noteId: 'first' });
  await from.people.bindPersona(s, 'sub|owner', owner);
  asked.length = 0;

  // A move that loaded its target and whose bind was refused. The copy is shut, asks for itself, and is emptied.
  vi.spyOn(dir.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'the bind was refused'));
  expect((await post('adopt-serving')).status).toBe(412);
  const holdsNotes = async (at: typeof from) => (await at.client.exportScope(s)).some(({ name }) => name === 'fixture_notes');
  expect(await holdsNotes(to)).toBe(true);
  expect(await openRoutedStore({ admin: dir.admin, actor: staff, resolveRef: resolve }, { tenantId: t, scopeId: s })).toBe(false);
  expect(await holdsNotes(to), JSON.stringify(asked)).toBe(false);

  const moved = await post('adopt-serving');
  expect(moved.status, `${await moved.text()} after ${JSON.stringify(asked)}`).toBe(200);
  expect((await dir.admin.getScopeRecord(staff, t, s))?.servingRef).toBe(live);

  expect(await to.people.resolvePrincipal(s, 'sub|owner')).toBe(owner);
  // Served with what it held, and taking writes; the store it left takes none.
  await (await to.app()).invoke('facets/touch', { noteId: 'second' });
  expect(await (await to.app()).invoke('facets/count')).toBe(2);
  await expect(from.app().then((stray) => stray.invoke('facets/touch', { noteId: 'stray' }))).rejects.toThrow(/carried to another script/);

  await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: resolve }, undefined, undefined, undefined, undefined, undefined,
    new Date(Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS));
  expect((await dir.admin.listScopeScriptCopies(staff, { scopeId: s })).map(({ role, state }) => `${role} ${state}`).sort()).toEqual(['destination done', 'destination done', 'source done', 'source retained']);
  expect(asked.slice(-2)).toEqual(['from POST /internal/wipe-carried', 'from POST /internal/identity-carry/clear']);
  expect(await holdsNotes(from)).toBe(false);
  expect([await from.people.resolvePrincipal(s, 'sub|owner'), await to.people.resolvePrincipal(s, 'sub|owner')]).toEqual([null, owner]);
  expect(await (await to.app()).invoke('facets/count')).toBe(2);
  await dir.close();
});
