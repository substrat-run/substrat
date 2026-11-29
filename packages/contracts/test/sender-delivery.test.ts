import { describe, expect, it } from 'vitest';
import { deliveryDeclaredBy, emittedEventRef, z } from '../src/index.js';

/** #3488: the sender's half of delivery policy, at the declaration. */

const op = (type: string, payload: string[], subjectId?: string) => ({
  emits: {
    entity: 'order',
    entityIdFrom: 'id',
    type,
    schemaVersion: 1,
    piiClass: subjectId ? 'direct' : 'none',
    payload,
    ...(subjectId ? { subjectId } : {}),
  },
});

describe('deliveryDeclaredBy (#3488)', () => {
  const ops = {
    'shop/place': op('shop.order-placed', ['id', 'orderId']),
    'shop/replace': op('shop.order-placed', ['id', 'orderId', 'note']),
    'shop/note': op('shop.note-added', ['id']),
  };

  it('merges each declaration into its emitted type, and leaves an undeclared type as it was', () => {
    const emits = deliveryDeclaredBy(ops, {
      'shop.order-placed': { key: { field: 'orderId' }, ttl: { minutes: 60 }, repeatSafe: false },
    });
    expect(emits).toEqual([
      { type: 'shop.note-added', schemaVersion: 1 },
      { type: 'shop.order-placed', schemaVersion: 1, delivery: { key: { field: 'orderId' }, ttl: { minutes: 60 }, repeatSafe: false } },
    ]);
    // The manifest's emits entry carries it, and one without it parses as before.
    expect(z.array(emittedEventRef).parse(emits)).toEqual(emits);
    expect(() => emittedEventRef.parse({ type: 'a.b', schemaVersion: 1, delivery: { ttl: { minutes: 0 } } })).toThrow();
  });

  it('refuses a type nobody emits, a key some emitter does not carry, and a key that is the subject', () => {
    expect(() => deliveryDeclaredBy(ops, { 'shop.ghost': { key: 'entity' } })).toThrow(/no operation emits it/);
    expect(() => deliveryDeclaredBy(ops, { 'shop.order-placed': { key: { field: 'note' } } })).toThrow(/shop\/place does not carry/);
    const personal = { 'crm/add': op('crm.person-added', ['id', 'personId'], 'personId') };
    expect(() => deliveryDeclaredBy(personal, { 'crm.person-added': { key: { field: 'personId' } } })).toThrow(/the subject of crm\/add/);
    // The entity key needs no payload field.
    expect(deliveryDeclaredBy(ops, { 'shop.note-added': { key: 'entity' } })[0]!.delivery).toEqual({ key: 'entity' });
  });
});
