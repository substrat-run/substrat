import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { retryGroundOf } from '../src/retry-ground.js';

describe('what Retry may do with a failed app', () => {
  // A version on a scope's record says its app was seated there: a control plane binds it after the seat, before the activation.
  it.each([
    ['provisioning', null, 'replace'],
    ['provisioning', 'v1', 'in-place'],
    ['archived', null, 'replace'],
    ['archived', 'v1', 'refuse'],
  ] as const)('a scope that is %s with version %s: %s', async (status, verticalVersionId, kind) => {
    const ground = await retryGroundOf({ scopeRecord: async () => ({ status, verticalVersionId }) as never }, ulid());
    expect(ground.kind).toBe(kind);
  });
});
