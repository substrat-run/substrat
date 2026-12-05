import { describe, expect, it } from 'vitest';
import { flattenImportDelivery } from '../src/push.js';

/** K-74: the imports' receiver policies, as a push carries them outside the permission registry. */

const surface = (...modules: { id: string; consumes: object[] }[]) =>
  ({
    modules: modules.map((m) => ({ manifest: { id: m.id, permissions: [], events: { emits: [], consumes: m.consumes } } })),
    roles: [],
  }) as never;

describe('flattenImportDelivery (K-74)', () => {
  it('keeps one sorted row per declared import, and none for an in-scope consume or an undeclared import', () => {
    const rows = flattenImportDelivery(
      surface(
        {
          id: '@x/a',
          consumes: [
            { from: 'acme/shop', type: 'shop.b', schemaVersion: 1, delivery: { attempts: 3, ordered: true } },
            { from: 'acme/crm', type: 'crm.a', schemaVersion: 1 },
            { type: 'local.c', schemaVersion: 1 },
          ],
        },
        // The same policy spelled in another key order is one declaration.
        { id: '@x/b', consumes: [{ from: 'acme/shop', type: 'shop.b', schemaVersion: 1, delivery: { ordered: true, attempts: 3 } }] },
        { id: '@x/c', consumes: [{ from: 'acme/crm', type: 'crm.z', schemaVersion: 2, delivery: { jitter: 0 } }] },
      ),
    );
    expect(rows).toEqual([
      { from: 'acme/crm', type: 'crm.z', delivery: { jitter: 0 } },
      { from: 'acme/shop', type: 'shop.b', delivery: { attempts: 3, ordered: true } },
    ]);
  });

  it('refuses two modules declaring different policies for one edge', () => {
    expect(() =>
      flattenImportDelivery(
        surface(
          { id: '@x/a', consumes: [{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1, delivery: { attempts: 3 } }] },
          { id: '@x/b', consumes: [{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1, delivery: { attempts: 4 } }] },
        ),
      ),
    ).toThrow(/imported by @x\/a and @x\/b under different delivery policies/);
  });
});
