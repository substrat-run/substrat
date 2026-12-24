import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { mountOperations } from '../src/operations-routes.js';

const SOURCE = '// GENERATED\nexport const x = 1;\n';

/** An app whose door refuses a request that carries no bearer, as the platform's does. */
function app(client?: string) {
  const a = new Hono();
  a.onError((err, c) => (err instanceof HTTPException ? err.getResponse() : c.text('boom', 500)));
  mountOperations(
    a,
    {},
    async (c) => {
      if (!c.req.header('authorization')) throw new HTTPException(401, { message: 'sign in' });
      return {} as never;
    },
    { mcp: false, docs: client === undefined ? {} : { client } },
  );
  return a;
}
const signedIn = { headers: { authorization: 'Bearer t' } };

describe('GET /api/client.ts (#4395)', () => {
  it('serves the file it was given, byte for byte, to a signed-in caller', async () => {
    const res = await app(SOURCE).request('/api/client.ts', signedIn);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('typescript');
    expect(await res.text()).toBe(SOURCE);
  });

  it('answers a 401 to a caller with no sign-in, the same door as openapi.json', async () => {
    const a = app(SOURCE);
    expect((await a.request('/api/client.ts')).status).toBe(401);
    expect((await a.request('/api/openapi.json')).status).toBe(401);
  });

  it('answers 304 to the ETag it gave, and a new ETag for other content', async () => {
    const first = await app(SOURCE).request('/api/client.ts', signedIn);
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    const again = await app(SOURCE).request('/api/client.ts', { headers: { ...signedIn.headers, 'if-none-match': etag } });
    expect(again.status).toBe(304);
    expect((await app(SOURCE + '//').request('/api/client.ts', signedIn)).headers.get('etag')).not.toBe(etag);
  });

  it('answers 404 naming what to declare when the app has no client', async () => {
    const res = await app().request('/api/client.ts', signedIn);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('substrat.client');
  });
});
