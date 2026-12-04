import { describe, expect, it } from 'vitest';
import { DEFAULT_RECEIVER_MAX_BACKOFF_MS, MIN_RECEIVER_BACKOFF_MS, moduleManifest } from '@substrat-run/contracts';
import { CrossVerticalRegistry, type ImportHandler } from '../src/index.js';
import { deliveryContractOf } from '../src/delivery-contract.js';
import { DEFAULT_DELIVERY_POLICY } from '../src/delivery-policy.js';

/** K-74: a subscription's declared receiver policy, at registration and in the generated contract. */

const importing = (id: string, delivery?: object) =>
  moduleManifest.parse({
    id,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'thing:read', description: 'read' }],
    events: { emits: [], consumes: [{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1, ...(delivery ? { delivery } : {}) }] },
    migrations: { journalDir: './m', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'm',
  });
const handler: ImportHandler = () => undefined;
const handlers = { 'acme/crm': { 'crm.a': handler } };

describe('one edge, one receiver policy (K-74)', () => {
  it.each([
    ['the same declaration', { attempts: 3 }, { attempts: 3 }, true],
    ['the platform’s defaults written out beside none', { attempts: DEFAULT_DELIVERY_POLICY.attempts }, undefined, true],
    ['two different declarations', { attempts: 3 }, { attempts: 4 }, false],
    ['a declaration beside none', { ordered: true }, undefined, false],
  ])('%s', (_, first, second, accepted) => {
    const r = new CrossVerticalRegistry();
    r.register(importing('@test/a', first), handlers);
    const again = () => r.register(importing('@test/b', second), handlers);
    if (accepted) expect(again).not.toThrow();
    else expect(again).toThrow(/imported by @test\/a and @test\/b under different delivery policies/);
  });
});

it('the bounds contracts judges a declaration by are the platform’s own defaults', () => {
  // A declaration is resolved over these, so contracts' refusal of `initialMs > maxMs` holds only
  // while the two agree.
  expect(DEFAULT_DELIVERY_POLICY.backoff.maxMs).toBe(DEFAULT_RECEIVER_MAX_BACKOFF_MS);
  expect(DEFAULT_DELIVERY_POLICY.backoff.initialMs).toBe(MIN_RECEIVER_BACKOFF_MS);
});

describe('the generated contract states a declared receiver policy (K-74)', () => {
  it('resolves the declaration over the platform’s, and marks it declared', () => {
    const doc = deliveryContractOf({
      title: '@test/shop',
      version: '1.0.0',
      modules: [importing('@test/shop', { attempts: 3, backoff: { maxMs: 60_000 }, ordered: true })],
    }) as { operations: Record<string, Record<string, unknown>> };
    expect(doc.operations['test.shop.receive.acme.crm.crm.a']!['x-substrat-dispatch']).toEqual({
      relayedFrom: 'acme/crm',
      policy: {
        ...DEFAULT_DELIVERY_POLICY,
        attempts: 3,
        backoff: { ...DEFAULT_DELIVERY_POLICY.backoff, maxMs: 60_000 },
        ordered: true,
        declared: true,
      },
    });
  });
});
