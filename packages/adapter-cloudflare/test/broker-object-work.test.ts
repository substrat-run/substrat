/**
 * The rows a delivery broker reads and writes, per RPC entry, as points in the dataset the app's scopes
 * already write to (`platform-object-work.ts`): a broker that a script binds the dataset for is metered
 * like a scope; with no dataset nothing is wrapped. The meter writes no row, and a call that touched none
 * writes no point.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantId } from '@substrat-run/contracts';
import { brokerName, ulid, type BrokerMessage } from '@substrat-run/kernel';
import { PLATFORM_OBJECT_POINTS } from './worker.js';

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
const g = globalThis as unknown as Record<symbol, unknown>;
const message = (t: string): BrokerMessage => ({
  id: ulid(), kind: 'event', tenantId: t, scopeId: 's1', type: 'thing.done', body: '{}', committedAt: new Date().toISOString(),
});

describe('a delivery broker is metered by entry', () => {
  it('books a handoff and an idle pass on their entries, under the broker\'s tenant and app, and writes no row for it', async () => {
    const t = tenantId.parse(ulid());
    const stub = env.METERED_BROKER.get(env.METERED_BROKER.idFromName(brokerName(t, 'orders')));
    const object = env.METERED_BROKER.idFromName(brokerName(t, 'orders')).toString();
    const rpc = stub as unknown as { handOff(m: BrokerMessage[]): Promise<unknown>; drive(): Promise<void> };
    await rpc.handOff([message(t)]);
    const before = await runInDurableObject(stub, (_i, state) => (state.storage.sql.exec('SELECT count(*) AS n FROM sqlite_master').toArray()[0] as { n: number }).n);
    await rpc.drive();
    const points = ((g[PLATFORM_OBJECT_POINTS] ?? []) as Point[])
      .filter((p) => p.blobs[2] === object)
      .map((p) => ({ tenant: p.indexes[0], vertical: p.blobs[0], kind: p.blobs[4], origin: p.blobs[5], entry: p.blobs[6], written: p.doubles[0]!, read: p.doubles[1]! }));
    const entry = (name: string) => points.filter((p) => p.entry === name);
    expect(entry('handOff')).toMatchObject([{ tenant: t, vertical: 'orders', kind: 'platform', origin: 'platform' }]);
    expect(entry('handOff')[0]!.written).toBeGreaterThan(0);
    expect(entry('alarm').length).toBeGreaterThan(0);
    // The meter keeps no table of its own.
    expect(before).toBe(await runInDurableObject(stub, (_i, state) => (state.storage.sql.exec('SELECT count(*) AS n FROM sqlite_master').toArray()[0] as { n: number }).n));
  });

  it('writes no point for a call that read and wrote nothing', async () => {
    const t = tenantId.parse(ulid());
    const name = brokerName(t, 'orders');
    const stub = env.METERED_BROKER.get(env.METERED_BROKER.idFromName(name));
    const object = env.METERED_BROKER.idFromName(name).toString();
    const rpc = stub as unknown as { waitOf(id: string): Promise<unknown> };
    await rpc.waitOf('none').catch(() => undefined);
    const own = () => ((g[PLATFORM_OBJECT_POINTS] ?? []) as Point[]).filter((p) => p.blobs[2] === object && p.blobs[6] !== 'cold-start' && p.blobs[6] !== 'wake');
    const seen = own().length;
    await rpc.waitOf('none').catch(() => undefined);
    expect(own().length).toBe(seen);
  });
});
