import { ulid } from '@substrat-run/kernel';
import { describe, expect, it } from 'vitest';
import { runMicrosoft365Call } from '../src/index.js';

/**
 * Microsoft 365's `sweep` role (#3377): one bound scope's sync, served in process only. The call is
 * refused before anything is asked of Microsoft when it lacks the doors only an in-process caller hands
 * it, or when the binding it reads live is no longer the one the platform opened the connection for.
 */
describe("Microsoft 365's sweep call", () => {
  const T = ulid();
  const S = ulid();
  const connection = {
    id: ulid(),
    provider: 'microsoft365',
    tenantId: T,
    vertical: 'docs',
    externalAccountRef: null,
    expiresAt: null,
    secret: { tenantId: 'contoso', clientId: 'client', clientSecret: 'client-secret-value' },
  };
  const boundAt = '2026-12-01T00:00:00.000Z';
  const request = {
    role: 'sweep',
    provider: 'microsoft365',
    connection,
    binding: { scopeId: S, operation: 'documents/land', permission: 'documents:land', options: {}, declared: {}, boundAt },
    state: [],
    config: { loginBase: 'https://login.m365.test', graphBase: 'https://graph.m365.test' },
  };
  const stored = { scopeId: S, tenantId: T, vertical: 'docs', operation: 'documents/land', permission: 'documents:land', folder: 'Shared', driveId: 'd', folderItemId: 'i', boundAt };

  it('is not served without the doors only an in-process caller hands it', async () => {
    await expect(runMicrosoft365Call(request, { fetch: async () => Promise.reject(new Error('never asked')) })).rejects.toThrow(/sweep is not served/);
  });

  it.each([
    ['bound again after the call was opened', { ...stored, boundAt: '2026-12-02T00:00:00.000Z' }, /changed after this sweep was opened/],
    ['unbound after the call was opened', null, /changed after this sweep was opened/],
    ["naming another tenant's connection", { ...stored, tenantId: ulid() }, /no longer names the connection/],
  ])('refuses a binding %s, asking Microsoft nothing', async (_what, binding, error) => {
    const asked: string[] = [];
    const response = await runMicrosoft365Call(request, {
      fetch: async (url) => (asked.push(String(url)), Promise.reject(new Error('never asked'))),
      unrecordedFetch: async (url) => (asked.push(String(url)), Promise.reject(new Error('never asked'))),
      recordUse: async () => undefined,
      state: { get: async () => binding, put: async () => undefined, list: async () => [] },
      scope: async () => Promise.reject(new Error('never opened')),
      attachments: async () => Promise.reject(new Error('never opened')),
    });
    expect(response).toMatchObject({ ok: false, error: expect.stringMatching(error) });
    expect(asked).toEqual([]);
  });
});
