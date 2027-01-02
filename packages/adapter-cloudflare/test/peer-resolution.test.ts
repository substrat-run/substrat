import { env, runInDurableObject } from 'cloudflare:test';
import { readGatedCaller } from '../src/gated-caller.js';
import { beforeAll, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { heldVersion } from '@substrat-run/contract-tests';
import { previewScopeSlug, resolveScopeRecord, ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { readPeerCallTarget } from '../src/peer-call-target.js';
import { peerCallEntryOf } from '../src/route-read-model-publisher.js';
import { createScopeLinkReader } from '../src/route-resolver.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

it('peer resolution refuses an active scope in a suspended tenant, then admits it after restore', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const caller = scopeId.parse(ulid());
  const target = scopeId.parse(ulid());
  await host.admin.createTenant(actor, { id: tenant, slug: `peer-${tenant.toLowerCase()}`, name: 'Peer' });
  for (const [scope, vertical] of [[caller, 'acme/board-room'], [target, 'acme/crm']] as const) {
    await host.provisionScope(actor, { tenantId: tenant, scopeId: scope, vertical });
    await host.admin.activateScope(actor, tenant, scope);
  }
  const read = () => (env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>)
    .peerCallTarget(tenant, caller, 'acme/board-room', 'acme/crm');
  expect((await read()).caller.state).toBe('ok');
  await host.admin.setTenantStatus(actor, tenant, 'suspended');
  expect((await host.admin.getScopeRecord(actor, tenant, caller))?.status).toBe('active');
  expect((await read()).caller).toEqual({ state: 'inactive', status: 'tenant suspended', tenantSlug: `peer-${tenant.toLowerCase()}` });
  await host.admin.setTenantStatus(actor, tenant, 'active');
  expect((await read()).caller.state).toBe('ok');
});

it('the hosted peer read reaches the home scope unbound, and only the caller’s explicit live target bound', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const foreignTenant = tenantId.parse(ulid());
  const caller = scopeId.parse(ulid());
  const first = scopeId.parse(ulid());
  const second = scopeId.parse(ulid());
  const foreign = scopeId.parse(ulid());
  for (const id of [tenant, foreignTenant]) await host.admin.createTenant(actor, { id, slug: `peer-${id.toLowerCase()}`, name: 'Peer' });
  for (const [id, scope, vertical] of [
    [tenant, caller, 'acme/board-room'], [tenant, first, 'acme/crm'],
    [tenant, second, 'acme/crm'], [foreignTenant, foreign, 'acme/crm'],
  ] as const) {
    await host.provisionScope(actor, { tenantId: id, scopeId: scope, vertical });
    await host.admin.activateScope(actor, id, scope);
  }
  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  const read = () => dir.peerCallTarget(tenant, caller, 'acme/board-room', 'acme/crm');
  // #3625: of two installs the earlier is the app's home scope in the tenant, and an unbound call reaches it.
  expect((await read()).target?.scope_id).toBe(first);
  await host.admin.setPeerBinding(actor, tenant, caller, 'acme/crm', second);
  expect((await read()).target?.scope_id).toBe(second);
  // A stale/forged tenant claim cannot borrow this caller's saved binding.
  expect((await dir.peerCallTarget(foreignTenant, caller, 'acme/board-room', 'acme/crm')).caller.state).toBe('unknown');
  await host.admin.suspendScope(actor, tenant, second);
  expect((await read()).outcome).toBe('bound-unavailable');
  await host.admin.unsuspendScope(actor, tenant, second);
  expect((await read()).target?.scope_id).toBe(second);
  await host.admin.archiveScope(actor, tenant, second);
  await host.admin.unarchiveScope(actor, tenant, second);
  expect((await read()).outcome).toBe('bound-unavailable');
  await host.admin.setPeerBinding(actor, tenant, caller, 'acme/crm', second);
  expect((await read()).target?.scope_id).toBe(second);
  await expect(host.admin.setPeerBinding(actor, tenant, caller, 'acme/crm', foreign)).rejects.toThrow();
  expect((await read()).target?.scope_id).toBe(second);
});

it('the router’s read reaches a child scope only through a binding made for a contract (D-94)', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const [caller, home, child] = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
  await host.admin.createTenant(actor, { id: tenant, slug: `peer-${tenant.toLowerCase()}`, name: 'Peer' });
  for (const [scope, vertical] of [[caller, 'acme/store-plugin'], [home, 'acme/shop'], [child, 'acme/shop']] as const) {
    await host.provisionScope(actor, { tenantId: tenant, scopeId: scope, vertical });
    await host.admin.activateScope(actor, tenant, scope);
  }
  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  // The link alone: this host declares no scope types, and the read looks at the directory's row.
  await runInDurableObject(dir, (_do, state) => void state.storage.sql.exec('UPDATE scopes SET parent_scope_id = ? WHERE scope_id = ?', home, child));
  const read = async () => {
    const r = await dir.peerCallTarget(tenant, caller, 'acme/store-plugin', 'acme/shop');
    return r.target?.scope_id ?? r.outcome;
  };
  // D-96: a call that names the child reaches it unbound, and a bound one only within its binding.
  const named = async (scope: string) => {
    const r = await dir.peerCallTarget(tenant, caller, 'acme/store-plugin', 'acme/shop', { scopeId: scope });
    return r.target?.scope_id ?? r.outcome;
  };
  expect(await read()).toBe(home);
  expect([await named(child), await named(home), await named(caller)]).toEqual([child, home, 'not-installed']);
  await host.admin.setPeerBinding(actor, tenant, caller, 'acme/shop', child, ['@acme/shop.hooks@1']);
  expect(await read()).toBe(child);
  expect([await named(child), await named(home)]).toEqual([child, 'not-installed']);
  // D-96 (#3436): serving a call from the home install, it may ask that install alone, as a person question.
  const asking = async (scope: string, serving: string) => {
    const r = await dir.peerCallTarget(tenant, caller, 'acme/store-plugin', 'acme/shop', { scopeId: scope, serving });
    return `${r.target?.scope_id ?? r.outcome}${r.asks ? `:${r.asks}` : ''}`;
  };
  expect([await asking(home, home), await asking(child, child), await asking(home, child)]).toEqual([`${home}:person`, child, 'not-installed']);
  await host.admin.suspendScope(actor, tenant, home);
  expect(await read()).toBe('bound-unavailable');
  expect(await named(child)).toBe('not-installed');
});

it('a bare declared name reaches this tenant\'s pinned install (`<tenantSlug>/<slug>`) and nothing else (#2252)', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const pin = `peer-${tenant.toLowerCase()}`;
  const other = `othr-${tenant.toLowerCase()}`;
  const id = () => scopeId.parse(ulid());
  const caller = id(), target = id(), target2 = id(), foreign = id(), desk = id(), board = id(), boardPinned = id();
  await host.admin.createTenant(actor, { id: tenant, slug: pin, name: 'Peer' });
  for (const [scope, vertical] of [
    [caller, `${pin}/board-room`], [target, `${pin}/crm`], [target2, `${pin}/crm`],
    // Another tenant's listed vertical, installed here: another vertical.
    [foreign, `${other}/ledger`],
    [desk, 'desk'],
    [board, 'board'], [boardPinned, `${pin}/board`],
  ] as const) {
    await host.provisionScope(actor, { tenantId: tenant, scopeId: scope, vertical });
    await host.admin.activateScope(actor, tenant, scope);
  }
  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  // The router claims the caller's dispatch identity — its registered, pinned name.
  const row = await dir.peerCallTarget(tenant, caller, `${pin}/board-room`, 'crm');
  // The router hands the target's door the directory's slug for the caller's tenant.
  expect(row.caller).toEqual({ state: 'ok', status: 'active', tenantSlug: pin });
  expect(row.outcome).toBe('resolved');
  expect(row.target?.scope_id).toBe(target);
  // Dispatched under the registered name, as its public dispatch is.
  expect(row.target?.vertical).toBe(`${pin}/crm`);
  // A caller claiming its bare name is still this scope (a dispatch older than #2252).
  expect((await dir.peerCallTarget(tenant, caller, 'board-room', 'crm')).caller.state).toBe('ok');
  // A slug that merely ends the same way is another vertical.
  expect((await dir.peerCallTarget(tenant, caller, `${pin}/board-room`, 'rm')).outcome).toBe('not-installed');
  // Another tenant's prefix never matches, and cannot be bound.
  expect((await dir.peerCallTarget(tenant, caller, `${pin}/board-room`, 'ledger')).outcome).toBe('not-installed');
  await expect(host.admin.setPeerBinding(actor, tenant, caller, 'ledger', foreign)).rejects.toThrow();
  // Never the reverse: a pinned name does not reach a bare install.
  expect((await dir.peerCallTarget(tenant, caller, `${pin}/board-room`, `${pin}/desk`)).outcome).toBe('not-installed');
  // The exact install wins over the pinned one, rather than making the call ambiguous.
  expect((await dir.peerCallTarget(tenant, caller, `${pin}/board-room`, 'board')).target?.scope_id).toBe(board);
  // The drain's read applies the same rule.
  expect(await host.admin.resolvePeerInstance(tenant, caller, 'crm')).toMatchObject({ outcome: 'resolved', instance: { scopeId: target } });
  // A binding chooses the pinned install, on both reads.
  await host.admin.setPeerBinding(actor, tenant, caller, 'board', boardPinned);
  expect((await dir.peerCallTarget(tenant, caller, `${pin}/board-room`, 'board')).target?.scope_id).toBe(boardPinned);
  expect(await host.admin.resolvePeerInstance(tenant, caller, 'board')).toMatchObject({ outcome: 'resolved', instance: { scopeId: boardPinned } });
  // A binding written under the registered name is found by a call under the bare one: the bound install
  // of two, not the home scope.
  await host.admin.setPeerBinding(actor, tenant, caller, `${pin}/crm`, target2);
  expect((await dir.peerCallTarget(tenant, caller, `${pin}/board-room`, 'crm')).target?.scope_id).toBe(target2);
});

// Nine scopes, two versions and an environment serve, each a directory round trip: about 20 s on a
// laptop's workerd, as the pinned-name test above takes 15 s there. Hence the explicit timeout.
it('a named environment\'s call reaches its own pair, on that environment\'s script and version, and never production (D-83, #3530 step 5)', { timeout: 60_000 }, async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const id = () => scopeId.parse(ulid());
  const [desk, crm] = [`desk-${tenant.toLowerCase()}`, `crm-${tenant.toLowerCase()}`];
  await host.admin.createTenant(actor, { id: tenant, slug: `peer-${tenant.toLowerCase()}`, name: 'Peer' });
  await host.admin.registerVertical(actor, { slug: crm, name: crm, source: 'cli' });
  const version = async (outbound: string): Promise<string> => {
    const v = ulid();
    await host.admin.publishVersion(actor, await heldVersion({
      id: v, verticalSlug: crm, version: `1.0.${v.toLowerCase()}`, manifestDigest: `m-${v}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${crm}-${v.toLowerCase()}`,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', outbound: [outbound],
        registry: { permissions: [], roles: [], entityGrants: [] }, digests: { manifest: 'm', permission: 'p', migration: 'g' },
      }),
    }));
    await host.admin.admitVersion(actor, v);
    return v;
  };
  const [v1, v2] = [await version('prod.example'), await version('staging.example')];
  const prodRef = `${crm}-serving`;
  await host.admin.setVerticalServing(actor, crm, { ref: prodRef, versionId: v1, doClasses: ['ScopeDO'], migrationTag: 'v1' });
  const live = async (vertical: string, extra: Record<string, unknown> = {}) => {
    const s = id();
    await host.provisionScope(actor, { tenantId: tenant, scopeId: s, vertical, ...extra });
    await host.admin.activateScope(actor, tenant, s);
    return s;
  };
  const preview = (vertical: string, tag: string, install: ReturnType<typeof id>) =>
    live(vertical, { kind: 'preview', slug: previewScopeSlug(vertical, tag), forkedFrom: install, forkedAt: new Date().toISOString() });
  const [deskProd, crmProd] = [await live(desk), await live(crm)];
  await host.admin.bindScopeVersion(actor, tenant, crmProd, v1);
  const environment = async (vertical: string, name: string, install: ReturnType<typeof id>) => {
    const s = await preview(vertical, name, install);
    await host.admin.defineEnvironment(actor, { tenantId: tenant, vertical, name });
    return s;
  };
  const deskStaging = await environment(desk, 'staging', deskProd);
  const crmStaging = await environment(crm, 'staging', crmProd);
  await host.admin.bindScopeVersion(actor, tenant, crmStaging, v1);
  // crm's staging serves v2 from a script of its own (#3530 step 4).
  const stagingRef = `${crm}_e${ulid().toLowerCase()}`;
  const input = { tenantId: tenant, vertical: crm, name: 'staging' };
  await host.admin.setEnvironmentServing(actor, input, { ref: stagingRef, versionId: v2, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null);
  await host.admin.bindScopeVersion(actor, tenant, crmStaging, v2, { servingRef: stagingRef, expectedVersionId: v1 });
  const deskQa = await environment(desk, 'qa', deskProd);
  await preview(crm, 'qa', crmProd); // crm has a preview tagged qa, but no environment of that name
  const scratch = await preview(desk, 'scratch', deskProd);

  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  const read = (caller: ReturnType<typeof id>) => dir.peerCallTarget(tenant, caller, desk, crm, { environments: true });
  const key = (caller: ReturnType<typeof id>) => ({ tenantId: tenant, callerScopeId: caller, callerVertical: desk, vertical: crm });
  const source = { target: { serving_ref: null, version_ref: 'x' }, pinned: false };

  // Production calls production, under production's script and version, as before.
  const prod = await read(deskProd);
  expect(prod.caller).toEqual({ state: 'ok', status: 'active', tenantSlug: `peer-${tenant.toLowerCase()}` });
  expect(prod.target).toMatchObject({ scope_id: crmProd, deployment_ref: prodRef, outbound_json: '["prod.example"]' });
  expect(peerCallEntryOf(key(deskProd), { row: prod, source })).not.toBeNull();

  // Staging calls staging, on its own script, under the version that script runs.
  const staging = await read(deskStaging);
  expect(staging.caller).toMatchObject({ state: 'ok', environment: 'staging' });
  expect(staging.target).toMatchObject({ scope_id: crmStaging, deployment_ref: stagingRef, outbound_json: '["staging.example"]' });
  // #3491: beside the environment, the caller's connection reach by `connectionReachIn`, which a relay is
  // held to and a peer call is not: given no connections, `none`; given its own, `own`.
  expect(staging.caller.reach).toBe('none');
  await host.admin.setEnvironmentEffects(actor, { tenantId: tenant, vertical: desk, name: 'staging' }, 'own-connections');
  expect((await read(deskStaging)).caller).toMatchObject({ state: 'ok', environment: 'staging', reach: 'own' });
  await host.admin.setEnvironmentEffects(actor, { tenantId: tenant, vertical: desk, name: 'staging' }, 'none');
  // Answered by the directory alone: the read model's per-app serving entry holds production's policy.
  expect(peerCallEntryOf(key(deskStaging), { row: staging, source })).toBeNull();
  await expect(host.admin.resolvePeerInstance(tenant, deskStaging, crm)).resolves.toMatchObject({ instance: { scopeId: crmStaging } });
  // A router that does not ask for the pair is refused it, as every preview is: it would dispatch it as an install.
  expect((await dir.peerCallTarget(tenant, deskStaging, desk, crm)).caller).toEqual({
    state: 'not-primary', status: 'active', tenantSlug: `peer-${tenant.toLowerCase()}`,
  });

  // An environment with no pair reaches nothing; a preview no environment names is refused as before.
  expect(await read(deskQa)).toMatchObject({ caller: { state: 'ok', environment: 'qa' }, outcome: 'not-installed', target: null });
  // D-96: an environment may name its pair, and naming production's install reaches nothing.
  const naming = (scope: string) => dir.peerCallTarget(tenant, deskStaging, desk, crm, { environments: true, scopeId: scope });
  expect((await naming(crmStaging)).target).toMatchObject({ scope_id: crmStaging, deployment_ref: stagingRef });
  expect(await naming(crmProd)).toMatchObject({ outcome: 'not-installed', target: null });
  expect((await read(scratch)).caller.state).toBe('not-primary');

  // D-83 (#3530): an environment with no pair is handed the recording it was given for the target app,
  // and only by a router that asks; a paired environment and production never are, whatever they hold.
  const recording = { version: 1 as const, scrubbed: true, calls: [{ operation: 'customer/list', result: { listed: 2 } }] };
  await host.admin.setEnvironmentPeerRecording(actor, { tenantId: tenant, vertical: desk, name: 'qa' }, crm, recording);
  await host.admin.setEnvironmentPeerRecording(actor, { tenantId: tenant, vertical: desk, name: 'staging' }, crm, recording);
  const recorded = (caller: ReturnType<typeof id>) => dir.peerCallTarget(tenant, caller, desk, crm, { environments: true, recorded: true });
  const qa = await recorded(deskQa);
  expect(qa).toMatchObject({ outcome: 'not-installed', target: null });
  expect(JSON.parse(qa.recorded!)).toEqual(recording);
  expect(await read(deskQa)).not.toHaveProperty('recorded');
  expect(await recorded(deskStaging)).not.toHaveProperty('recorded');
  expect(await recorded(deskProd)).not.toHaveProperty('recorded');
  // Never published: the read model holds no environment's answer.
  expect(peerCallEntryOf(key(deskQa), { row: await recorded(deskQa), source })).toBeNull();

  // D-83 (#3530): qa paired with crm's staging reaches staging, on staging's own script, and says which
  // environment it reached; a paired call is never handed a recording. Paired by name again, it has no pair.
  const qaInput = { tenantId: tenant, vertical: desk, name: 'qa' };
  await host.admin.setEnvironmentPeerPair(actor, qaInput, crm, 'staging');
  const pairedQa = await recorded(deskQa);
  expect(pairedQa).toMatchObject({ caller: { state: 'ok', environment: 'qa', pair: 'staging' }, outcome: 'resolved' });
  expect(pairedQa.target).toMatchObject({ scope_id: crmStaging, deployment_ref: stagingRef });
  expect(pairedQa).not.toHaveProperty('recorded');
  expect(peerCallEntryOf(key(deskQa), { row: pairedQa, source })).toBeNull();
  await host.admin.setEnvironmentPeerPair(actor, qaInput, crm, null);
  expect((await read(deskQa)).caller).not.toHaveProperty('pair');
  expect(await read(deskQa)).toMatchObject({ outcome: 'not-installed', target: null });
  // A suspended environment's scope is inactive, not a preview.
  await host.admin.suspendScope(actor, tenant, deskStaging);
  expect((await read(deskStaging)).caller).toMatchObject({ state: 'inactive', environment: 'staging' });
});

it("the router's link read answers a child's parent, app, status and script, and nothing to another tenant (K-64)", async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const otherTenant = tenantId.parse(ulid());
  const [parent, child] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
  for (const id of [tenant, otherTenant]) await host.admin.createTenant(actor, { id, slug: `link-${id.toLowerCase()}`, name: 'Link' });
  // The directory's rows alone: no scope object is asked.
  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  const plant = async (id: typeof parent, link: object = {}) => {
    await dir.provisionScope(tenant, id, { ...resolveScopeRecord({ tenantId: tenant, scopeId: id, vertical: 'acme/clinic' }), ...link }, new Date().toISOString());
    // Before it is active, and with the parent named: a child comes up on its parent's script.
    await host.admin.setScopeServingRef(actor, tenant, id, 'clinic-serving', id === child ? { family: { parent: { servingRef: 'clinic-serving', verticalVersionId: null } } } : {});
    await host.admin.activateScope(actor, tenant, id);
  };
  await plant(parent);
  await plant(child, { scopeType: 'record', parentScopeId: parent });

  const link = createScopeLinkReader(env.CONTROL_PLANE);
  const record = { vertical: 'acme/clinic', status: 'active', servingRef: 'clinic-serving' };
  expect(await link(tenant, child)).toEqual({ ...record, parentScopeId: parent });
  expect(await link(tenant, parent)).toEqual({ ...record, parentScopeId: null });
  expect(await link(otherTenant, child)).toBeUndefined();
  await host.admin.suspendScope(actor, tenant, child);
  expect(await link(tenant, child)).toMatchObject({ status: 'suspended' });
});

it("the directory confirms a gated call's caller by its own rows: tenant, app, standing and kind (D-91)", async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const [tenant, other] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
  const [install, preview, fork, otherApp, foreign] = [0, 1, 2, 3, 4].map(() => scopeId.parse(ulid())) as [ScopeId, ScopeId, ScopeId, ScopeId, ScopeId];
  for (const id of [tenant, other]) await host.admin.createTenant(actor, { id, slug: `gated-${id.toLowerCase()}`, name: 'Gated' });
  for (const [id, scope, vertical, extra] of [
    [tenant, install, 'acme/crm', {}],
    [tenant, preview, 'acme/crm', { kind: 'preview' }],
    [tenant, fork, 'acme/crm', { forkedFrom: install }],
    [tenant, otherApp, 'acme/board-room', {}],
    [other, foreign, 'acme/crm', {}],
  ] as const) {
    await host.provisionScope(actor, { tenantId: id, scopeId: scope, vertical, ...extra });
    await host.admin.activateScope(actor, id, scope);
  }
  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  const ask = (scope: string, as = tenant as string) => dir.gatedCaller(as, scope, 'acme/crm');
  expect(await ask(install)).toEqual({ state: 'ok', primary: true, egressPolicy: null });
  expect(await ask(preview)).toEqual({ state: 'ok', primary: false, egressPolicy: null });
  expect(await ask(fork)).toEqual({ state: 'ok', primary: false, egressPolicy: null });
  // Another app's scope, another tenant's, a tenant naming a scope it does not hold, and no scope at all.
  expect(await ask(otherApp)).toEqual({ state: 'unknown', primary: false });
  expect(await ask(foreign)).toEqual({ state: 'unknown', primary: false });
  expect(await ask(foreign, other)).toEqual({ state: 'ok', primary: true, egressPolicy: null });
  expect(await ask(install, other)).toEqual({ state: 'unknown', primary: false });
  expect(await ask(scopeId.parse(ulid()))).toEqual({ state: 'unknown', primary: false });
  // D-91's answer 4: the tenant's policy for the app rides on the answer for each of its scopes of the app, and no other tenant's.
  const policy = { deny: ['api.example.com'] };
  await host.admin.registerVertical(actor, { slug: 'acme/crm', name: 'CRM', source: 'cli' });
  await host.admin.setEgressPolicy!(actor, tenant, 'acme/crm', policy);
  for (const [scope, primary] of [[install, true], [preview, false], [fork, false]] as const) {
    expect(await ask(scope)).toEqual({ state: 'ok', primary, egressPolicy: policy });
  }
  expect(await ask(foreign, other)).toEqual({ state: 'ok', primary: true, egressPolicy: null });
  expect(await ask(foreign)).toEqual({ state: 'unknown', primary: false });
  // What the policy costs a call: nothing. One statement answers both, over the scope's row and its tenant's,
  // and a tenant with a policy reads as many rows as one without.
  const cost = (as: string, scope: string) => runInDurableObject(dir, (_i, state) => {
    const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
    const sql = { exec: (q: string, ...p: unknown[]) => { const c = state.storage.sql.exec(q, ...p); cursors.push(c); return c; } } as unknown as SqlStorage;
    expect(readGatedCaller(sql, { tenantId: as, scopeId: scope, app: 'acme/crm' }).state).toBe('ok');
    return { statements: cursors.length, rows: cursors.reduce((n, c) => n + c.rowsRead, 0) };
  });
  expect(await cost(tenant, install)).toEqual({ statements: 1, rows: 2 });
  expect(await cost(other, foreign)).toEqual({ statements: 1, rows: 2 });
  await host.admin.suspendScope(actor, tenant, install);
  expect(await ask(install)).toEqual({ state: 'inactive', primary: false });
});

it('a call naming a contract reaches the install the caller is bound to for it, with the members its running version offers (D-89)', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const [caller, home, second] = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
  const contract = '@acme/crm/notes@1';
  await host.admin.createTenant(actor, { id: tenant, slug: `peer-${tenant.toLowerCase()}`, name: 'Peer' });
  await host.admin.registerVertical(actor, { slug: 'acme/crm', name: 'CRM', source: 'cli' });
  const version = ulid();
  await host.admin.publishVersion(actor, await heldVersion({
    id: version, verticalSlug: 'acme/crm', version: `1.0.${version.toLowerCase()}`, manifestDigest: `m-${version}`, permissionDigest: 'p',
    migrationDigest: 'g', deploymentRef: `crm-${version.toLowerCase()}`,
    manifestJson: JSON.stringify({
      version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
      registry: { permissions: [], roles: [], entityGrants: [] },
      model: { offers: { [contract]: { operations: { list: { operation: 'crm/list-notes', input: { type: 'object' }, output: { type: 'object' } } } } } },
    }),
  }));
  await host.admin.admitVersion(actor, version);
  for (const [scope, vertical] of [[caller, 'acme/board-room'], [home, 'acme/crm'], [second, 'acme/crm']] as const) {
    await host.provisionScope(actor, { tenantId: tenant, scopeId: scope, vertical });
    await host.admin.activateScope(actor, tenant, scope);
    if (vertical === 'acme/crm') await host.admin.bindScopeVersion(actor, tenant, scope, version);
  }
  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  const read = () => dir.peerCallTarget(tenant, caller, 'acme/board-room', contract);
  // No binding for the contract: nothing is reached, not even the app's home scope a call by name would reach.
  expect((await read())).toMatchObject({ outcome: 'not-installed', target: null });
  // A binding made for no contract does not stand for one.
  await host.admin.setPeerBinding(actor, tenant, caller, 'acme/crm', second);
  expect((await read())).toMatchObject({ outcome: 'not-installed', target: null });
  await host.admin.setPeerBinding(actor, tenant, caller, 'acme/crm', second, [contract]);
  const bound = await read();
  expect(bound).toMatchObject({ outcome: 'resolved', target: { scope_id: second, vertical: 'acme/crm' }, operations: { list: 'crm/list-notes' } });
  // The published entry carries the members, so a router reading the model maps them as the directory would.
  expect(peerCallEntryOf({ tenantId: tenant, callerScopeId: caller, callerVertical: 'acme/board-room', vertical: contract }, {
    row: bound, source: { target: { serving_ref: null, version_ref: `crm-${version.toLowerCase()}` }, pinned: false },
  })).toMatchObject({ operations: { list: 'crm/list-notes' } });
  // A call by name carries no members: only a contract has them.
  expect(await dir.peerCallTarget(tenant, caller, 'acme/board-room', 'acme/crm')).not.toHaveProperty('operations');
  await host.admin.suspendScope(actor, tenant, second);
  expect((await read()).outcome).toBe('bound-unavailable');
});

/** One tenant where `acme/board` uses a contract that two apps offer, each with an install (D-89 Q2). */
async function twoOfferingApps() {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const contract = '@acme/notes@1';
  await host.admin.createTenant(actor, { id: tenant, slug: `peer-${tenant.toLowerCase()}`, name: 'Peer' });
  const live = async (vertical: string, extra: Record<string, unknown> = {}) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(actor, { tenantId: tenant, scopeId: s, vertical, ...extra });
    await host.admin.activateScope(actor, tenant, s);
    return s;
  };
  const offering = async (app: string) => {
    await host.admin.registerVertical(actor, { slug: app, name: app, source: 'cli' });
    const v = ulid();
    await host.admin.publishVersion(actor, await heldVersion({
      id: v, verticalSlug: app, version: `1.0.${v.toLowerCase()}`, manifestDigest: `m-${v}`, permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: `${app.replace('/', '-')}-${v.toLowerCase()}`,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
        registry: { permissions: [], roles: [], entityGrants: [] },
        model: { offers: { [contract]: { operations: { list: { operation: `${app}/list`, input: { type: 'object' }, output: { type: 'object' } } } } } },
      }),
    }));
    await host.admin.admitVersion(actor, v);
    const install = await live(app);
    await host.admin.bindScopeVersion(actor, tenant, install, v);
    return { install, version: v };
  };
  const board = await live('acme/board');
  const [a, b] = [await offering('acme/a-notes'), await offering('acme/b-notes')];
  const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;
  return { host, actor, tenant, contract, live, board, a, b, dir };
}

it('a contract call takes the live binding, whichever app sorts first, and two live ones are a conflict naming both (D-89)', async () => {
  const { host, actor, tenant, contract, board, a, b, dir } = await twoOfferingApps();
  const read = () => dir.peerCallTarget(tenant, board, 'acme/board', contract);
  // Bound to a's install, which is archived: its row is kept, invalidated, with the contract on it.
  await host.admin.setPeerBinding(actor, tenant, board, 'acme/a-notes', a.install, [contract]);
  await host.admin.archiveScope(actor, tenant, a.install);
  expect((await read()).outcome).toBe('bound-unavailable');
  // The use bound to b's install now: b is reached, though a sorts first and its row still lists the contract.
  await host.admin.setPeerBinding(actor, tenant, board, 'acme/b-notes', b.install, [contract]);
  expect(await read()).toMatchObject({ outcome: 'resolved', target: { scope_id: b.install }, operations: { list: 'acme/b-notes/list' } });
  // a returned and bound again beside b: two live bindings for one contract, and neither is reached.
  await host.admin.unarchiveScope(actor, tenant, a.install);
  await host.admin.setPeerBinding(actor, tenant, board, 'acme/a-notes', a.install, [contract]);
  const both = await read();
  expect(both).toMatchObject({ outcome: 'ambiguous', count: 2, target: null });
  expect(both.boundTo).toEqual([`acme/a-notes (install ${a.install})`, `acme/b-notes (install ${b.install})`]);
});

it("a named environment's contract call goes through its app's binding to that app's pair, only while environments are bound, and never to production (D-89, D-83)", { timeout: 30_000 }, async () => {
  const { host, actor, tenant, contract, live, board, a, dir } = await twoOfferingApps();
  const environment = async (vertical: string, install: ScopeId) => {
    const s = await live(vertical, { kind: 'preview', slug: previewScopeSlug(vertical, 'staging'), forkedFrom: install, forkedAt: new Date().toISOString() });
    await host.admin.defineEnvironment(actor, { tenantId: tenant, vertical, name: 'staging' });
    return s;
  };
  const boardStaging = await environment('acme/board', board);
  const aStaging = await environment('acme/a-notes', a.install);
  await host.admin.bindScopeVersion(actor, tenant, aStaging, a.version);
  await host.admin.setPeerBinding(actor, tenant, board, 'acme/a-notes', a.install, [contract]);
  const read = (environmentBindings: boolean) => runInDurableObject(dir, (_do, state) =>
    readPeerCallTarget(state.storage.sql, tenant, boardStaging, 'acme/board', contract, { environments: true, environmentBindings }).row);
  // Bound for it in production: staging reaches a's staging, with the members a's version there offers.
  expect(await read(true)).toMatchObject({
    caller: { state: 'ok', environment: 'staging' }, outcome: 'resolved', target: { scope_id: aStaging }, operations: { list: 'acme/a-notes/list' },
  });
  // Environments not bound for contracts: nothing, and never production's install in its place.
  expect(await read(false)).toMatchObject({ outcome: 'not-installed', target: null });
  // Production's binding cleared: staging reaches nothing either.
  await host.admin.setPeerBinding(actor, tenant, board, 'acme/a-notes', null);
  expect(await read(true)).toMatchObject({ outcome: 'not-installed', target: null });
});
