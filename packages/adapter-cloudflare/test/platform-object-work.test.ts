/**
 * The rows each method of the control plane's own objects reads and writes (platform-object-work.ts),
 * on real objects: `MeterProbeDO` holds the requirements that can break, the directory registry and the
 * control plane show the same wiring on the classes it is for. The dataset is a recorder
 * (`PLATFORM_OBJECT_POINTS`), as scope-work.test.ts's is.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { PLATFORM_OBJECT_POINTS, PLATFORM_OBJECT_REFUSES } from './worker.js';

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
const g = globalThis as unknown as Record<symbol, unknown>;
const pointsOf = (ns: DurableObjectNamespace, name: string): Point[] => {
  const object = ns.idFromName(name).toString();
  return ((g[PLATFORM_OBJECT_POINTS] ?? []) as Point[]).filter((p) => p.blobs[2] === object);
};
const named = (p: Point) => ({ tenant: p.indexes[0], vertical: p.blobs[0], kind: p.blobs[4], origin: p.blobs[5], entry: p.blobs[6], written: p.doubles[0]!, read: p.doubles[1]! });
const entryOf = (points: Point[], entry: string) => points.map(named).filter((p) => p.entry === entry);
/** What a table holds, per table, by counting its rows — what a meter that wrote a row would change. */
const rowsPerTable = (probe: DurableObjectStub) =>
  runInDurableObject(probe, (_instance, state) =>
    Object.fromEntries(
      (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' ORDER BY name`).toArray() as { name: string }[]).map(({ name }) => [
        name,
        (state.storage.sql.exec(`SELECT count(*) AS n FROM "${name}"`).toArray()[0] as { n: number }).n,
      ]),
    ),
  );

afterEach(() => {
  g[PLATFORM_OBJECT_REFUSES] = undefined;
});

describe('platform object work: rows per method', () => {
  const probe = (name: string) => env.METER_PROBE.get(env.METER_PROBE.idFromName(name)) as unknown as {
    idle(): Promise<number>; write(n: number): Promise<string>; keyValue(): Promise<number>; slowWrite(): Promise<void>; quickWrite(): Promise<void>;
  };

  it('books a method\'s SQL and key-value rows on that method, as a platform point with no tenant', async () => {
    const name = `books-${ulid()}`;
    const stub = probe(name);
    await stub.idle();
    await stub.write(3);
    await stub.keyValue();
    const points = pointsOf(env.METER_PROBE, name);
    // Three inserts, no index; the cursor's own count.
    expect(entryOf(points, 'write')).toEqual([{ tenant: '', vertical: 'MeterProbeDO', kind: 'platform', origin: 'platform', entry: 'write', written: 3, read: 0 }]);
    // Writes: put a (1), put b and c (2), delete a and b (2). Reads: get a (1), list (the three it held).
    expect(entryOf(points, 'keyValue')).toMatchObject([{ written: 5, read: 4 }]);
  });

  it('books the constructor\'s blockConcurrencyWhile work as wake, not as unattributed', async () => {
    const name = `start-${ulid()}`;
    await probe(name).idle();
    const points = pointsOf(env.METER_PROBE, name).map(named);
    // The row the asynchronous start wrote, after an await, is the cold start's.
    expect(points.filter((p) => p.entry === 'wake').reduce((n, p) => n + p.written, 0)).toBeGreaterThanOrEqual(1);
    expect(points.filter((p) => p.origin === 'unattributed')).toEqual([]);
    // A method the constructor calls is part of the cold start, not an entry of its own.
    expect(points.filter((p) => p.entry === 'table' && p.written === 2)).toEqual([]);
  });

  it('does not book overlapping calls on each other', async () => {
    const name = `overlap-${ulid()}`;
    const stub = probe(name);
    await stub.idle();
    await Promise.all([stub.slowWrite(), stub.quickWrite()]);
    const points = pointsOf(env.METER_PROBE, name);
    // The quick call's row is written between the slow call's two groups.
    expect(entryOf(points, 'slowWrite')).toMatchObject([{ written: 5 }]);
    expect(entryOf(points, 'quickWrite')).toMatchObject([{ written: 1 }]);
  });

  it('never fails a call because the dataset refused the point', async () => {
    g[PLATFORM_OBJECT_REFUSES] = true;
    expect(await probe(`refused-${ulid()}`).write(1)).toBe('written');
  });

  it('is off, with no error, where the environment binds no dataset', async () => {
    const name = `unbound-${ulid()}`;
    const stub = env.UNBOUND_PROBE.get(env.UNBOUND_PROBE.idFromName(name)) as unknown as { write(n: number): Promise<string> };
    expect(await stub.write(2)).toBe('written');
    expect(pointsOf(env.UNBOUND_PROBE, name)).toEqual([]);
  });

  it('writes no row of its own: a pass that does nothing leaves every table as it found it', async () => {
    const registry = env.METERED_REGISTRY.get(env.METERED_REGISTRY.idFromName(`budget-${ulid()}`)) as unknown as { readClaim(ns: string, key: string): Promise<unknown> };
    await registry.readClaim('hostname', 'warm.example');
    const before = await rowsPerTable(registry as unknown as DurableObjectStub);
    for (let i = 0; i < 5; i++) await registry.readClaim('hostname', `idle-${i}.example`);
    // Per table, so a failure names the one that grew.
    expect(await rowsPerTable(registry as unknown as DurableObjectStub)).toEqual(before);
  });

  it('is wired on the directory registry and the control plane: the constructor\'s rows are `wake`, a call\'s are its method\'s', async () => {
    const name = `registry-${ulid()}`;
    const registry = env.METERED_REGISTRY.get(env.METERED_REGISTRY.idFromName(name)) as unknown as { claim(input: object): Promise<unknown> };
    await registry.claim({ namespace: 'hostname', key: `${name}.example`, claimId: ulid(), holder: 'T1', scopeId: 'S1', leaseMs: 60_000 });
    const points = pointsOf(env.METERED_REGISTRY, name);
    expect(entryOf(points, 'wake')).toMatchObject([{ vertical: 'DirectoryRegistryDO', origin: 'wake', kind: 'platform' }]);
    // One cold start, counted once, apart from the rows it ran.
    expect(entryOf(points, 'cold-start')).toMatchObject([{ vertical: 'DirectoryRegistryDO', written: 0, read: 0 }]);
    expect(entryOf(points, 'claim')[0]!.written).toBeGreaterThan(0);

    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.METERED_CONTROL_PLANE });
    await host.admin.getTenant(platformActorId.parse(ulid()), tenantId.parse(ulid()));
    const planeId = env.METERED_CONTROL_PLANE.idFromName('control-plane').toString();
    const plane = ((g[PLATFORM_OBJECT_POINTS] ?? []) as Point[]).filter((p) => p.blobs[2] === planeId).map(named);
    expect(plane.length).toBeGreaterThan(0);
    expect(plane.every((p) => p.vertical === 'ControlPlaneDO' && p.kind === 'platform')).toBe(true);
    expect(plane.map((p) => p.origin)).toContain('wake');
  });
});
