/**
 * A moved scope's request through the bundled router (vitest.scope-moved.config.ts). The router's
 * ordinary read names script `old`, whose copy refuses as moved; the router asks the directory itself,
 * and where that names another script it sends the request there once more. The caller never sees the header.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

const freshReads = async () => ((await (await env.DIRECTORY_ADMIN.fetch('https://directory/')).json()) as { fresh: number }).fresh;

describe('a moved scope through the router', () => {
  it('is sent once more, body and all, to the script the directory names', async () => {
    const before = await freshReads();
    const res = await env.ROUTER.fetch('https://moved.example.com/api/items', { method: 'POST', body: '{"name":"a"}' });
    expect([res.status, res.headers.get('x-substrat-scope-moved')]).toEqual([200, null]);
    expect(await res.json()).toEqual({ served: 'new', method: 'POST', body: '{"name":"a"}' });
    expect(await freshReads()).toBe(before + 1);
  });

  it('where the directory names the same script, the refusal is passed on and the hostname is not asked again for 5 s', async () => {
    const before = await freshReads();
    for (const expected of [before + 1, before + 1]) {
      const res = await env.ROUTER.fetch('https://stuck.example.com/api/items');
      expect([res.status, res.headers.get('retry-after'), res.headers.get('x-substrat-scope-moved')]).toEqual([409, '5', null]);
      await res.arrayBuffer();
      expect(await freshReads()).toBe(expected);
    }
  });
});
