import { describe, expect, it } from 'vitest';
import { built, pushRun, STORES, vertical } from './push-harness.js';

/**
 * #2996 (K-64): a store operation is called only with a proof an operation minted after checking
 * its key, so a declared scope store needs a key for the operations it is called with. Driven
 * through the real push (./push-harness.ts), refused before anything uploads.
 */
describe.runIf(built)('push holds a declared scope store to its keys (#2996)', () => {
  const needs = { scopeStores: [{ binding: 'GRAPH', driver: 'graph' }] };

  it('refuses a scope store with no keyed operation, and its keyed twin is not refused for it', () => {
    const unkeyed = pushRun(vertical([{ id: 'helpdesk' }], STORES, { needs }));
    expect(unkeyed.status).not.toBe(0);
    expect(unkeyed.stderr).toMatch(/scope store 'GRAPH' has no permission key for any operation/);
    expect(unkeyed.stdout).not.toMatch(/^MANIFEST /m);

    const keyed = pushRun(
      vertical([{ id: 'helpdesk' }], STORES, { needs, storeKeys: [{ binding: 'GRAPH', operations: { read: 'helpdesk:read' } }] }),
    );
    expect(keyed.stderr).not.toMatch(/has no permission key/);
  });

  it('refuses keys for a binding the vertical does not declare', () => {
    const r = pushRun(vertical([{ id: 'helpdesk' }], STORES, { storeKeys: [{ binding: 'GRAPH', operations: { read: 'helpdesk:read' } }] }));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/`stores` names 'GRAPH', which runtimeNeeds.scopeStores does not declare/);
  });
});
