import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { errorCodeOf, permissionKey, platformActorId, principalId, scopeId, tenantId, type ScopeId, type ScopeLifecycle, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  CloudflareScopeHost,
  LIFECYCLE_EPOCH_SKEW_MS,
  LIFECYCLE_RETRY_FIRST_LOOK_MS,
  LIFECYCLE_TENANT_ASK_RELOOK_MS,
  TENANT_UNRECORDED_PER_PASS,
  type LifecycleDelegation,
  type LifecycleRetryItem,
  type LifecycleRetryOwner,
} from './test-host.js';
import { createRouteResolver } from '../src/route-resolver.js';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import router, { type Env } from '../../../apps/router/src/worker.js';
import { warmControlPlane } from './do-warmup.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

it('gates real directory resolution and router dispatch on lifecycle, restoring without rebind (#1713)', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const actor = platformActorId.parse(ulid());
  const principal = principalId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  const hostname = `lifecycle-${scope.toLowerCase()}.example.com`;
  await host.admin.createTenant(actor, { id: tenant, slug: `route-${tenant.toLowerCase()}`, name: 'Routing' });
  await host.provisionScope(actor, { tenantId: tenant, scopeId: scope, vertical: 'todo' });
  await host.admin.bindHostname(actor, {
    hostname, tenantId: tenant, scopeId: scope, surface: 'app', region: null, canonical: true,
  });
  await host.admin.setHostnameStatus(actor, hostname, 'active');
  const original = await host.admin.listHostnames(actor, { scopeId: scope });
  const resolve = createRouteResolver(env.CONTROL_PLANE);
  const fetch = vi.fn(async () => new Response('served'));
  const dispatch = vi.fn();
  const routerEnv = {
    CONTROL_PLANE: env.CONTROL_PLANE, WIRE_ROUTER_KEY: (await generateScopeStoreKeyPair()).privateKey,
    VERTICAL_TODO: { fetch }, DISPATCH: { get: dispatch },
  } as unknown as Env;
  const request = () => router.fetch(new Request(`https://${hostname}/`), routerEnv);
  const unknown = await router.fetch(new Request('https://unknown.example.com/'), routerEnv);
  const neutralBody = await unknown.text();
  const refused = async () => {
    fetch.mockClear();
    dispatch.mockClear();
    expect(await resolve(hostname)).toBeUndefined();
    const response = await request();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(neutralBody);
    expect(fetch).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    // `include`: an archived scope's platform name is kept, and left out of the plain list.
    expect(await host.admin.listHostnames(actor, { scopeId: scope, held: 'include' })).toEqual(original);
    await expect(host.getScope(principal, tenant, scope)).rejects.toThrow(/not active/);
  };
  const served = async () => {
    expect(await resolve(hostname)).toMatchObject({ tenantId: tenant, scopeId: scope, deploymentRef: null });
    expect(await (await request()).text()).toBe('served');
    expect(fetch).toHaveBeenCalled();
    await expect(host.getScope(principal, tenant, scope)).resolves.toBeDefined();
  };
  await refused(); // provisioning
  await host.admin.activateScope(actor, tenant, scope);
  await served();
  await host.admin.suspendScope(actor, tenant, scope);
  await refused();
  await host.admin.unsuspendScope(actor, tenant, scope);
  await served();
  await host.admin.setTenantStatus(actor, tenant, 'suspended');
  await refused();
  await host.admin.setTenantStatus(actor, tenant, 'active');
  await served();
  await host.admin.archiveScope(actor, tenant, scope);
  await refused();
  expect(await host.admin.listHostnames(actor, { scopeId: scope })).toEqual([]);
});

/**
 * #1713's delivery half, against the real directory DO: a transition moves the directory and then
 * delivers the scope's lifecycle to the deployment serving it, here a CP-LESS host on the same
 * scope namespace, which is what holds the scope's own work. A tenant transition fans out to every
 * hosted scope under it. A delivery that does not land never refuses the lever: it is an
 * ops-failure row, and the heal sweep delivers again until a receipt matches the directory.
 */
describe('the platform delivers a scope lifecycle to the deployment serving it (#1713)', () => {
  const actor = platformActorId.parse(ulid());
  const owner = principalId.parse(ulid());
  const deliveries: { scopeId: string; scope: string; tenant: string; lifecycle: ScopeLifecycle }[] = [];
  /** Every delivery the host sent, landed or not. */
  const sent: string[] = [];
  let failing = false;
  let failText = 'deployment unreachable';
  const deployment = () => new CloudflareScopeHost({ scope: env.SCOPE });
  const lifecycleDelegation: LifecycleDelegation = {
    deliver: async ({ scopeId: s, lifecycle }) => {
      sent.push(s);
      if (failing) throw new Error(failText);
      deliveries.push({ scopeId: s, scope: lifecycle.scope, tenant: lifecycle.tenant, lifecycle });
      return deployment().setLifecycleLocal(s, lifecycle);
    },
  };
  // A directory of this suite's own (#1899's pattern): the host addresses 'control-plane', and
  // this resolves it to a fresh directory object, so the restore cases below replace nothing
  // another suite reads, and the epoch starts at 0 whatever ran before.
  let directoryName = `lifecycle-delivery-${ulid()}`;
  const directory = {
    idFromName: () => env.CONTROL_PLANE.idFromName(directoryName),
    get: (id: DurableObjectId) => env.CONTROL_PLANE.get(id),
  } as unknown as DurableObjectNamespace;
  const platform = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: directory, lifecycleDelegation });
  beforeAll(() => warmControlPlane(directory));
  const USE = permissionKey.parse('perm:use');

  const activations = new Map<ScopeId, string[]>();
  const deliveredTo = (s: ScopeId) => deliveries.filter((d) => d.scopeId === s).map((d) => `${d.scope}/${d.tenant}`);
  const tenantOf = async () => {
    const t = tenantId.parse(ulid());
    await platform().admin.createTenant(actor, { id: t, slug: `life-${t.toLowerCase()}`, name: 'Lifecycle' });
    return t;
  };
  const hosted = async (t: TenantId, vertical: string | null = 'todo') => {
    const s = scopeId.parse(ulid());
    await platform().provisionScope(actor, { tenantId: t, scopeId: s, ...(vertical ? { vertical } : {}) });
    await platform().admin.activateScope(actor, t, s);
    await deployment().provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'office-admin', permissions: [USE], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });
    // Activation is a transition too. Counted from here, whatever it delivered: before any
    // restore it delivers nothing (the first test pins that), after one it delivers once.
    activations.set(s, deliveredTo(s));
    deliveries.splice(0, deliveries.length, ...deliveries.filter((d) => d.scopeId !== s));
    return s;
  };
  const servedHere = (t: TenantId, s: ScopeId) => deployment().getScope(owner, t, s);

  it('a suspend reaches the deployment, which then refuses in the directory\'s words; unsuspend lifts it', async () => {
    const t = await tenantOf();
    const s = await hosted(t);
    // A directory never restored: the activation of a live scope posts nothing, so a deployment
    // built before the route logs nothing for it.
    expect(activations.get(s)).toEqual([]);
    await platform().admin.suspendScope(actor, t, s);
    expect(deliveredTo(s)).toEqual(['suspended/active']);
    await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
    await platform().admin.unsuspendScope(actor, t, s);
    expect(deliveredTo(s)).toEqual(['suspended/active', 'active/active']);
    await expect(servedHere(t, s)).resolves.toBeDefined();
    // Converged: the receipt matches the directory, so the heal sweep has nothing for it.
    await platform().healLifecycles(actor, { limit: 1000 });
    expect(deliveredTo(s)).toEqual(['suspended/active', 'active/active']);
  });

  it('the receipt is what stops a re-delivery: an archived scope, delivered once, is not delivered again', async () => {
    const t = await tenantOf();
    const s = await hosted(t);
    await platform().admin.archiveScope(actor, t, s);
    expect(deliveredTo(s)).toEqual(['archived/active']);
    await platform().healLifecycles(actor, { limit: 1000 });
    await platform().healLifecycles(actor, { limit: 1000 });
    expect(deliveredTo(s)).toEqual(['archived/active']);
    await expect(servedHere(t, s)).rejects.toThrow(/scope not active \(status: archived\)/);
  });

  it("a tenant's transition fans out to every hosted scope under it, and to nothing else", async () => {
    const t = await tenantOf();
    const a = await hosted(t);
    const b = await hosted(t);
    const bare = await hosted(t, null); // no vertical: no deployment serves it
    const other = await hosted(await tenantOf());
    await platform().admin.setTenantStatus(actor, t, 'suspended');
    expect(deliveredTo(a)).toEqual(['active/suspended']);
    expect(deliveredTo(b)).toEqual(['active/suspended']);
    expect(deliveredTo(bare)).toEqual([]);
    expect(deliveredTo(other)).toEqual([]);
    await expect(servedHere(t, a)).rejects.toThrow(`tenant not active (status: suspended): ${t}`);
    await expect(servedHere(t, b)).rejects.toThrow(/tenant not active/);
    await platform().admin.setTenantStatus(actor, t, 'active');
    expect(deliveredTo(a)).toEqual(['active/suspended', 'active/active']);
    await expect(servedHere(t, b)).resolves.toBeDefined();
  });

  it('a delivery that does not land never refuses the lever: an ops-failure row, then the heal sweep delivers', async () => {
    const t = await tenantOf();
    const s = await hosted(t);
    failing = true;
    try {
      await platform().admin.suspendScope(actor, t, s); // resolves: the directory moved
    } finally {
      failing = false;
    }
    expect((await platform().admin.getScopeRecord(actor, t, s))?.status).toBe('suspended');
    // The tenant's row and staff's row beside it (#2554).
    const failures = await platform().admin.listOpsFailures(actor, { scopeId: s });
    expect(failures.map((f) => [f.operation, f.stage, f.tenantId])).toEqual([
      ['scope.lifecycle', 'deliver', t],
      ['scope.lifecycle', 'deliver', null],
    ]);
    // The gap the sweep exists for: the deployment still runs the scope.
    await expect(servedHere(t, s)).resolves.toBeDefined();

    const healed = await platform().healLifecycles(actor, { limit: 1000 });
    expect(healed.failed).toBe(0);
    expect(deliveredTo(s)).toEqual(['suspended/active']);
    await expect(servedHere(t, s)).rejects.toThrow(/scope not active \(status: suspended\)/);

    // A held scope is delivered again on every pass: what puts a hold back on a store a carry or
    // a restore landed without it.
    await platform().healLifecycles(actor, { limit: 1000 });
    expect(deliveredTo(s)).toEqual(['suspended/active', 'suspended/active']);
  });

  it("#2554: a failed delivery's throw is staff's row only; the scope's tenant reads what happened and the platform's reference", async () => {
    const t = await tenantOf();
    const other = await tenantOf();
    const s = await hosted(t);
    const upstream = `cf${ulid().toLowerCase()}`;
    const foreign = `tenant ${other} scope ${scopeId.parse(ulid())}: something private; reference = ${upstream}`;
    failing = true;
    failText = foreign;
    try {
      await platform().admin.suspendScope(actor, t, s);
    } finally {
      failing = false;
      failText = 'deployment unreachable';
    }
    const [mine, ...more] = await platform().admin.listOpsFailures(actor, { tenantId: t, scopeId: s });
    expect(more).toEqual([]);
    expect(mine).toMatchObject({ operation: 'scope.lifecycle', stage: 'deliver', tenantId: t, scopeId: s });
    expect(mine!.reference).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(mine!.message).toBe(
      'the lifecycle (scope suspended, tenant active) did not reach the deployment serving this scope; ' +
        `the heal sweep will deliver it again (reference ${mine!.reference})`,
    );
    for (const text of [other, 'something private', upstream]) expect(JSON.stringify(mine)).not.toContain(text);
    // The other tenant has no row of it, and an exact search by the upstream id finds nothing.
    expect(await platform().admin.listOpsFailures(actor, { tenantId: other })).toEqual([]);
    expect(await platform().admin.listOpsFailures(actor, { tenantId: t, reference: upstream })).toEqual([]);
    // Staff: the pair by either id, and the throw on the row with no tenant, its marker first.
    for (const reference of [mine!.reference!, upstream]) {
      const pair = await platform().admin.listOpsFailures(actor, { reference, referenceInText: true });
      expect(pair.map((f) => f.tenantId)).toEqual([t, null]);
      expect(pair[1]!.reference).toBe(mine!.reference);
      expect(pair[1]!.message).toBe(
        `[upstream reference = ${upstream}] the lifecycle (scope suspended, tenant active) did not reach the deployment ` +
          `serving this scope; the heal sweep will deliver it again: ${foreign}`,
      );
    }
    await platform().healLifecycles(actor, { limit: 1000 });
  });

  describe('#3119: a scope whose delivery keeps failing backs off, and files one row per error', () => {
    const failureOf = (s: ScopeId) =>
      runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) =>
        state.storage.sql.exec('SELECT failures, retry_at FROM scope_lifecycle_failures WHERE scope_id = ?', s).toArray()[0] as
          | { failures: number; retry_at: string }
          | undefined,
      );
    const waitOver = (s: ScopeId) =>
      runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
        state.storage.sql.exec("UPDATE scope_lifecycle_failures SET retry_at = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?", s);
      });
    const rowsOf = async (t: TenantId, s: ScopeId) => (await platform().admin.listOpsFailures(actor, { tenantId: t, scopeId: s })).length;
    const sentTo = (s: ScopeId) => sent.filter((x) => x === s).length;
    /** A held scope whose deployment refuses every delivery: the transition's failure, then the heal's. */
    const stuck = async () => {
      const t = await tenantOf();
      const s = await hosted(t);
      failing = true;
      await platform().admin.suspendScope(actor, t, s);
      await platform().healLifecycles(actor, { limit: 1000 });
      return { t, s };
    };

    it('the first failure is retried on the next pass, a repeat waits and files nothing, a new error files', async () => {
      try {
        const { t, s } = await stuck();
        expect(sentTo(s)).toBe(2);
        expect(await rowsOf(t, s)).toBe(1);
        expect(await failureOf(s)).toMatchObject({ failures: 2 });
        expect(Date.parse((await failureOf(s))!.retry_at)).toBeGreaterThan(Date.now());
        // Backing off: the held scope is not delivered to, though a hold is delivered every pass.
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(sentTo(s)).toBe(2);
        // The wait over, the same error is counted again and still files nothing.
        await waitOver(s);
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(sentTo(s)).toBe(3);
        expect(await failureOf(s)).toMatchObject({ failures: 3 });
        expect(await rowsOf(t, s)).toBe(1);
        // Another error is news.
        await waitOver(s);
        failText = 'deployment answered 500';
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(await rowsOf(t, s)).toBe(2);
        // A delivery that lands drops the count; the hold is delivered every pass again.
        failing = false;
        await waitOver(s);
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(await failureOf(s)).toBeUndefined();
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(deliveredTo(s)).toEqual(['suspended/active', 'suspended/active']);
      } finally {
        failing = false;
        failText = 'deployment unreachable';
      }
    });

    it('a fork carrying an expiry files a standing failure once, across transitions, until its error changes', async () => {
      try {
        const { t, s } = await stuck();
        await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
          state.storage.sql.exec(
            "UPDATE scopes SET forked_from = ?, expires_at = '2999-01-01T00:00:00.000Z' WHERE scope_id = ?",
            scopeId.parse(ulid()),
            s,
          );
        });
        expect(await rowsOf(t, s)).toBe(1);
        // A transition wants a newer receipt: delivered at once, failed the same way, not filed again.
        await platform().admin.setTenantStatus(actor, t, 'suspended');
        expect(await failureOf(s)).toMatchObject({ failures: 1 });
        expect(await rowsOf(t, s)).toBe(1);
        // Had that row's write failed, the error is not on the ledger: the next transition files it.
        await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
          state.storage.sql.exec('DELETE FROM _substrat_ops_failures WHERE scope_id = ?', s);
        });
        await platform().admin.setTenantStatus(actor, t, 'active');
        expect(await rowsOf(t, s)).toBe(1);
        // A delivery lands, ending the streak; the same error comes back and its row's write fails. The
        // row from before the landing acknowledges nothing now: the next transition files the error.
        failing = false;
        await waitOver(s);
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(await failureOf(s)).toBeUndefined();
        failing = true;
        await platform().admin.setTenantStatus(actor, t, 'suspended');
        expect(await rowsOf(t, s)).toBe(2);
        await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
          state.storage.sql.exec(
            'DELETE FROM _substrat_ops_failures WHERE scope_id = ? AND at >= (SELECT first_at FROM scope_lifecycle_failures WHERE scope_id = ?)',
            s,
            s,
          );
        });
        expect(await rowsOf(t, s)).toBe(1);
        await platform().admin.setTenantStatus(actor, t, 'active');
        expect(await rowsOf(t, s)).toBe(2);
        // Another error is still news.
        await waitOver(s);
        failText = 'deployment answered 500';
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(await rowsOf(t, s)).toBe(3);
        // The first error again, on the same receipt: a new streak. Its row's write fails, and the row the
        // first error left before the change acknowledges nothing: the next transition files it.
        await waitOver(s);
        failText = 'deployment unreachable';
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(await rowsOf(t, s)).toBe(4);
        await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
          state.storage.sql.exec(
            'DELETE FROM _substrat_ops_failures WHERE scope_id = ? AND at = (SELECT MAX(at) FROM _substrat_ops_failures WHERE scope_id = ?)',
            s,
            s,
          );
        });
        await platform().admin.setTenantStatus(actor, t, 'suspended');
        expect(await rowsOf(t, s)).toBe(4);
      } finally {
        failing = false;
        failText = 'deployment unreachable';
      }
    });

    it('a transition, or another deployment serving the scope, is delivered without waiting', async () => {
      try {
        // The tenant's suspension wants another receipt; its own fan-out delivers it.
        const { t, s } = await stuck();
        failing = false;
        await platform().admin.setTenantStatus(actor, t, 'suspended');
        expect(deliveredTo(s)).toEqual(['suspended/suspended']);
        expect(await failureOf(s)).toBeUndefined();

        const { s: s2 } = await stuck();
        failing = false;
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(sentTo(s2)).toBe(2);
        // A push that re-points the scope's script.
        await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
          state.storage.sql.exec("UPDATE scopes SET serving_ref = 'todo-redeployed' WHERE scope_id = ?", s2);
        });
        await platform().healLifecycles(actor, { limit: 1000 });
        expect(deliveredTo(s2)).toEqual(['suspended/active']);
      } finally {
        failing = false;
      }
    });
  });

  it('every transition delivers a strictly newer revision, counted in the directory', async () => {
    const t = await tenantOf();
    const s = await hosted(t);
    await platform().admin.suspendScope(actor, t, s);
    await platform().admin.setTenantStatus(actor, t, 'suspended');
    await platform().admin.unsuspendScope(actor, t, s);
    await platform().admin.setTenantStatus(actor, t, 'active');
    const revs = deliveries.filter((d) => d.scopeId === s).map((d) => d.lifecycle.revision);
    // activate made the scope revision 1; each change after it moves exactly its own counter
    expect(revs).toEqual([
      { epoch: 0, scope: 2, tenant: 0 },
      { epoch: 0, scope: 2, tenant: 1 },
      { epoch: 0, scope: 3, tenant: 1 },
      { epoch: 0, scope: 3, tenant: 2 },
    ]);
  });

  it("Codex's repro end to end: the suspend's delivery replayed after the unsuspend's is refused", async () => {
    const t = await tenantOf();
    const s = await hosted(t);
    await platform().admin.suspendScope(actor, t, s);
    const suspendDelivery = deliveries.filter((d) => d.scopeId === s).at(-1)!.lifecycle;
    await platform().admin.unsuspendScope(actor, t, s);
    // The overlapping push the review reproduced: the older one lands last.
    expect((await deployment().setLifecycleLocal(s, suspendDelivery)).applied).toBe(false);
    await expect(servedHere(t, s)).resolves.toBeDefined();
    // Converged: nothing for the heal sweep to redo.
    const before = deliveredTo(s).length;
    await platform().healLifecycles(actor, { limit: 1000 });
    expect(deliveredTo(s)).toHaveLength(before);
  });

  it('interleaved tenant and scope changes replayed in reverse settle on the latest', async () => {
    const t = await tenantOf();
    const s = await hosted(t);
    await platform().admin.setTenantStatus(actor, t, 'suspended');
    await platform().admin.suspendScope(actor, t, s);
    await platform().admin.setTenantStatus(actor, t, 'active');
    const sent = deliveries.filter((d) => d.scopeId === s).map((d) => d.lifecycle);
    for (const late of [...sent].reverse().slice(1)) {
      expect((await deployment().setLifecycleLocal(s, late)).applied).toBe(false);
    }
    // held by the scope's own suspension, not the lifted tenant's
    await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
    await platform().admin.unsuspendScope(actor, t, s);
    await expect(servedHere(t, s)).resolves.toBeDefined();
  });

  /**
   * A directory restore (`restoreDirectory` → `importDump`) rolls the directory's lifecycle
   * counters back with everything else. Each restore mints a newer epoch, so the restored
   * directory's deliveries outrank whatever the replaced history delivered, and the heal pass
   * re-converges every hosted scope on what the directory now says — in BOTH directions.
   */
  describe('after a directory restore, the heal converges on the restored directory', () => {
    const restoreTo = async (dump: Awaited<ReturnType<ReturnType<typeof platform>['admin']['exportDirectory']>>) => {
      await platform().admin.restoreDirectory(actor, dump);
      await platform().healLifecycles(actor, { limit: 1000 });
    };

    it('a scope live in its deployment, restored to a directory that says suspended, is held', async () => {
      const t = await tenantOf();
      const s = await hosted(t);
      await platform().admin.suspendScope(actor, t, s);
      const suspendedCopy = await platform().admin.exportDirectory(actor);
      await platform().admin.unsuspendScope(actor, t, s); // the deployment now holds active, at a HIGHER counter
      await expect(servedHere(t, s)).resolves.toBeDefined();
      await restoreTo(suspendedCopy);
      await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
      expect(deliveredTo(s).at(-1)).toBe('suspended/active');
    });

    it('a scope held in its deployment, restored to a directory that says active, runs again', async () => {
      const t = await tenantOf();
      const s = await hosted(t);
      const liveCopy = await platform().admin.exportDirectory(actor);
      await platform().admin.suspendScope(actor, t, s);
      await expect(servedHere(t, s)).rejects.toThrow(/not active/);
      await restoreTo(liveCopy);
      await expect(servedHere(t, s)).resolves.toBeDefined();
    });

    it('a scope with NO receipt in the restored copy (activated silently, before any restore) still converges', async () => {
      // A directory never restored, so the activation posts nothing and leaves no receipt.
      const kept = directoryName;
      directoryName = `lifecycle-fresh-${ulid()}`;
      try {
        await warmControlPlane(directory);
        const t = await tenantOf();
        const s = await hosted(t);
        expect(activations.get(s)).toEqual([]);
        const copy = await platform().admin.exportDirectory(actor); // no receipt row for s
        await platform().admin.suspendScope(actor, t, s);
        await expect(servedHere(t, s)).rejects.toThrow(/not active/);
        await restoreTo(copy);
        // the copy says active and holds no receipt: after a restore, that is drift
        await expect(servedHere(t, s)).resolves.toBeDefined();
      } finally {
        directoryName = kept;
      }
    });

    it('a restore that leaves the statuses as they were still re-converges, so later transitions land', async () => {
      const t = await tenantOf();
      const s = await hosted(t);
      const copy = await platform().admin.exportDirectory(actor); // active, low counters
      await platform().admin.suspendScope(actor, t, s);
      await platform().admin.unsuspendScope(actor, t, s); // active again, higher counters
      await restoreTo(copy);
      const healed = deliveries.filter((d) => d.scopeId === s).at(-1)!.lifecycle;
      expect(healed.scope).toBe('active');
      expect(healed.revision.epoch).toBeGreaterThan(0);
      // The suspend after the restore carries a LOWER scope counter than the deployment saw
      // before it; the newer epoch is what lets it land.
      await platform().admin.suspendScope(actor, t, s);
      await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
    });

    /**
     * Codex round 2: a restore onto a FRESH directory object has only the clock as its floor, and
     * the epoch a scope already holds may be ahead of it (the old directory ran on a fast clock, or
     * restored in the same millisecond). The scope refuses the new directory as older; the
     * directory then learns past the held epoch and delivers again, so it converges anyway.
     */
    describe('a fresh-directory restore behind an epoch the scope already holds', () => {
      /** Restore `copy` onto a brand-new directory object, run `between`, then heal; restores the suite's directory after. */
      const ontoFresh = async (copy: Parameters<typeof restoreTo>[0], between: () => Promise<void> = async () => {}) => {
        const kept = directoryName;
        directoryName = `lifecycle-fresh-${ulid()}`;
        await warmControlPlane(directory);
        await platform().admin.restoreDirectory(actor, copy);
        await between();
        await platform().healLifecycles(actor, { limit: 1000 });
        return () => {
          directoryName = kept;
        };
      };
      const farAhead = (state: { scope: 'active' | 'suspended' }, epoch: number) => ({
        scope: state.scope,
        tenant: 'active' as const,
        at: '2026-10-01T00:00:00.000Z' as ScopeLifecycle['at'],
        revision: { epoch, scope: 50, tenant: 50 },
      });

      it('the directory says suspended: the hold reaches a scope holding a higher epoch as active', async () => {
        const t = await tenantOf();
        const s = await hosted(t);
        await platform().admin.suspendScope(actor, t, s);
        const copy = await platform().admin.exportDirectory(actor);
        // The old history delivered active at an epoch a backward clock will not reach.
        await deployment().setLifecycleLocal(s, farAhead({ scope: 'active' }, Date.now() + 60 * 60 * 1000));
        await expect(servedHere(t, s)).resolves.toBeDefined();
        const back = await ontoFresh(copy);
        try {
          await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
        } finally {
          back();
        }
      });

      it('the directory says active: the lift reaches a scope holding a higher epoch as suspended', async () => {
        const t = await tenantOf();
        const s = await hosted(t);
        const copy = await platform().admin.exportDirectory(actor);
        await deployment().setLifecycleLocal(s, farAhead({ scope: 'suspended' }, Date.now() + 60 * 60 * 1000));
        await expect(servedHere(t, s)).rejects.toThrow(/not active/);
        const back = await ontoFresh(copy);
        try {
          await expect(servedHere(t, s)).resolves.toBeDefined();
        } finally {
          back();
        }
      });

      it('two restores in the same millisecond: an EQUAL epoch with other counters converges too', async () => {
        const t = await tenantOf();
        const s = await hosted(t);
        await platform().admin.suspendScope(actor, t, s);
        const copy = await platform().admin.exportDirectory(actor);
        const back = await ontoFresh(copy, async () => {
          // the other history minted the very same epoch and delivered active at higher counters
          const [row] = (await (env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(directoryName)) as unknown as {
            lifecycleTargets(f: object): Promise<{ epoch: number }[]>;
          }).lifecycleTargets({ scopeId: s })) as { epoch: number }[];
          await deployment().setLifecycleLocal(s, farAhead({ scope: 'active' }, row!.epoch));
        });
        try {
          await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
        } finally {
          back();
        }
      });

      it('a forged epoch far past the clock is never raised to: an ops failure, the directory unmoved', async () => {
        const t = await tenantOf();
        const s = await hosted(t);
        await platform().admin.suspendScope(actor, t, s);
        const copy = await platform().admin.exportDirectory(actor);
        const forged = Number.MAX_SAFE_INTEGER - 1;
        await deployment().setLifecycleLocal(s, farAhead({ scope: 'active' }, forged));
        const back = await ontoFresh(copy);
        try {
          const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(directoryName)) as unknown as {
            lifecycleTargets(f: object): Promise<{ epoch: number }[]>;
          };
          const [row] = await dir.lifecycleTargets({ scopeId: s });
          // No raise toward the forged value: whatever the restored copy's other scopes legitimately
          // taught this directory, its epoch stays within the skew of the clock.
          expect(row!.epoch).toBeLessThanOrEqual(Date.now() + LIFECYCLE_EPOCH_SKEW_MS);
          const failures = await platform().admin.listOpsFailures(actor, { scopeId: s });
          expect(failures.map((f) => f.stage)).toContain('foreign-epoch');
        } finally {
          back();
        }
      });

      it('a held epoch within the skew (a clock somewhat ahead) is raised past, and the scope converges', async () => {
        const t = await tenantOf();
        const s = await hosted(t);
        await platform().admin.suspendScope(actor, t, s);
        const copy = await platform().admin.exportDirectory(actor);
        const ahead = Date.now() + LIFECYCLE_EPOCH_SKEW_MS / 2;
        await deployment().setLifecycleLocal(s, farAhead({ scope: 'active' }, ahead));
        const back = await ontoFresh(copy);
        try {
          const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(directoryName)) as unknown as {
            lifecycleTargets(f: object): Promise<{ epoch: number }[]>;
          };
          expect((await dir.lifecycleTargets({ scopeId: s }))[0]!.epoch).toBeGreaterThan(ahead);
          await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
        } finally {
          back();
        }
      });

      it('a directory never restored does not raise over a foreign epoch at all', async () => {
        const kept = directoryName;
        directoryName = `lifecycle-never-${ulid()}`;
        try {
          await warmControlPlane(directory);
          const t = await tenantOf();
          const s = await hosted(t);
          await deployment().setLifecycleLocal(s, farAhead({ scope: 'active' }, 5));
          await platform().admin.suspendScope(actor, t, s); // epoch 0 delivery, refused as older
          const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(directoryName)) as unknown as {
            lifecycleTargets(f: object): Promise<{ epoch: number }[]>;
          };
          expect((await dir.lifecycleTargets({ scopeId: s }))[0]!.epoch).toBe(0);
          expect((await platform().admin.listOpsFailures(actor, { scopeId: s })).map((f) => f.stage)).toContain('foreign-epoch');
        } finally {
          directoryName = kept;
        }
      });

      it('the raise only ever moves the epoch up, whatever order concurrent heals learn in', async () => {
        const dir = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`lifecycle-raise-${ulid()}`)) as unknown as {
          raiseLifecycleEpoch(atLeast: number): Promise<number>;
        };
        expect(await dir.raiseLifecycleEpoch(10)).toBe(10);
        expect(await dir.raiseLifecycleEpoch(7)).toBe(10);
        const raced = await Promise.all([dir.raiseLifecycleEpoch(12), dir.raiseLifecycleEpoch(11), dir.raiseLifecycleEpoch(13)]);
        expect(Math.max(...raced)).toBe(13);
        expect(await dir.raiseLifecycleEpoch(0)).toBe(13);
      });
    });

    it("Codex's late pass, within one environment: a heal that read BEFORE a restore delivers after it, and the restored state wins", async () => {
      const t = await tenantOf();
      const s = await hosted(t);
      await platform().admin.suspendScope(actor, t, s);
      const copy = await platform().admin.exportDirectory(actor); // says suspended
      await platform().admin.unsuspendScope(actor, t, s);
      // The rows an in-flight heal read before the restore: they say active, at the old epoch.
      const real = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(directoryName)) as unknown as {
        lifecycleTargets(f: object): Promise<unknown[]>;
      };
      // Read while the unsuspend's delivery was still in flight, before its receipt landed, so the
      // late pass has something to deliver.
      const stale = ((await real.lifecycleTargets({ scopeId: s })) as Record<string, unknown>[]).map((r) => ({
        ...r,
        delivered: null,
      }));
      await restoreTo(copy); // the directory (the same object) is the restored history now: suspended
      await expect(servedHere(t, s)).rejects.toThrow(/not active/);
      // The late pass: its FIRST read is the stale one, everything after is the live store.
      let first = true;
      const lateDirectory = {
        idFromName: directory.idFromName,
        get: (id: DurableObjectId) =>
          new Proxy(env.CONTROL_PLANE.get(id) as object, {
            get: (target, prop) =>
              prop === 'lifecycleTargets' && first
                ? async () => ((first = false), stale)
                : (Reflect.get(target, prop) as unknown),
          }),
      } as unknown as DurableObjectNamespace;
      await new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: lateDirectory, lifecycleDelegation }).healLifecycles(actor, {
        limit: 1000,
      });
      // It delivered active at the old epoch, was refused, raised past what the scope holds, re-read
      // the CURRENT store and delivered that: the restored suspension stands.
      expect(first).toBe(false);
      const last = deliveries.filter((d) => d.scopeId === s).slice(-2);
      expect(last.map((d) => d.scope)).toEqual(['active', 'suspended']); // the stale try, then the live re-read
      await expect(servedHere(t, s)).rejects.toThrow(`scope not active (status: suspended): ${s}`);
      // and the restored directory's own heal finds nothing to undo
      await platform().healLifecycles(actor, { limit: 1000 });
      await expect(servedHere(t, s)).rejects.toThrow(/not active/);
    });

    it('each restore mints an epoch newer than the last, and a second heal has nothing to redo', async () => {
      const t = await tenantOf();
      const s = await hosted(t);
      await platform().admin.suspendScope(actor, t, s);
      const copy = await platform().admin.exportDirectory(actor);
      await restoreTo(copy);
      const first = deliveries.filter((d) => d.scopeId === s).at(-1)!.lifecycle.revision.epoch;
      await restoreTo(copy);
      const second = deliveries.filter((d) => d.scopeId === s).at(-1)!.lifecycle.revision.epoch;
      expect(second).toBeGreaterThan(first);
      const settled = deliveredTo(s).length;
      await platform().healLifecycles(actor, { limit: 1000 });
      // held scopes are re-delivered every pass by design; the receipt now matches, and the
      // delivery is refused as equal rather than moving anything
      expect(deliveredTo(s).length).toBe(settled + 1);
      await expect(servedHere(t, s)).rejects.toThrow(/not active/);
    });
  });

  it('the next case along: a failed UNsuspend is healed too, so a scope never stays held after the directory lifts it', async () => {
    const t = await tenantOf();
    const s = await hosted(t);
    await platform().admin.suspendScope(actor, t, s);
    failing = true;
    try {
      await platform().admin.unsuspendScope(actor, t, s);
    } finally {
      failing = false;
    }
    await expect(servedHere(t, s)).rejects.toThrow(/not active/); // fail-closed until healed
    await platform().healLifecycles(actor, { limit: 1000 });
    expect(deliveredTo(s)).toEqual(['suspended/active', 'active/active']);
    await expect(servedHere(t, s)).resolves.toBeDefined();
  });
});

/**
 * #2016's convergence, against the real directory DO: the heal asks every served scope whether it
 * holds a record of its tenant, a copy (a preview, a fork) as much as a primary — no push reconciles
 * a copy, and an active copy in a never-restored directory takes no lifecycle delivery otherwise —
 * and keeps asking until it answers that it does. The delivery carries the directory's tenant, as
 * the shared control plane's does (`lifecycleDelegationOver`).
 */
describe('the heal asks every served scope for its tenant record until it holds one (#2016)', () => {
  const actor = platformActorId.parse(ulid());
  const owner = principalId.parse(ulid());
  const USE = permissionKey.parse('perm:use');
  const asked: string[] = [];
  const deployment = () => new CloudflareScopeHost({ scope: env.SCOPE });
  const lifecycleDelegation: LifecycleDelegation = {
    deliver: async ({ tenantId: t, scopeId: s, lifecycle }) => {
      asked.push(s);
      return deployment().setLifecycleLocal(s, lifecycle, t);
    },
  };
  const directoryName = `tenant-record-${ulid()}`;
  const directory = {
    idFromName: () => env.CONTROL_PLANE.idFromName(directoryName),
    get: (id: DurableObjectId) => env.CONTROL_PLANE.get(id),
  } as unknown as DurableObjectNamespace;
  const platform = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: directory, lifecycleDelegation });
  beforeAll(() => warmControlPlane(directory));

  const sql = (s: ScopeId, q: string) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_i, state) => state.storage.sql.exec(q).toArray());
  const receiptOf = async (s: ScopeId) =>
    ((await sql(s, `SELECT value FROM _substrat_meta WHERE key = 'provisioned_for'`))[0] as { value: string } | undefined)?.value ?? null;
  const recordedInDirectory = (s: ScopeId) =>
    runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) =>
      (state.storage.sql.exec('SELECT tenant_recorded FROM scope_lifecycle_receipts WHERE scope_id = ?', s).toArray()[0] as
        | { tenant_recorded: number | null }
        | undefined)?.tenant_recorded ?? null,
    );
  const askedFor = (s: ScopeId) => asked.filter((x) => x === s).length;

  /** A served preview fork of a live install, whose deployment storage holds data and grants but
   *  no tenant record and no role rows — what a copy loaded from a world that keeps roles elsewhere
   *  leaves, and what no push reconcile and no lifecycle transition would ever reach. */
  const unrecordedCopy = async () => {
    const t = tenantId.parse(ulid());
    await platform().admin.createTenant(actor, { id: t, slug: `rec-${t.toLowerCase()}`, name: 'Record' });
    const install = scopeId.parse(ulid());
    await platform().provisionScope(actor, { tenantId: t, scopeId: install, vertical: 'todo' });
    await platform().admin.activateScope(actor, t, install);
    const copy = scopeId.parse(ulid());
    await platform().provisionScope(actor, { tenantId: t, scopeId: copy, vertical: 'todo', kind: 'preview', forkedFrom: install });
    await platform().admin.activateScope(actor, t, copy);
    await deployment().provisionScopeLocal({
      tenantId: t,
      scopeId: copy,
      owner,
      roles: [{ key: 'office-admin', permissions: [USE], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });
    await sql(copy, `DELETE FROM _substrat_meta WHERE key = 'provisioned_for'`);
    await sql(copy, 'DELETE FROM _substrat_roles');
    expect(await receiptOf(copy)).toBeNull();
    // Activation of a live scope in a never-restored directory posted nothing: nothing has asked.
    expect(askedFor(copy)).toBe(0);
    return { t, copy };
  };

  it('a role-free active copy is asked by the heal, records the directory\'s tenant, and is not asked again', async () => {
    const { t, copy } = await unrecordedCopy();
    const foreign = tenantId.parse(ulid());
    const door = (x: TenantId) => deployment().attachments(owner, x, copy).then(() => undefined, (e: unknown) => e);
    // Before: nothing to hold the pair against, so the door refuses every tenant, its own too (#2035).
    expect(errorCodeOf(await door(t))).toBe('not_found');
    await platform().healLifecycles(actor);
    expect(askedFor(copy)).toBe(1);
    expect(await receiptOf(copy)).toBe(t);
    expect(await recordedInDirectory(copy)).toBe(1);
    // After: its tenant gets past the door, and the foreign one is refused.
    expect(errorCodeOf(await door(t))).not.toBe('not_found');
    expect(errorCodeOf(await door(foreign))).toBe('not_found');
    // Converged: the next pass leaves it alone.
    await platform().healLifecycles(actor);
    expect(askedFor(copy)).toBe(1);
  });

  it('a scope that cannot record yet (its deployment holds nothing) is asked again on the next pass', async () => {
    const t = tenantId.parse(ulid());
    await platform().admin.createTenant(actor, { id: t, slug: `rec-${t.toLowerCase()}`, name: 'Record' });
    const empty = scopeId.parse(ulid());
    await platform().provisionScope(actor, { tenantId: t, scopeId: empty, vertical: 'todo' });
    await platform().admin.activateScope(actor, t, empty);
    // This suite's directory and deployment share one scope namespace, so the directory's own
    // provision seated grants into the store; a load of nothing leaves the deployment's store empty.
    await deployment().restoreScopeLocal(empty, []);
    await platform().healLifecycles(actor);
    expect(askedFor(empty)).toBe(1);
    expect(await receiptOf(empty)).toBeNull();
    expect(await recordedInDirectory(empty)).toBe(0);
    await platform().healLifecycles(actor);
    expect(askedFor(empty)).toBe(2);
  });
});

/**
 * #2016, Codex #2033 r3: the heal's tenant-record walk rotates on the ASK, not on the answer. A
 * deployment that cannot be reached writes no receipt, so a walk ordered by the receipt put the same
 * unreachable scopes first on every pass, and a healthy copy past the per-pass slice was never asked.
 */
describe('the tenant-record walk rotates past deployments that never answer (#2016)', () => {
  const actor = platformActorId.parse(ulid());
  const owner = principalId.parse(ulid());
  const USE = permissionKey.parse('perm:use');
  const unreachable = new Set<string>();
  const asked: string[] = [];
  /** Run after the deployment answered and before the heal writes its receipt — the window in which
   *  a delete or a reap commits between the heal's select and its bookkeeping write. */
  let duringDelivery: ((s: ScopeId) => Promise<void>) | undefined;
  const deployment = () => new CloudflareScopeHost({ scope: env.SCOPE });
  const lifecycleDelegation: LifecycleDelegation = {
    deliver: async ({ tenantId: t, scopeId: s, lifecycle }) => {
      asked.push(s);
      if (unreachable.has(s)) throw new Error('deployment unreachable');
      const answer = await deployment().setLifecycleLocal(s, lifecycle, t);
      await duringDelivery?.(s);
      return answer;
    },
  };
  const directoryName = `tenant-walk-${ulid()}`;
  const directory = {
    idFromName: () => env.CONTROL_PLANE.idFromName(directoryName),
    get: (id: DurableObjectId) => env.CONTROL_PLANE.get(id),
  } as unknown as DurableObjectNamespace;
  const platform = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: directory, lifecycleDelegation });
  beforeAll(() => warmControlPlane(directory));
  const receiptOf = (s: ScopeId) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_i, state) =>
      (state.storage.sql.exec(`SELECT value FROM _substrat_meta WHERE key = 'provisioned_for'`).toArray()[0] as { value: string } | undefined)?.value ?? null,
    );

  it('a full slice of unreachable scopes does not keep a healthy copy from being asked', async () => {
    const t = tenantId.parse(ulid());
    await platform().admin.createTenant(actor, { id: t, slug: `walk-${t.toLowerCase()}`, name: 'Walk' });
    // A whole pass's worth of scopes whose deployment never answers, all created (and so ordered by
    // id) ahead of the healthy one.
    // One is provisioned through the host; the rest are copies of its directory row, written in
    // one pass, since a deployment that never answers needs nothing but the row.
    const install = scopeId.parse(ulid());
    unreachable.add(install);
    await platform().provisionScope(actor, { tenantId: t, scopeId: install, vertical: 'todo' });
    await platform().admin.activateScope(actor, t, install);
    const siblings = Array.from({ length: TENANT_UNRECORDED_PER_PASS - 1 }, () => scopeId.parse(ulid()));
    for (const s of siblings) unreachable.add(s);
    await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
      const sql = state.storage.sql;
      const [row] = sql.exec('SELECT * FROM scopes WHERE scope_id = ?', install).toArray();
      const columns = Object.keys(row!);
      for (const s of siblings) {
        sql.exec(
          `INSERT INTO scopes (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          ...columns.map((c) => (c === 'scope_id' ? s : c === 'slug' ? s.toLowerCase() : (row![c] as string | number | null))),
        );
      }
    });
    const copy = scopeId.parse(ulid());
    await platform().provisionScope(actor, { tenantId: t, scopeId: copy, vertical: 'todo', kind: 'preview', forkedFrom: install });
    await platform().admin.activateScope(actor, t, copy);
    await deployment().provisionScopeLocal({
      tenantId: t,
      scopeId: copy,
      owner,
      roles: [{ key: 'office-admin', permissions: [USE], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });
    await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(copy)), (_i, state) => {
      state.storage.sql.exec(`DELETE FROM _substrat_meta WHERE key = 'provisioned_for'`);
      state.storage.sql.exec('DELETE FROM _substrat_roles');
    });

    // The first pass fills its slice with the unreachable scopes, all failing.
    const first = await platform().healLifecycles(actor);
    expect(first.failed).toBeGreaterThanOrEqual(TENANT_UNRECORDED_PER_PASS);
    expect(asked).not.toContain(copy);
    // They rotate behind the scope not asked yet: the next pass reaches the copy.
    await platform().healLifecycles(actor);
    expect(asked.filter((s) => s === copy)).toHaveLength(1);
    expect(await receiptOf(copy)).toBe(t);
    // #3119: the ones failed twice in a row back off, and leave the slice; only the one the second
    // pass had no room for is asked again. The copy is not asked again either.
    const before = asked.length;
    await platform().healLifecycles(actor);
    expect(asked.length - before).toBe(1);
    expect(asked.filter((s) => s === copy)).toHaveLength(1);
    // A full slice is the point of the case: three passes of about fifty deliveries each,
    // against the real directory.
  }, 60_000);

  /** The directory's delivery bookkeeping for `s`: its tenant-record asks and its delivery receipts. */
  const bookkeepingOf = (s: ScopeId) =>
    runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => ({
      asks: state.storage.sql.exec('SELECT 1 FROM scope_tenant_asks WHERE scope_id = ?', s).toArray().length,
      receipts: state.storage.sql.exec('SELECT 1 FROM scope_lifecycle_receipts WHERE scope_id = ?', s).toArray().length,
    }));
  const tenantOf = async () => {
    const t = tenantId.parse(ulid());
    await platform().admin.createTenant(actor, { id: t, slug: `walk-${t.toLowerCase()}`, name: 'Walk' });
    return t;
  };
  const served = async (t: TenantId, extra: { kind?: string; forkedFrom?: ScopeId } = {}) => {
    const s = scopeId.parse(ulid());
    await platform().provisionScope(actor, { tenantId: t, scopeId: s, vertical: 'todo', ...extra });
    await platform().admin.activateScope(actor, t, s);
    return s;
  };

  it('deleting an asked preview takes its ask and its delivery receipt with it', async () => {
    const t = await tenantOf();
    const install = await served(t);
    const preview = await served(t, { kind: 'preview', forkedFrom: install });
    await platform().healLifecycles(actor);
    expect(await bookkeepingOf(preview)).toEqual({ asks: 1, receipts: 1 });
    await platform().deleteSnapshot(actor, t, preview);
    expect(await bookkeepingOf(preview)).toEqual({ asks: 0, receipts: 0 });
    // The twin: its install keeps its own.
    expect(await bookkeepingOf(install)).toEqual({ asks: 1, receipts: 1 });
  });

  /** The two bookkeeping writes a heal makes after its select, made late, straight to the directory. */
  const lateWrites = async (s: ScopeId) => {
    const dir = env.CONTROL_PLANE.get(directory.idFromName('')) as unknown as {
      recordTenantAsks(ids: string[], at: string): Promise<void>;
      recordLifecycleReceipt(id: string, delivered: string, at: string, tenantRecorded?: boolean): Promise<void>;
    };
    const at = new Date().toISOString();
    await dir.recordTenantAsks([s], at);
    await dir.recordLifecycleReceipt(s, 'active/active@0.0.0', at, true);
  };

  describe('a write that lands after the scope is gone recreates nothing (Codex #2037 r2)', () => {
    it('twin: a scope still served records both', async () => {
      const t = await tenantOf();
      const s = await served(t);
      await lateWrites(s);
      expect(await bookkeepingOf(s)).toEqual({ asks: 1, receipts: 1 });
    });

    it('after a delete', async () => {
      const t = await tenantOf();
      const install = await served(t);
      const preview = await served(t, { kind: 'preview', forkedFrom: install });
      await platform().deleteSnapshot(actor, t, preview);
      await lateWrites(preview);
      expect(await bookkeepingOf(preview)).toEqual({ asks: 0, receipts: 0 });
    });

    it('after a scope reap', async () => {
      const t = await tenantOf();
      const s = await served(t);
      await platform().admin.archiveScope(actor, t, s);
      await platform().admin.reapScope(actor, t, s, { force: true });
      await lateWrites(s);
      expect(await bookkeepingOf(s)).toEqual({ asks: 0, receipts: 0 });
    });

    it('after a tenant reap', async () => {
      const t = await tenantOf();
      const s = await served(t);
      await platform().admin.setTenantStatus(actor, t, 'deleting');
      await platform().admin.reapTenant(actor, t);
      await lateWrites(s);
      expect(await bookkeepingOf(s)).toEqual({ asks: 0, receipts: 0 });
    });

    it('a preview deleted while its delivery is in flight keeps neither its ask nor a receipt', async () => {
      const t = await tenantOf();
      const install = await served(t);
      const preview = await served(t, { kind: 'preview', forkedFrom: install });
      duringDelivery = async (s) => {
        if (s === preview) await platform().deleteSnapshot(actor, t, preview);
      };
      try {
        await platform().healLifecycles(actor);
      } finally {
        duringDelivery = undefined;
      }
      expect(asked).toContain(preview);
      // The deployment answered, so the heal went on to write the receipt; the delete had won.
      expect(await bookkeepingOf(preview)).toEqual({ asks: 0, receipts: 0 });
    });
  });

  it('a reaped scope, and a reaped tenant\'s scopes, keep no delivery bookkeeping', async () => {
    const t = await tenantOf();
    const reaped = await served(t);
    const leftOver = await served(t);
    await platform().healLifecycles(actor);
    expect(await bookkeepingOf(reaped)).toEqual({ asks: 1, receipts: 1 });
    expect(await bookkeepingOf(leftOver)).toEqual({ asks: 1, receipts: 1 });
    await platform().admin.archiveScope(actor, t, reaped);
    await platform().admin.reapScope(actor, t, reaped, { force: true });
    expect(await bookkeepingOf(reaped)).toEqual({ asks: 0, receipts: 0 });
    // A scope the tenant reap finds not yet reaped on its own goes with the tenant.
    await platform().admin.setTenantStatus(actor, t, 'deleting');
    await platform().admin.reapTenant(actor, t);
    expect(await bookkeepingOf(leftOver)).toEqual({ asks: 0, receipts: 0 });
  });
});

/**
 * A vertical that declares its lifecycle held at the router (`substrat.lifecycle: 'router'`) is
 * delivered none. The auth-server serves its own `/internal/*` surface with no lifecycle route, so
 * every delivery answered 501 and every heal pass wrote an ops failure for it (#2016's ask made
 * that every pass for every active scope). The declaration rides the install spec and refreshes on
 * every re-push, so dropping it puts the scopes back in the delivery.
 */
describe('a vertical whose lifecycle is held at the router is delivered none (#1713)', () => {
  const actor = platformActorId.parse(ulid());
  const delivered: string[] = [];
  const lifecycleDelegation: LifecycleDelegation = {
    deliver: async ({ scopeId: s }) => {
      delivered.push(s);
      throw new Error('auth-server does not implement POST /internal/lifecycle');
    },
  };
  const directoryName = `router-held-${ulid()}`;
  const directory = {
    idFromName: () => env.CONTROL_PLANE.idFromName(directoryName),
    get: (id: DurableObjectId) => env.CONTROL_PLANE.get(id),
  } as unknown as DurableObjectNamespace;
  const platform = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: directory, lifecycleDelegation });
  beforeAll(() => warmControlPlane(directory));

  it('no delivery, no tenant-record ask and no ops failure, until a re-push drops the declaration', async () => {
    const t = tenantId.parse(ulid());
    await platform().admin.createTenant(actor, { id: t, slug: `held-${t.toLowerCase()}`, name: 'Held' });
    const slug = `held-${ulid().toLowerCase().slice(-10)}`;
    const register = (lifecycle?: 'router') =>
      platform().admin.registerVertical(actor, { slug, name: 'Held', source: 'cli', ownerTenant: t, ...(lifecycle ? { lifecycle } : {}) });
    await register('router');
    expect((await platform().admin.listVerticals(actor)).find((v) => v.slug === slug)?.lifecycle).toBe('router');

    const live = scopeId.parse(ulid());
    const held = scopeId.parse(ulid());
    for (const s of [live, held]) {
      await platform().provisionScope(actor, { tenantId: t, scopeId: s, vertical: slug });
      await platform().admin.activateScope(actor, t, s);
    }
    await platform().admin.suspendScope(actor, t, held); // a transition: delivered nowhere
    const healed = await platform().healLifecycles(actor, { limit: 1000 }); // drift + the #2016 ask
    expect(healed).toEqual({ attempted: 0, delivered: 0, failed: 0 });
    expect(delivered).toEqual([]);
    for (const s of [live, held]) expect(await platform().admin.listOpsFailures(actor, { scopeId: s })).toEqual([]);

    // A re-push without the declaration refreshes the install spec, and the held scope is a target again.
    await register();
    await platform().healLifecycles(actor, { limit: 1000 });
    expect(delivered).toContain(held);
    expect((await platform().admin.listOpsFailures(actor, { scopeId: held })).map((f) => f.stage)).toContain('deliver');
  });
});

/**
 * K-69 (#3540): with a retry owner (the tenant's alarm), a failed delivery's retry is the owner's.
 * The failure hands it over as it happens; the heal delivers none of the scopes owed one and hands
 * them over again, which is the check that recovers a lost handoff. So is a live scope's first
 * delivery after a directory restore, which the heal finds and hands over, and a hold its deployment
 * acknowledged before the scope moved. A hold acknowledged where the scope is still served is not
 * delivered again. The #2016 asks are the alarm's too, and so is a hold not acknowledged yet: with an
 * owner the heal delivers nothing.
 */
describe("a failed lifecycle delivery is retried from its tenant's alarm, not the heal (K-69, #3540)", () => {
  const actor = platformActorId.parse(ulid());
  const owner = principalId.parse(ulid());
  const USE = permissionKey.parse('perm:use');
  const sent: string[] = [];
  /** Scopes whose deployment refuses every delivery. */
  const failing = new Set<string>();
  /** Scopes whose deployment answers without the tenant's record (#2016), as a build from before it does. */
  const unrecording = new Set<string>();
  const deployment = () => new CloudflareScopeHost({ scope: env.SCOPE });
  const lifecycleDelegation: LifecycleDelegation = {
    deliver: async ({ tenantId: t, scopeId: s, lifecycle }) => {
      sent.push(s);
      if (failing.has(s)) throw new Error('deployment unreachable');
      const answer = await deployment().setLifecycleLocal(s, lifecycle, t);
      return unrecording.has(s) ? { ...answer, tenantRecorded: false } : answer;
    },
  };
  const handed: LifecycleRetryItem[] = [];
  let handOverFails = false;
  const lifecycleRetryOwner: LifecycleRetryOwner = {
    handOver: async (items) => {
      if (handOverFails) throw new Error('tenant object unreachable');
      handed.push(...items);
    },
  };
  const directoryName = `lifecycle-retry-${ulid()}`;
  const directory = {
    idFromName: () => env.CONTROL_PLANE.idFromName(directoryName),
    get: (id: DurableObjectId) => env.CONTROL_PLANE.get(id),
  } as unknown as DurableObjectNamespace;
  const platform = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: directory, lifecycleDelegation, lifecycleRetryOwner });
  /** The same deployment with the switch off. */
  const sweepOnly = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: directory, lifecycleDelegation });
  beforeAll(() => warmControlPlane(directory));

  const failureOf = (s: ScopeId) =>
    runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) =>
      state.storage.sql.exec('SELECT failures, retry_at FROM scope_lifecycle_failures WHERE scope_id = ?', s).toArray()[0] as
        | { failures: number; retry_at: string }
        | undefined,
    );
  const sentTo = (s: ScopeId) => sent.filter((x) => x === s).length;
  const handedFor = (s: ScopeId) => handed.filter((i) => i.scopeId === s);
  const heal = () => platform().healLifecycles(actor, { limit: 1000 });
  const tenantOf = async () => {
    const t = tenantId.parse(ulid());
    await platform().admin.createTenant(actor, { id: t, slug: `retry-${t.toLowerCase()}`, name: 'Retry' });
    return t;
  };
  /** `local: false` leaves the deployment's own store unprovisioned: enough for a scope every delivery to fails. */
  const hosted = async (t: TenantId, local = true) => {
    const s = scopeId.parse(ulid());
    await platform().provisionScope(actor, { tenantId: t, scopeId: s, vertical: 'todo' });
    await platform().admin.activateScope(actor, t, s);
    if (!local) return s;
    await deployment().provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'office-admin', permissions: [USE], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });
    return s;
  };
  /** Hosted scopes, each asked once for its tenant record (#2016), so the heal owes them nothing yet.
   *  Asked with the switch off: with it on, the ask is the alarm's. */
  const fleet = async (...tenants: TenantId[]) => {
    const scopes: ScopeId[] = [];
    for (const t of tenants) scopes.push(await hosted(t));
    await sweepOnly().healLifecycles(actor, { limit: 1000 });
    return scopes;
  };
  const servedHere = (t: TenantId, s: ScopeId) => deployment().getScope(owner, t, s);
  /** A directory restore that leaves every status as it was: a new epoch, every receipt from the old one. */
  const restore = async () => platform().admin.restoreDirectory(actor, await platform().admin.exportDirectory(actor));
  /** The scope's deployment has not answered that it holds its tenant's record, and was never asked (#2016). */
  const unrecord = (s: ScopeId) =>
    runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
      state.storage.sql.exec('UPDATE scope_lifecycle_receipts SET tenant_recorded = 0 WHERE scope_id = ?', s);
      state.storage.sql.exec('DELETE FROM scope_tenant_asks WHERE scope_id = ?', s);
    });
  const recordedOf = (s: ScopeId) =>
    runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) =>
      (state.storage.sql.exec('SELECT tenant_recorded FROM scope_lifecycle_receipts WHERE scope_id = ?', s).toArray()[0] as
        | { tenant_recorded: number | null }
        | undefined)?.tenant_recorded ?? null,
    );

  it('the failure hands the retry over; the alarm retries on the back-off until it lands, then the hold is owed nothing', async () => {
    const t = await tenantOf();
    const [s] = (await fleet(t)) as [ScopeId];
    failing.add(s);
    try {
      const before = Date.now();
      await platform().admin.suspendScope(actor, t, s); // resolves: the directory moved
      expect(handedFor(s)).toEqual([{ tenantId: t, scopeId: s, dueAt: expect.any(Number) }]);
      expect(handedFor(s)[0]!.dueAt).toBeGreaterThanOrEqual(before + LIFECYCLE_RETRY_FIRST_LOOK_MS);
      expect(await failureOf(s)).toMatchObject({ failures: 1 });

      // The heal delivers none of it: a first failure's back-off is over, so it hands it over again, due now.
      const sends = sentTo(s);
      await heal();
      expect(sentTo(s)).toBe(sends);
      expect(handedFor(s)).toHaveLength(2);
      expect(handedFor(s)[1]!.dueAt).toBeLessThanOrEqual(Date.now());

      // The alarm's retry, still failing: counted (#3119), and due at the end of the directory's back-off.
      const next = await platform().retryLifecycle(actor, t, s);
      expect(sentTo(s)).toBe(sends + 1);
      expect(await failureOf(s)).toMatchObject({ failures: 2 });
      expect(next).toBe(Date.parse((await failureOf(s))!.retry_at));
      expect(next).toBeGreaterThan(Date.now() + LIFECYCLE_RETRY_FIRST_LOOK_MS);
      expect(handedFor(s)).toHaveLength(2); // a retry hands nothing over itself
      // Backing off: the heal neither delivers it nor hands it over.
      await heal();
      expect(sentTo(s)).toBe(sends + 1);
      expect(handedFor(s)).toHaveLength(2);
      // Another tenant's alarm naming the scope reaches nothing.
      expect(await platform().retryLifecycle(actor, await tenantOf(), s)).toBeNull();
      expect(sentTo(s)).toBe(sends + 1);

      failing.delete(s);
      expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
      expect(await failureOf(s)).toBeUndefined();
      await expect(servedHere(t, s)).rejects.toThrow(/scope not active \(status: suspended\)/);
      // Owed nothing now: a stale alarm delivers nothing, and neither does the heal, since the
      // deployment that acknowledged the hold still serves the scope.
      expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
      expect(sentTo(s)).toBe(sends + 2);
      await heal();
      expect(sentTo(s)).toBe(sends + 2);
      expect(handedFor(s)).toHaveLength(2);
    } finally {
      failing.delete(s);
    }
  });

  it('a handoff that is lost is recovered by the heal, which still delivers none of it', async () => {
    const t = await tenantOf();
    const [s] = (await fleet(t)) as [ScopeId];
    failing.add(s);
    handOverFails = true;
    try {
      await platform().admin.suspendScope(actor, t, s); // the lever holds, whatever the owner said
      expect((await platform().admin.getScopeRecord(actor, t, s))?.status).toBe('suspended');
      expect(handedFor(s)).toEqual([]);
      const sends = sentTo(s);
      // The owner still unreachable: the heal hands nothing over and delivers nothing either.
      expect((await heal()).handedOver).toBeUndefined();
      expect(sentTo(s)).toBe(sends);
      handOverFails = false;
      await heal();
      expect(handedFor(s)).toEqual([{ tenantId: t, scopeId: s, dueAt: expect.any(Number) }]);
      expect(sentTo(s)).toBe(sends);

      failing.delete(s);
      expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
      await expect(servedHere(t, s)).rejects.toThrow(/scope not active \(status: suspended\)/);
    } finally {
      failing.delete(s);
      handOverFails = false;
    }
  });

  // Fixture-bound, like the restore twin below: three tenants and two provisioned deployment stores,
  // asked once each for their tenant record, are most of it; the two heals under test are ~100 ms.
  // 3.1 s on a machine at load 28, where that twin took 4.5 s. Hence the explicit timeout.
  it('over a mixed fleet the heal hands over only the scopes owed a retry, each to its tenant; with the switch off it retries them', async () => {
    const [ta, tb, tc] = [await tenantOf(), await tenantOf(), await tenantOf()];
    const owedA = await hosted(ta, false);
    const owedB = await hosted(tb, false);
    failing.add(owedA);
    failing.add(owedB);
    const [held, tenantHeld] = (await fleet(ta, tc)) as [ScopeId, ScopeId];
    const all = [owedA, held, owedB, tenantHeld];
    try {
      await platform().admin.suspendScope(actor, ta, owedA);
      await platform().admin.suspendScope(actor, ta, held);
      await platform().admin.suspendScope(actor, tb, owedB);
      await platform().admin.setTenantStatus(actor, tc, 'suspended');
      handed.length = 0;
      const counts = () => all.map(sentTo);
      const before = counts();
      await heal();
      // The holds, a scope's and a tenant's, were acknowledged where the scopes are still served:
      // neither is delivered nor handed over, beside the two retries handed over.
      expect(counts().map((n, i) => n - before[i]!)).toEqual([0, 0, 0, 0]);
      expect(handed.filter((i) => all.includes(i.scopeId)).map((i) => [i.tenantId, i.scopeId])).toEqual(
        expect.arrayContaining([[ta, owedA], [tb, owedB]]),
      );
      expect(handed.filter((i) => all.includes(i.scopeId))).toHaveLength(2);

      // The same fleet with the switch off: the heal retries them itself and delivers every hold, as it did before.
      const off = counts();
      await sweepOnly().healLifecycles(actor, { limit: 1000 });
      expect(counts().map((n, i) => n - off[i]!)).toEqual([1, 1, 1, 1]);
    } finally {
      failing.clear();
    }
  }, 15_000);

  /** The deployment's store holds no lifecycle: one a carry or a restore landed without the hold. */
  const dropStoredHold = (s: ScopeId) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_i, state) => {
      state.storage.sql.exec("DELETE FROM _substrat_meta WHERE key = 'scope_lifecycle'");
    });
  /** A push or a promote that re-points the scope at another script. */
  const move = (s: ScopeId) =>
    runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
      state.storage.sql.exec("UPDATE scopes SET serving_ref = 'todo-moved-' || scope_id WHERE scope_id = ?", s);
    });
  const receiptDeploymentOf = (s: ScopeId) =>
    runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) =>
      (state.storage.sql.exec('SELECT deployment FROM scope_lifecycle_receipts WHERE scope_id = ?', s).toArray()[0] as
        | { deployment: string | null }
        | undefined)?.deployment,
    );

  // Fixture-bound: three provisioned deployment stores, each asked for its tenant record and then
  // suspended, cost most of it; the heals and alarm runs under test are ~150 ms. 3.1 s on a machine at
  // load 28, where the restore mixed-fleet test below took 4.5 s. Hence the explicit timeout.
  it('a hold acknowledged before its scope moved is handed to the alarm, which puts it back; a resume first leaves it owed nothing', async () => {
    const t = await tenantOf();
    const [moved, resumed, unnamed] = (await fleet(t, t, t)) as [ScopeId, ScopeId, ScopeId];
    for (const s of [moved, resumed, unnamed]) await platform().admin.suspendScope(actor, t, s);
    expect(await receiptDeploymentOf(moved)).toEqual(expect.stringContaining('|'));
    // A receipt written before it named a deployment.
    await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
      state.storage.sql.exec('UPDATE scope_lifecycle_receipts SET deployment = NULL WHERE scope_id = ?', unnamed);
    });
    // The store now serving `moved` took no hold, and it runs: the gap the per-pass delivery covered.
    await dropStoredHold(moved);
    await move(moved);
    await move(resumed);
    await expect(servedHere(t, moved)).resolves.toBeDefined();
    const all = [moved, resumed, unnamed];
    const counts = () => all.map(sentTo);
    const before = counts();
    handed.length = 0;

    // A lost handoff delivers nothing; the next heal hands each over again, still delivering none.
    handOverFails = true;
    try {
      await heal();
    } finally {
      handOverFails = false;
    }
    expect(handed.filter((i) => all.includes(i.scopeId))).toEqual([]);
    await heal();
    expect(counts()).toEqual(before);
    expect(handed.filter((i) => all.includes(i.scopeId)).map((i) => [i.tenantId, i.scopeId])).toEqual(
      expect.arrayContaining([[t, moved], [t, resumed], [t, unnamed]]),
    );
    expect(handed.filter((i) => all.includes(i.scopeId))).toHaveLength(3);

    // The alarm puts the hold back where the scope is served now, once.
    expect(await platform().retryLifecycle(actor, t, moved)).toBeNull();
    await expect(servedHere(t, moved)).rejects.toThrow(/scope not active \(status: suspended\)/);
    expect(await platform().retryLifecycle(actor, t, unnamed)).toBeNull();
    // Lifted before its alarm ran: the alarm delivers no stale hold.
    await platform().admin.unsuspendScope(actor, t, resumed);
    const lifted = sentTo(resumed);
    expect(await platform().retryLifecycle(actor, t, resumed)).toBeNull();
    expect(sentTo(resumed)).toBe(lifted);
    await expect(servedHere(t, resumed)).resolves.toBeDefined();

    // Each is owed nothing now, by a stale alarm or the heal.
    const settled = counts();
    for (const s of all) expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
    handed.length = 0;
    await heal();
    expect(counts()).toEqual(settled);
    expect(handed.filter((i) => all.includes(i.scopeId))).toEqual([]);
    expect(await receiptDeploymentOf(moved)).toEqual(expect.stringContaining(`todo-moved-${moved}`));
  }, 15_000);

  it("a restore's first delivery is handed to the alarm, which delivers it once; one that fails is a retry from then", async () => {
    const t = await tenantOf();
    const [s, down] = (await fleet(t, t)) as [ScopeId, ScopeId];
    failing.add(down);
    try {
      await restore();
      const sends = [sentTo(s), sentTo(down)];
      await heal();
      expect([sentTo(s), sentTo(down)]).toEqual(sends);
      expect(handedFor(s)).toEqual([{ tenantId: t, scopeId: s, dueAt: expect.any(Number) }]);
      expect(handedFor(down)).toHaveLength(1);

      // The alarm delivers it in the restored history; then it is owed nothing, by a stale alarm or the heal.
      expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
      expect(sentTo(s)).toBe(sends[0]! + 1);
      expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
      expect(sentTo(s)).toBe(sends[0]! + 1);
      await expect(servedHere(t, s)).resolves.toBeDefined();

      // A deployment that cannot be reached: counted (#3119), and the alarm looks again a minute on.
      const before = Date.now();
      expect(await platform().retryLifecycle(actor, t, down)).toBeGreaterThanOrEqual(before + LIFECYCLE_RETRY_FIRST_LOOK_MS);
      expect(await failureOf(down)).toMatchObject({ failures: 1 });
      await heal();
      expect(handedFor(s)).toHaveLength(1);
      expect(handedFor(down)).toHaveLength(2); // handed over again as a retry, still undelivered by the heal
      expect(sentTo(down)).toBe(sends[1]! + 1);
    } finally {
      failing.delete(down);
    }
  });

  // ~2.3 s locally, over the workerd budget: provisioning the fleet's deployment stores and the heal
  // that asks each for its tenant record cost ~2 s (the twin above pays the same); the restore and
  // the two heals under test, ~80 ms. Hence the explicit timeout, past 3x a slower CI run.
  it("the tenant-record ask is the alarm's: the heal hands an unrecorded scope over and asks it nothing; the alarm asks until it records (#2016)", async () => {
    const t = await tenantOf();
    const [recorded, empty] = (await fleet(t, t)) as [ScopeId, ScopeId];
    // `recorded`'s deployment holds its tenant's record; `empty`'s answers but cannot record.
    unrecording.add(empty);
    await unrecord(recorded);
    await unrecord(empty);
    const sends = [sentTo(recorded), sentTo(empty)];
    const sendsSince = () => [sentTo(recorded) - sends[0]!, sentTo(empty) - sends[1]!];
    const mine = () => handed.filter((i) => i.scopeId === recorded || i.scopeId === empty);
    const start = mine().length;
    const since = () => mine().slice(start);

    // The heal asks neither: it hands both to their tenant, due now.
    const before = Date.now();
    await heal();
    expect(sendsSince()).toEqual([0, 0]);
    expect(since().map((i) => [i.tenantId, i.scopeId])).toEqual(expect.arrayContaining([[t, recorded], [t, empty]]));
    expect(since()).toHaveLength(2);
    for (const i of since()) expect(i.dueAt).toBeLessThanOrEqual(Date.now());
    // Each handoff is noted as an ask, so the rotation moves on (#2016): the next heal hands neither
    // over again until a re-look has passed, and asks nothing.
    await heal();
    expect(sendsSince()).toEqual([0, 0]);
    expect(since()).toHaveLength(2);

    // The alarm asks. A deployment holding the record answers so, and is owed nothing more.
    expect(await platform().retryLifecycle(actor, t, recorded)).toBeNull();
    expect(await recordedOf(recorded)).toBe(1);
    // One that cannot record yet is asked again a re-look on, the cadence the heal's rotation asks it at.
    const next = await platform().retryLifecycle(actor, t, empty);
    expect(sendsSince()).toEqual([1, 1]);
    expect(await recordedOf(empty)).toBe(0);
    expect(next).toBeGreaterThanOrEqual(before + LIFECYCLE_TENANT_ASK_RELOOK_MS);
    // Asked just now: the heal hands neither over and asks neither.
    await heal();
    expect(sendsSince()).toEqual([1, 1]);
    expect(since()).toHaveLength(2);
    expect(await platform().retryLifecycle(actor, t, recorded)).toBeNull();
    expect(sendsSince()).toEqual([1, 1]);

    // The event: a delivery that lands without the record makes the next ask due a re-look on.
    const at = Date.now();
    await platform().admin.suspendScope(actor, t, empty);
    expect(sendsSince()).toEqual([1, 2]);
    expect(since().at(-1)).toEqual({ tenantId: t, scopeId: empty, dueAt: expect.any(Number) });
    expect(since().at(-1)!.dueAt).toBeGreaterThanOrEqual(at + LIFECYCLE_TENANT_ASK_RELOOK_MS);
    // The hold it acknowledged is owed nothing, but its ask still is. Past a re-look (a handoff that was
    // lost, or an alarm that never ran), the heal hands it over again.
    await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
      state.storage.sql.exec('UPDATE scope_tenant_asks SET asked_at = ? WHERE scope_id = ?', new Date(at - LIFECYCLE_TENANT_ASK_RELOOK_MS - 1).toISOString(), empty);
    });
    await heal();
    expect(sendsSince()).toEqual([1, 2]);
    expect(since()).toHaveLength(4);
    expect(since().at(-1)).toMatchObject({ tenantId: t, scopeId: empty });
    expect(since().at(-1)!.dueAt).toBeLessThanOrEqual(Date.now());

    // With the switch off, the heal asks it itself, as before.
    await sweepOnly().healLifecycles(actor, { limit: 1000 });
    expect(sendsSince()).toEqual([1, 3]);
    unrecording.delete(empty);
  });

  // Fixture-bound like the three-scope tests above: three provisioned deployment stores, each asked once
  // for its tenant record, are most of it. Hence the explicit timeout.
  it("a lost delivery is the alarm's, a lift's, a hold's and an archive's alike: the heal hands each over and delivers nothing, the alarm delivers each once", async () => {
    const t = await tenantOf();
    const [lift, hold, archive] = (await fleet(t, t, t)) as [ScopeId, ScopeId, ScopeId];
    await platform().admin.suspendScope(actor, t, lift);
    /** A delivery that never ran: the transition committed, and the worker stopped before it delivered or counted a failure. */
    const lose = async (s: ScopeId, transition: () => Promise<unknown>) => {
      failing.add(s);
      try {
        await transition();
      } finally {
        failing.delete(s);
      }
      await runInDurableObject(env.CONTROL_PLANE.get(directory.idFromName('')), (_i, state) => {
        state.storage.sql.exec('DELETE FROM scope_lifecycle_failures WHERE scope_id = ?', s);
      });
      expect(await failureOf(s)).toBeUndefined();
    };
    // `lift` is active in the directory and held in its deployment; `hold` is the reverse.
    await lose(lift, () => platform().admin.unsuspendScope(actor, t, lift));
    await lose(hold, () => platform().admin.suspendScope(actor, t, hold));
    await lose(archive, () => platform().admin.archiveScope(actor, t, archive));
    await expect(servedHere(t, lift)).rejects.toThrow(/scope not active/);
    await expect(servedHere(t, hold)).resolves.toBeDefined();
    await expect(servedHere(t, archive)).resolves.toBeDefined();
    const counts = () => [sentTo(lift), sentTo(hold), sentTo(archive)];
    const before = counts();
    handed.length = 0;

    // The heal hands all three over, due now, and delivers none.
    const at = Date.now();
    await heal();
    expect(counts().map((n, i) => n - before[i]!)).toEqual([0, 0, 0]);
    for (const s of [lift, hold, archive]) {
      expect(handedFor(s)).toEqual([{ tenantId: t, scopeId: s, dueAt: expect.any(Number) }]);
      expect(handedFor(s)[0]!.dueAt).toBeLessThanOrEqual(Date.now());
      expect(handedFor(s)[0]!.dueAt).toBeGreaterThanOrEqual(at);
    }
    // Not delivered, so still owed: a handoff that was lost is handed over again by the next heal.
    await heal();
    expect(counts().map((n, i) => n - before[i]!)).toEqual([0, 0, 0]);
    for (const s of [lift, hold, archive]) expect(handedFor(s)).toHaveLength(2);

    // The alarm delivers each once, and then it is owed nothing: neither a stale alarm nor the heal sends it again.
    for (const s of [lift, hold, archive]) {
      expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
      expect(await platform().retryLifecycle(actor, t, s)).toBeNull();
    }
    await expect(servedHere(t, lift)).resolves.toBeDefined();
    await expect(servedHere(t, hold)).rejects.toThrow(/scope not active/);
    await expect(servedHere(t, archive)).rejects.toThrow(/scope not active \(status: archived\)/);
    await heal();
    expect(counts().map((n, i) => n - before[i]!)).toEqual([1, 1, 1]);
    for (const s of [lift, hold, archive]) expect(handedFor(s)).toHaveLength(2);

    // With the switch off, the heal delivers a lost lift itself, as before, and every held scope again
    // too; an archive whose lifecycle is acknowledged is not a target, then or with the switch on.
    await lose(lift, () => platform().admin.suspendScope(actor, t, lift).then(() => platform().admin.unsuspendScope(actor, t, lift)));
    const off = counts();
    await sweepOnly().healLifecycles(actor, { limit: 1000 });
    expect(counts().map((n, i) => n - off[i]!)).toEqual([1, 1, 0]);
    await expect(servedHere(t, lift)).resolves.toBeDefined();
  }, 15_000);

  it('over a mixed fleet after a restore the heal hands over the first delivery, the hold, the retry and the ask, each to its tenant', async () => {
    const [ta, tb] = [await tenantOf(), await tenantOf()];
    const owed = await hosted(tb, false);
    failing.add(owed);
    const [first, held, asked] = (await fleet(ta, ta, ta)) as [ScopeId, ScopeId, ScopeId];
    const all = [first, held, asked, owed];
    try {
      await platform().admin.suspendScope(actor, ta, held);
      await platform().admin.suspendScope(actor, tb, owed);
      await restore();
      await unrecord(asked);
      handed.length = 0;
      const counts = () => all.map(sentTo);
      const before = counts();
      await heal();
      // Nothing is delivered and all four are handed over: the hold is not acknowledged in this epoch,
      // and the unrecorded scope is owed its first delivery in it too, which the alarm's ask delivers.
      expect(counts().map((n, i) => n - before[i]!)).toEqual([0, 0, 0, 0]);
      const mine = handed.filter((i) => all.includes(i.scopeId));
      expect(mine.map((i) => [i.tenantId, i.scopeId])).toEqual(expect.arrayContaining([[ta, first], [ta, held], [tb, owed], [ta, asked]]));
      expect(mine).toHaveLength(4);

      // The same fleet with the switch off: the heal delivers them itself, as it did before, the ask included.
      const off = counts();
      await sweepOnly().healLifecycles(actor, { limit: 1000 });
      expect(counts().map((n, i) => n - off[i]!)).toEqual([1, 1, 1, 1]);
    } finally {
      failing.clear();
    }
  }, 15_000);
});
