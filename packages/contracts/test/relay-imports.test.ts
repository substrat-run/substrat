import { describe, expect, it } from 'vitest';
import { RELAY_IMPORTS_MAX_BYTES, relayImportsOf, relayImportsText } from '../src/index.js';

/** K-74's receiver's half: the imports a deployed version's broker is told, written by the uploader and read by the broker. */

const imported = (from: string, type: string, schemaVersion = 1) => ({ from, type, schemaVersion, declaredBy: ['crm'] });
const manifest = (imports: unknown, importDelivery?: unknown) =>
  JSON.stringify({ registry: { imports }, ...(importDelivery === undefined ? {} : { importDelivery }) });

describe('relayImportsText (K-74)', () => {
  it.each([
    [
      'every import once, each with the policy it declares',
      manifest([imported('acme/billing', 'invoice.paid'), imported('acme/billing', 'invoice.paid', 2), imported('acme/shop', 'order.placed')], [
        { from: 'acme/billing', type: 'invoice.paid', delivery: { attempts: 3, ordered: true } },
      ]),
      [{ from: 'acme/billing', type: 'invoice.paid', delivery: { attempts: 3, ordered: true } }, { from: 'acme/shop', type: 'order.placed' }],
    ],
    ['an unreadable policy: every import, under the platform’s', manifest([imported('acme/shop', 'order.placed')], {}), [{ from: 'acme/shop', type: 'order.placed' }]],
    ['no imports', manifest([]), undefined],
    ['imports that cannot be read', manifest([{ from: 'acme/shop' }]), undefined],
    ['no manifest', null, undefined],
    [
      'a list longer than a var holds',
      manifest(Array.from({ length: Math.ceil(RELAY_IMPORTS_MAX_BYTES / 40) }, (_, i) => imported('acme/shop', `order.placed-${i}`))),
      undefined,
    ],
  ])('%s', (_, json, expected) => {
    const text = relayImportsText(json);
    expect(text === undefined ? undefined : JSON.parse(text)).toEqual(expected);
  });
});

describe('relayImportsOf (K-74)', () => {
  it('reads what the uploader writes, and reads nothing else as a partial list', () => {
    const text = relayImportsText(manifest([imported('acme/shop', 'order.placed')], [{ from: 'acme/shop', type: 'order.placed', delivery: { attempts: 2 } }]));
    expect(relayImportsOf(text)).toEqual([{ from: 'acme/shop', type: 'order.placed', delivery: { attempts: 2 } }]);
    const row = { from: 'acme/shop', type: 'order.placed' };
    for (const raw of [undefined, 7, '{', JSON.stringify([{ ...row, delivery: { attempts: 0 } }]), JSON.stringify([row, row])]) {
      expect(relayImportsOf(raw), String(raw)).toBeNull();
    }
  });
});
