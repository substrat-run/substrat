import { describe, expect, it } from 'vitest';
import { importDeliveryOfManifestJson } from '../src/index.js';

/** K-74: a stored manifest's import receiver policies, read outside the permission registry. */

const row = { from: 'acme/crm', type: 'crm.a', delivery: { attempts: 3 } };

describe('importDeliveryOfManifestJson (K-74)', () => {
  it.each([
    ['no manifest', null, { kind: 'none' }],
    ['a manifest from before the field', JSON.stringify({ registry: {} }), { kind: 'none' }],
    ['an empty list', JSON.stringify({ importDelivery: [] }), { kind: 'none' }],
    ['declared rows', JSON.stringify({ importDelivery: [row] }), { kind: 'declared', rows: [row] }],
  ])('reads %s', (_, json, expected) => {
    expect(importDeliveryOfManifestJson(json)).toEqual(expected);
  });

  it.each([
    ['text that is not JSON', '{'],
    ['a list that is not a list', JSON.stringify({ importDelivery: {} })],
    ['a row whose policy is out of bounds', JSON.stringify({ importDelivery: [{ ...row, delivery: { attempts: 0 } }] })],
    ['one edge twice', JSON.stringify({ importDelivery: [row, { ...row, delivery: { attempts: 4 } }] })],
  ])('says it cannot read %s, never "declares none"', (_, json) => {
    expect(importDeliveryOfManifestJson(json).kind).toBe('unreadable');
  });
});
