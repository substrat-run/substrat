/**
 * K-74: the sealer behind a script-side lake writer admits only a listed app's own scope whose lake
 * is its broker's, and seals through the directory's subject keys.
 */
import { describe, expect, it, vi } from 'vitest';
import { LAKE_SEALER_MAX_ITEMS } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { lakeWriterAppsOf, lakeWriterOf, markShippedForLakeWriter, sealForLakeWriter, type LakeSealerDeps } from '../src/lake-sealer.js';

describe('lake sealer (K-74)', () => {
  const [t, s, other] = [ulid(), ulid(), ulid()];
  const app = 'team/todo';
  const items = [{ subjectId: 'subj-1', plaintext: '{"name":"Ada"}' }, { subjectId: 'subj-2', plaintext: '{}' }];
  const deps = (over: Partial<LakeSealerDeps> = {}): LakeSealerDeps => ({
    apps: new Set([app]),
    props: { app },
    record: async (tenant, scope) => ({ tenantId: tenant as never, id: scope as never, vertical: app }),
    ownsLake: async () => true,
    sealing: true,
    seal: vi.fn<LakeSealerDeps['seal']>(async (_t, _s, batch) => batch.map((_, i) => (i === 1 ? null : { keyId: 'k1', ciphertext: 'c1' }))),
    ...over,
  });

  it('reads the app list as exact IDs only; all, on or a malformed entry is none', () => {
    const warn = vi.fn();
    expect([...lakeWriterAppsOf(` ${app} , team/notes `, warn)]).toEqual([app, 'team/notes']);
    for (const bad of ['all', `${app},on`, `${app},Not An App`]) expect(lakeWriterAppsOf(bad, warn).size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(3);
    expect([lakeWriterAppsOf(undefined).size, lakeWriterAppsOf('off').size]).toEqual([0, 0]);
  });

  it('seals positionally, a tombstoned subject as null, and answers off without sealing when the switch is off', async () => {
    const on = deps();
    expect(await sealForLakeWriter(on, t, s, items)).toEqual({ ok: true, seal: 'on', cells: [{ keyId: 'k1', ciphertext: 'c1' }, null] });
    expect(on.seal).toHaveBeenCalledWith(t, s, items);
    const off = deps({ sealing: false });
    expect(await sealForLakeWriter(off, t, s, items)).toEqual({ ok: true, seal: 'off' });
    expect(off.seal).not.toHaveBeenCalled();
  });

  it.each([
    ['an app not listed', deps({ props: { app: 'team/other' } }), t, s, items],
    ['no props', deps({ props: undefined }), t, s, items],
    ['a malformed id', deps(), 'acme', s, items],
    ['too many payloads', deps(), t, s, Array.from({ length: LAKE_SEALER_MAX_ITEMS + 1 }, () => items[0])],
    ['a malformed item', deps(), t, s, [{ subjectId: '', plaintext: '{}' }]],
    ['another app’s scope', deps({ record: async () => ({ tenantId: t as never, id: s as never, vertical: 'team/other' }) }), t, s, items],
    ['another tenant’s scope', deps({ record: async () => ({ tenantId: other as never, id: s as never, vertical: app }) }), t, s, items],
    ['an unknown scope', deps({ record: async () => undefined }), t, s, items],
    ['a lake that is not the broker’s', deps({ ownsLake: async () => false }), t, s, items],
  ])('refuses %s, and seals nothing', async (_name, d, tenant, scope, batch) => {
    expect(await sealForLakeWriter(d, tenant, scope, batch)).toMatchObject({ ok: false });
    expect(d.seal).not.toHaveBeenCalled();
  });

  it('gives the uploader a writer only with an app listed, a stream id and the sealer service; names why otherwise', () => {
    const ready = { DELIVERY_BROKER_LAKE_WRITER_APPS: app, OUTBOX_LAKE_STREAM: 'a'.repeat(32), LAKE_SEALER_SERVICE: 'substrat-control-plane' };
    expect(lakeWriterOf(ready)).toEqual({ state: 'ready', writer: { stream: 'a'.repeat(32), service: 'substrat-control-plane', apps: new Set([app]), traceId: false } });
    expect(lakeWriterOf({ ...ready, LAKE_EVENTS_TRACE_ID: 'on' })).toMatchObject({ writer: { traceId: true } });
    expect(lakeWriterOf({ OUTBOX_LAKE_STREAM: 'a'.repeat(32) })).toEqual({ state: 'unset' });
    for (const bad of [
      { ...ready, DELIVERY_BROKER_LAKE_WRITER_APPS: 'all' },
      { ...ready, OUTBOX_LAKE_STREAM: '0'.repeat(32) },
      { ...ready, OUTBOX_LAKE_STREAM: '${CF_PIPELINE_OUTBOX_STREAM_ID}' },
      { ...ready, LAKE_SEALER_SERVICE: undefined },
    ]) expect(lakeWriterOf(bad)).toMatchObject({ state: 'refused' });
  });

  it("stamps a shipped batch for the listed app's own scope, even once its lake is no longer the broker's; refuses the rest", async () => {
    const markDrained = vi.fn(async (_t: string, _s: string, ids: readonly string[]) => ids.length);
    const mark = (over: Partial<Parameters<typeof markShippedForLakeWriter>[0]> = {}) => ({ apps: new Set([app]), props: { app }, record: deps().record, markDrained, ...over });
    expect(await markShippedForLakeWriter(mark(), t, s, ['e1', 'e2'])).toEqual({ ok: true, drained: 2 });
    expect(markDrained).toHaveBeenCalledWith(t, s, ['e1', 'e2']);
    for (const [d, ids] of [
      [mark({ props: { app: 'team/other' } }), ['e1']],
      [mark({ record: async () => ({ tenantId: other as never, id: s as never, vertical: app }) }), ['e1']],
      [mark(), Array.from({ length: LAKE_SEALER_MAX_ITEMS + 1 }, () => 'e')],
      [mark(), [42]],
    ] as const) expect(await markShippedForLakeWriter(d, t, s, ids)).toMatchObject({ ok: false });
    expect(markDrained).toHaveBeenCalledTimes(1);
  });
});

