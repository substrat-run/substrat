import { describe, it, expect } from 'vitest';
import { manualClock } from '@substrat-run/kernel';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { PERM, closePeriod, configureMeter, meteringManifest, meteringModule, recordUsage } from '../src/index.js';

/**
 * The payloads engine-metering states for its events (#3367) are the payloads it emits.
 * `emittedPayloads` is declarative — the host never reads it — so nothing else would notice a
 * schema that drifted from an emit site: the generated `asyncapi.json` would publish the wrong
 * shape and stay green under its own `--check`. The compile-time half (`payloadSchemasFor` in
 * `src/events.ts`) holds each schema to its payload type; this holds the type to the bytes.
 *
 * A counter and a gauge record usage — one with a subject and one without, one at a caller's
 * instant and one at the clock's — and a close freezes both, so every type is emitted and every
 * outbox row is parsed by the schema the module states for its (type, schemaVersion).
 */
describe('engine-metering emitted payloads (#3367)', () => {
  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((meteringModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(meteringManifest.events.emits.map(key).sort());

    const clock = manualClock('2030-02-01T00:00:00.000Z');
    const h = await engineHarness({ modules: [meteringModule], clock: clock.read });
    try {
      await h.run(
        (ctx) => {
          configureMeter(ctx, { key: 'ai.tokens.input', kind: 'counter', unit: 'tokens' });
          configureMeter(ctx, { key: 'storage.bytes', kind: 'gauge', unit: 'bytes' });
          recordUsage(ctx, {
            meter: 'ai.tokens.input',
            qty: '-12.5',
            subject: { entityType: 'tenant', entityId: 't-1' },
            occurredAt: '2030-01-10T08:00:00Z',
            dedupeKey: 'turn-1',
          });
          recordUsage(ctx, { meter: 'storage.bytes', qty: '900', dedupeKey: 's1' });
          closePeriod(ctx, { from: '2030-01-01T00:00:00Z', to: '2030-02-01T00:00:00.001Z' });
        },
        [PERM.read, PERM.record, PERM.configure, PERM.close],
      );

      const rows = meteringManifest.events.emits.flatMap((e) => h.eventsOfType(e.type));
      expect(new Set(rows.map(key))).toEqual(new Set(declared.keys()));
      expect((h.eventsOfType('metering.period-closed')[0]!.payload as { lines: unknown[] }).lines).toHaveLength(2);
      const refused = rows.flatMap((r) => {
        const result = declared.get(key(r))!.safeParse(r.payload);
        return result.success ? [] : [{ type: r.type, payload: r.payload, issues: result.error.issues }];
      });
      expect(refused).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
