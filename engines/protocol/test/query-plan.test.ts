import { afterEach, beforeEach, expect, it } from 'vitest';
import type { EntityRef } from '@substrat-run/contracts';
import type { OperationContext } from '@substrat-run/kernel';
import { engineHarness, type EngineHarness } from '@substrat-run/engine-test-kit';
import {
  PROTOCOL_PERM as PERM,
  getProtocol,
  listProtocolsForEntity,
  protocolModule,
  requireCountersigned,
  type ProtocolInstanceRow,
} from '../src/index.js';

const ORDER: EntityRef = { entityType: 'workorder', entityId: '01JWORKORDER000000000000000' };

let h: EngineHarness;
beforeEach(async () => {
  h = await engineHarness({
    modules: [protocolModule],
    entityRelations: [{ entityType: 'protocol', parentType: 'workorder' }],
  });
});
afterEach(async () => {
  await h.close();
});

/** `ctx`, noting how SQLite plans each query the engine makes through it. */
function planning(ctx: OperationContext, plans: string[]): OperationContext {
  const query: OperationContext['sql']['query'] = (sql, params) => {
    const steps = ctx.sql.query<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
    plans.push(steps.map((s) => s.detail).join(' | '));
    return ctx.sql.query(sql, params);
  };
  const sql = { exec: ctx.sql.exec.bind(ctx.sql), query };
  return new Proxy(ctx, {
    get: (target, key) => (key === 'sql' ? sql : Reflect.get(target, key, target)),
  });
}

it('reading a protocol by instance scans no table', async () => {
  const staff = await h.as([PERM.create, PERM.fill, PERM.sign, PERM.countersign, PERM.read]);
  await staff.invoke('protocol/define-template', {
    key: 'inspection',
    title: 'Inspection',
    content: { sections: [{ title: 'Brakes', items: [{ key: 'front', label: 'Front', type: 'check' }] }] },
  });
  const { id } = await staff.invoke<ProtocolInstanceRow>('protocol/instantiate', {
    templateKey: 'inspection',
    ...ORDER,
  });
  // Two answers to one item: the last append wins, so the index must keep append order.
  await staff.invoke('protocol/fill', { instanceId: id, itemKey: 'front', value: false });
  await staff.invoke('protocol/fill', { instanceId: id, itemKey: 'front', value: true });
  await staff.invoke('protocol/sign', { instanceId: id });
  const signer = await h.as([PERM.countersign, PERM.read]);
  await signer.invoke('protocol/countersign', { instanceId: id });

  const plans: string[] = [];
  const { detail, list } = await h.run((ctx) => {
    const seen = planning(ctx, plans);
    requireCountersigned(seen, ORDER, 'inspection');
    return { detail: getProtocol(seen, id), list: listProtocolsForEntity(seen, ORDER, {}) };
  });

  expect(detail.responses.map((r) => r.value_json)).toEqual(['false', 'true']);
  expect(detail.signatures.map((s) => s.kind)).toEqual(['primary', 'counter']);
  expect(list.entries).toHaveLength(1);

  expect(plans.filter((plan) => /\bSCAN\b/.test(plan))).toEqual([]);
  // `getProtocol` and the list each read both tables, already in append order; the guard joins in.
  const by = (index: string) => plans.filter((plan) => plan.includes(`USING INDEX ${index} (instance_id=?)`));
  expect(by('protocol_responses_by_instance')).toHaveLength(2);
  expect(by('protocol_signatures_by_instance')).toHaveLength(3);
  for (const plan of [...by('protocol_responses_by_instance'), ...by('protocol_signatures_by_instance')]) {
    expect(plan).not.toContain('TEMP B-TREE');
  }
});
