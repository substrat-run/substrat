import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindConnectionScope, printConnectionBindings } from '../src/connections.js';

/**
 * `substrat connection bind` and `bindings` against a stubbed control plane, for a connection whose provider
 * holds no scope bindings (mail, e-signing): the CLI says so in words.
 */
const opts = { controlPlaneUrl: 'http://cp', header: { authorization: 'Bearer t' }, tenantId: 'T1', connectionId: 'C1' };

describe('substrat connection, for a provider that holds no scope bindings', () => {
  const orig = globalThis.fetch;
  const answer = (response: () => Response) => {
    globalThis.fetch = (async () => response()) as unknown as typeof fetch;
  };
  afterEach(() => {
    globalThis.fetch = orig;
    vi.restoreAllMocks();
  });

  it('says a bind is refused because the provider holds no scope bindings', async () => {
    answer(() => new Response(JSON.stringify({ status: 409, title: 'Conflict', detail: "provider 'scrive' holds no scope bindings: there is nothing to bind", reason: 'no_scope_bindings' }), {
      status: 409, headers: { 'content-type': 'application/problem+json' },
    }));
    await expect(bindConnectionScope({ ...opts, scopeId: 'S1', input: { operation: 'm/op', permission: 'p:k' } }))
      .rejects.toThrow("this connection's provider holds no scope bindings, so there is nothing to bind");
  });

  it('prints an empty list as JSON and says in words that there are no scope bindings', async () => {
    answer(() => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await printConnectionBindings(opts)).toEqual([]);
    expect(log.mock.calls.flat().join('')).toBe('[]');
    expect(err.mock.calls.flat().join(' ')).toContain('No scope bindings');
  });
});
