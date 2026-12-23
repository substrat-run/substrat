/**
 * An install nobody can sign in to (#3462), through the door with the real provider: the visitor is
 * told sign-in is unavailable and nothing about why, and the reason goes to the app's own log.
 */
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import { SIGN_IN_UNAVAILABLE_DETAIL, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));
const { workerDoor } = await import('../src/worker-door.js');
const { problemResponse } = await import('../src/errors.js');

const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };

function served(config: Record<string, string>) {
  const door = workerDoor<object>({
    directory: () => ({ authWiring: async () => ({ config, sessionSecret: 'session-secret-000000000000000000000001' }) }) as never,
    nodeFor: () => node,
    hostFor: () => ({}) as never,
    envSpec: [
      { key: 'AUTH_PROVIDER', description: 'provider', default: 'oidc' },
      { key: 'OIDC_ISSUER', description: 'issuer' },
    ] as never,
  });
  const app = new Hono<{ Bindings: object }>();
  door.mount(app);
  app.onError((err, c) => problemResponse(c, err));
  return app;
}

afterEach(() => vi.restoreAllMocks());

it.each([
  ['no issuer was ever chosen', {}, 503, 'OIDC_ISSUER'],
  ['the provider was chosen without an issuer', { AUTH_PROVIDER: 'oidc' }, 500, 'OIDC_ISSUER is unset'],
  ['the choice names no client', { 'substrat:auth': JSON.stringify({ mode: 'oidc', issuer: 'https://id.example.test' }) }, 503, 'set issuer and clientId'],
  ['the issuer is refused', { OIDC_ISSUER: 'http://id.example.test' }, 503, 'OIDC issuer is not https'],
])('%s: the visitor reads one neutral sentence, the log the reason', async (_label, config: Record<string, string>, status, reason) => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const path of ['/api/auth/login', '/api/me']) {
    logged.mockClear();
    const res = await served(config).request(path, {}, {});
    const body = (await res.json()) as Record<string, unknown>;
    expect([res.status, res.headers.get('content-type')]).toEqual([status, 'application/problem+json']);
    // The whole document, so no member can carry the reason.
    expect(body).toEqual({
      type: 'about:blank', title: expect.any(String), status, instance: path,
      detail: SIGN_IN_UNAVAILABLE_DETAIL, error: SIGN_IN_UNAVAILABLE_DETAIL,
    });
    expect(logged).toHaveBeenCalledOnce();
    expect(JSON.parse(logged.mock.calls[0]![0] as string)).toEqual({
      host: 'door-sign-in-unavailable', ...node, status, message: expect.stringContaining(reason),
    });
  }
});
