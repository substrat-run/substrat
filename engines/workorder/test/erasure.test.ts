/** A subject erasure in this engine's own tables (K-46): the free text goes, the record of the work stays. */
import { dataSubjectId, platformActorId } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { ulid } from '@substrat-run/kernel';
import { expect, it } from 'vitest';
import { PERM, createWorkOrder, getReportedLines, getWorkOrder, reportMaterial, reportTime, workorderModule } from '../src/index.js';

it("blanks a technician's own notes, and the description and every note on an erased customer's orders", async () => {
  const h = await engineHarness({ modules: [workorderModule] });
  try {
    const all = Object.values(PERM);
    const [ada, bo] = [ulid(), ulid()];
    const open = (customer: string) =>
      h.run((ctx) => createWorkOrder(ctx, {
        facility: { entityType: 'facility', entityId: ulid() },
        customer: { entityType: 'customer', entityId: customer },
        kind: 'service', title: 'Replace thermostat', description: `call ${customer}`,
      }), all);
    const orders = { ada: await open(ada), bo: await open(bo) };
    const report = (note: string) =>
      h.run((ctx) => {
        for (const order of Object.values(orders)) {
          reportTime(ctx, { orderId: order.id, hours: '1.5', note });
          reportMaterial(ctx, { orderId: order.id, article: 'T-1', qty: '2', note });
        }
        return ctx.principal;
      }, all);
    const technician = await report('first visit');
    await report('second visit');

    const read = (order: { id: string }) =>
      h.run((ctx) => {
        const { time, material } = getReportedLines(ctx, order.id);
        return {
          order: getWorkOrder(ctx, order.id),
          notes: [...time, ...material].map((l) => l.note),
          facts: [...time.map((l) => l.hours), ...material.map((l) => l.qty)],
        };
      }, all);
    const erase = (id: string) =>
      h.host.admin.shredSubject(platformActorId.parse(ulid()), h.tenant, h.scope, dataSubjectId.parse(id));
    const before = { ada: await read(orders.ada), bo: await read(orders.bo) };
    const left = [null, 'second visit', null, 'second visit'];

    await erase(technician);
    expect(await read(orders.ada)).toEqual({ ...before.ada, notes: left });
    expect(await read(orders.bo)).toEqual({ ...before.bo, notes: left });

    const receipt = await erase(ada);
    expect(await read(orders.ada)).toEqual({
      order: { ...before.ada.order, description: null },
      notes: [null, null, null, null],
      facts: before.ada.facts,
    });
    expect(await read(orders.bo)).toEqual({ ...before.bo, notes: left });
    // The title stays, and the receipt says so.
    expect(receipt.remaining?.keptText).toContainEqual(
      expect.objectContaining({ entityType: 'workorder', columns: expect.arrayContaining(['title']) }),
    );
  } finally {
    await h.close();
  }
});
