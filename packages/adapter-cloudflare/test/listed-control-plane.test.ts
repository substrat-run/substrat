/**
 * #3466: the directory behind its written RPC surface (`ListedControlPlaneDO`, opt-in). Its
 * prototype holds only `CONTROL_PLANE_RPC_METHODS`, each handed to a `ControlPlaneDO` constructed
 * inside it; everything the class does on its own (the constructor's schema pass and backfill arm,
 * the route-kick wrapping, the alarm) runs inside that instance.
 *
 * What it holds, against the plain class on its own namespace: the listed surface and nothing else
 * of the class's on the prototype (read statically: nothing here calls a method off the list), the
 * same schema after construction and the same pending alarm, the alarm run through the listed
 * object, the host's ordinary calls and a route read, and a refusal arriving as the plain one does.
 * That every typed caller's methods are listed is the compiler's (`control-plane-object.ts`).
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { DurableObject } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId as scopeIdOf, tenantId as tenantIdOf, type TenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { BACKFILL_FAILURES_KEY, ControlPlaneDO, type RouteRow } from '../src/control-plane-do.js';
import { CONTROL_PLANE_RPC_METHODS, ListedControlPlaneDO } from '../src/control-plane-object.js';
import { CloudflareScopeHost } from './test-host.js';

const staff = platformActorId.parse(ulid());
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));

interface DirectoryStub {
  directoryInventory(): Promise<unknown>;
  upsertHostname(h: {
    hostname: string; tenantId: string; scopeId: string; verticalSlug: string | null;
    surface: string; region: string | null; canonical: boolean; createdAt: string;
  }): Promise<void>;
  setHostnameStatus(hostname: string, status: string, note: string | null): Promise<boolean>;
  readRoute(hostname: string): Promise<RouteRow | undefined>;
}

/** A directory object of its own on `ns`, so the comparison starts from empty storage on both sides. */
const freshDirectory = (ns: DurableObjectNamespace) => ns.get(ns.idFromName(`listed-cp-${ulid()}`)) as unknown as DurableObjectStub & DirectoryStub;

/** What a directory object holds after construction: its schema (the runtime's own tables aside) and its alarm. */
const stateOf = (stub: DurableObjectStub) =>
  runInDurableObject(stub, async (object, state) => ({
    durableObject: object instanceof DurableObject,
    schema: (state.storage.sql.exec(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`).toArray() as { name: string }[]).filter(
      (row) => !row.name.startsWith('_cf_'),
    ),
    alarmArmed: (await state.storage.getAlarm()) !== null,
    backfillFailures: (await state.storage.get<number>(BACKFILL_FAILURES_KEY)) ?? null,
  }));

describe('the directory behind its written RPC surface (ListedControlPlaneDO)', () => {
  it("carries exactly the listed surface, and none of the class's other methods", () => {
    const names = new Set<string>();
    for (let p = ListedControlPlaneDO.prototype as object | null; p !== null && p !== DurableObject.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p) as object | null) {
      for (const name of Object.getOwnPropertyNames(p)) if (name !== 'constructor') names.add(name);
    }
    expect([...names].sort()).toEqual([...CONTROL_PLANE_RPC_METHODS].sort());
    const others = Object.getOwnPropertyNames(ControlPlaneDO.prototype).filter(
      (name) => name !== 'constructor' && !names.has(name) && typeof Object.getOwnPropertyDescriptor(ControlPlaneDO.prototype, name)?.value === 'function',
    );
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter((name) => name in ListedControlPlaneDO.prototype)).toEqual([]);
  });

  it('constructs to the same schema and alarm as the plain class, and runs the alarm through the listed object', async () => {
    const plain = freshDirectory(env.CONTROL_PLANE);
    const listed = freshDirectory(env.LISTED_CONTROL_PLANE);
    await plain.directoryInventory();
    await listed.directoryInventory();
    const [before, after] = [await stateOf(plain), await stateOf(listed)];
    expect(after.durableObject).toBe(true);
    expect(after.schema.length).toBeGreaterThan(10);
    expect(after.schema).toEqual(before.schema);
    expect(after.alarmArmed).toBe(before.alarmArmed);

    // The directory's alarm pass (route retry, the mirror's and cutover's retries, the version
    // migrations backfill), run on each object. Armed ahead, so it is this run that fires it.
    for (const stub of [plain, listed]) {
      await runInDurableObject(stub, (_object, state) => state.storage.setAlarm(Date.now() + 60_000));
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    const [plainRan, listedRan] = [await stateOf(plain), await stateOf(listed)];
    expect(listedRan.backfillFailures).toBeNull();
    expect({ ...listedRan, schema: listedRan.schema.length }).toEqual({ ...plainRan, schema: plainRan.schema.length });
  });

  it("serves the host's calls and a route read, and a refusal arrives as the plain class's does", async () => {
    const hosts = {
      plain: new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox }),
      listed: new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.LISTED_CONTROL_PLANE, secretBox }),
    };
    const refusals: Record<string, string> = {};
    for (const [side, host] of Object.entries(hosts)) {
      const t: TenantId = tenantIdOf.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `l-${t.toLowerCase()}`, name: 'Listed' });
      expect((await host.admin.getTenant(staff, t))?.id, side).toBe(t);
      // A second tenant on the same slug: refused by the directory, and carried back to the caller.
      const refused = await host.admin.createTenant(staff, { id: tenantIdOf.parse(ulid()), slug: `l-${t.toLowerCase()}`, name: 'Twin' }).then(
        () => null,
        (err: unknown) =>
          err instanceof Error
            ? `${(err as { code?: unknown }).code}: ${err.name}: ${err.message.replaceAll(t.toLowerCase(), '<t>')}`
            : String(err),
      );
      expect(refused, side).not.toBeNull();
      refusals[side] = refused!;
      await host.close();
    }
    expect(refusals.listed).toBe(refusals.plain);
    expect(refusals.listed).toContain('already taken');

    const directory = env.LISTED_CONTROL_PLANE.get(env.LISTED_CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub & DirectoryStub;
    const t = tenantIdOf.parse(ulid());
    const s = scopeIdOf.parse(ulid());
    const hostname = `listed-${t.toLowerCase()}.example.test`;
    // A route resolves to an active scope of an active tenant: planted in the object's storage,
    // as route-read-model.test.ts plants its world.
    await runInDurableObject(directory, (_object, state) => {
      const at = new Date().toISOString();
      state.storage.sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'T', ?)`, t, `r-${t.toLowerCase()}`, at);
      state.storage.sql.exec(`INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, created_at) VALUES (?, ?, 'main', 'install', 'Main', ?)`, s, t, at);
    });
    await directory.upsertHostname({ hostname, tenantId: t, scopeId: s, verticalSlug: 'acme', surface: 'app', region: null, canonical: true, createdAt: new Date().toISOString() });
    // A hostname is written pending, and serves once it is active.
    expect(await directory.readRoute(hostname)).toBeUndefined();
    expect(await directory.setHostnameStatus(hostname, 'active', null)).toBe(true);
    expect(await directory.readRoute(hostname)).toMatchObject({ tenant_id: t, scope_id: s, vertical_slug: 'acme', surface: 'app' });
  });
});
