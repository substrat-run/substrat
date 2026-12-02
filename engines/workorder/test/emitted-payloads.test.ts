import { describe, it, expect } from 'vitest';
import { moneyOf } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import {
  assignWorkOrder,
  closeWorkOrder,
  completeWorkOrder,
  createWorkOrder,
  reportMaterial,
  reportTime,
  startWorkOrder,
  workorderManifest,
  workorderModule,
} from '../src/index.js';

/**
 * The payloads engine-workorder states for its events (#3367) are the payloads it emits.
 * `emittedPayloads` is declarative — the host never reads it — so nothing else would notice a
 * schema that drifted from an emit site: the generated `asyncapi.json` would publish the wrong
 * shape and stay green under its own `--check`. The compile-time half (`payloadSchemasFor` in
 * `src/events.ts`) holds each schema to its payload type; this holds the type to the bytes.
 *
 * One order is driven through its whole life, so every type is emitted at least once, and every
 * outbox row is parsed by the schema the module states for its (type, schemaVersion).
 */
describe('engine-workorder emitted payloads (#3367)', () => {
  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((workorderModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(workorderManifest.events.emits.map(key).sort());

    const h = await engineHarness({ modules: [workorderModule] });
    try {
      const ref = (entityType: string) => ({ entityType, entityId: `01J${entityType.toUpperCase().padEnd(23, '0')}` });
      const line = moneyOf('950', 'SEK');
      await h.run((ctx) => {
        const order = createWorkOrder(ctx, { facility: ref('facility'), customer: ref('customer'), kind: 'service', title: 'Byt termostat' });
        assignWorkOrder(ctx, { orderId: order.id, technician: '01JTEKN1KER000000000000000' });
        startWorkOrder(ctx, { orderId: order.id });
        const entry = reportTime(ctx, { orderId: order.id, hours: '1.5' });
        reportMaterial(ctx, { orderId: order.id, article: 'TERMOSTAT', qty: '1' });
        completeWorkOrder(ctx, {
          orderId: order.id,
          billable: [
            { article: 'ARB', description: 'Arbete', qty: '1.5', unit: 'tim', unitPrice: line, lineTotal: line, sourceType: 'time', sourceId: entry.id },
          ],
        });
        closeWorkOrder(ctx, { orderId: order.id });
      });

      const rows = workorderManifest.events.emits.flatMap((e) => h.eventsOfType(e.type));
      expect(new Set(rows.map(key))).toEqual(new Set(declared.keys()));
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
