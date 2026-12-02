import { describe, it, expect } from 'vitest';
import { moneyOf, type DomainEventInput, type Page } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { invoicingManifest, invoicingModule, INVOICING_PERM as PERM, type UnderlagRow } from '../src/index.js';

/**
 * The payloads engine-invoicing states for its events (#3367) are the payloads it emits.
 * `emittedPayloads` is declarative — the host never reads it — so nothing else would notice a
 * schema that drifted from an emit site: the generated `asyncapi.json` would publish the wrong
 * shape and stay green under its own `--check`. The compile-time half (`payloadSchemasFor` in
 * `src/events.ts`) holds each schema to its payload type; this holds the type to the bytes.
 *
 * Two deliveries from different sources append to one basis (`underlag-updated` twice, each
 * naming its source), the basis is exported (`underlag-exported` v2), and every outbox row is
 * parsed by the schema the module states for its (type, schemaVersion).
 */
const CUSTOMER = { entityType: 'customer', entityId: '01JEXAMPLECUSTOMER00000000' } as const;
const line = (article: string, amount: string) => ({
  article,
  description: `${article} line`,
  qty: '1',
  unit: 'st',
  unitPrice: moneyOf(amount, 'SEK'),
  lineTotal: moneyOf(amount, 'SEK'),
});
const delivery = (type: string, entityType: string, payload: Record<string, unknown>): DomainEventInput =>
  ({ type, schemaVersion: 1, entity: { entityType, entityId: payload.orderId }, piiClass: 'none', payload }) as DomainEventInput;

describe('engine-invoicing emitted payloads (#3367)', () => {
  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((invoicingModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(invoicingManifest.events.emits.map(key).sort());

    const h = await engineHarness({ modules: [invoicingModule] });
    try {
      await h.emit(
        delivery('workorder.completed', 'workorder', {
          orderId: 'wo-1',
          number: 1,
          customer: CUSTOMER,
          billable: [{ ...line('arbete', '100'), sourceType: 'time', sourceId: 'src-1' }],
          total: moneyOf('100', 'SEK'),
        }),
      );
      await h.emit(
        delivery('commerce.order-placed', 'order', {
          orderId: 'ord-1',
          number: 1,
          customer: CUSTOMER,
          paymentMethod: 'invoice',
          billable: [line('kaffe', '50')],
          total: moneyOf('50', 'SEK'),
        }),
      );
      expect(h.deadLetters()).toEqual([]);
      const exporter = await h.as([PERM.read, PERM.export]);
      const [basis] = (await exporter.invoke<Page<UnderlagRow>>('invoicing/list')).entries;
      await exporter.invoke('invoicing/export', { underlagId: basis!.id });

      const rows = invoicingManifest.events.emits.flatMap((e) => h.eventsOfType(e.type));
      expect(rows.map((r) => r.type).sort()).toEqual([
        'invoicing.underlag-exported',
        'invoicing.underlag-updated',
        'invoicing.underlag-updated',
      ]);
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
