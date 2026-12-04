import { describe, expect, it } from 'vitest';
import { consumedEventRef, moduleManifest } from '../src/index.js';

/** K-74: the receiver's half of delivery policy, declared per subscription to another vertical. */

const manifest = (consumes: object[]) => ({
  id: '@test/shop',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'thing:read', description: 'read' }],
  events: { emits: [], consumes },
  migrations: { journalDir: './m', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'm',
});
const imported = (delivery: object) => ({ from: 'acme/crm', type: 'crm.a', schemaVersion: 1, delivery });

describe('a subscription’s receiver policy (K-74)', () => {
  it('parses a policy beside `from`, and refuses one on an in-scope consume', () => {
    const delivery = { attempts: 3, backoff: { initialMs: 5_000, multiplier: 2, maxMs: 60_000 }, jitter: 0, ordered: true };
    expect(moduleManifest.parse(manifest([imported(delivery)])).events.consumes[0]!.delivery).toEqual(delivery);
    expect(() => moduleManifest.parse(manifest([{ type: 'crm.a', schemaVersion: 1, delivery: { attempts: 3 } }]))).toThrow(
      /consumes in its own scope — only a subscription to another vertical \(`from`\)/,
    );
  });

  it.each([
    ['no attempts', { attempts: 0 }],
    ['more attempts than the ceiling', { attempts: 51 }],
    ['a first wait under the platform’s', { backoff: { initialMs: 999 } }],
    ['a wait past a day', { backoff: { maxMs: 24 * 60 * 60_000 + 1 } }],
    ['a first wait past the longest', { backoff: { initialMs: 60_000, maxMs: 30_000 } }],
    ['a first wait past the platform’s longest, with no maxMs', { backoff: { initialMs: 30 * 60_000 } }],
    ['a shrinking backoff', { backoff: { multiplier: 0.5 } }],
    ['jitter past 1', { jitter: 1.5 }],
    ['a field the platform does not read', { attempts: 3, retries: 4 }],
  ])('refuses %s', (_, delivery) => {
    expect(consumedEventRef.safeParse(imported(delivery)).success).toBe(false);
  });
});
