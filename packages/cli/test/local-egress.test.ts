import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isProjectEntry } from '../src/dev-egress-preload.js';
import { localOutboundOf } from '../src/dev-outbound.js';
import { publicReadLine } from '@substrat-run/contracts';
import { heldFetch, judgeLocalEgress, type LocalOutbound } from '../src/local-egress.js';

/** An app's own outbound `fetch` in a local run, held to what it declares (D-93 Q1). */
const DECLARED: LocalOutbound = { slug: 'acme', hosts: ['api.example.com', '*.box.example'], publicRead: false };
const ISSUER = 'https://id.example.net/';

describe('judgeLocalEgress', () => {
  const get = (url: string, outbound = DECLARED) => judgeLocalEgress({ method: 'GET', url, hasBody: false }, outbound, ISSUER);

  it.each([
    ['a declared host', 'https://api.example.com/v1'],
    ['a declared wildcard', 'https://eu.box.example/'],
    ['this machine', 'http://localhost:8879/jwks'],
    ['this machine by address', 'http://127.0.0.1:4000/'],
    ['this machine over IPv6', 'http://[::1]:4000/'],
    ["the platform's own host", 'https://crm.global.substrat.run/api'],
    ['the issuer the run signs in at', 'https://id.example.net/token'],
    ['an address that never leaves the process', 'data:text/plain,hi'],
  ])('sends a call to %s', (_, url) => {
    expect(get(url)).toEqual({ send: true, dropHeaders: [] });
  });

  it.each([
    ['an undeclared host', 'https://other.example.org/'],
    ["a wildcard's own apex", 'https://box.example/'],
    ['a host that only starts like this machine', 'https://localhost.example.org/'],
    ['a private address', 'http://192.168.1.4/'],
  ])('refuses %s', (_, url) => {
    expect(get(url).send).toBe(false);
  });

  it('lets a declared public read through without credentials, and nothing but a read (D-86)', () => {
    const reader = { ...DECLARED, publicRead: true };
    expect(get('https://other.example.org/', reader)).toEqual({ send: true, dropHeaders: expect.arrayContaining(['authorization', 'cookie']) });
    expect(judgeLocalEgress({ method: 'POST', url: 'https://other.example.org/', hasBody: true }, reader, ISSUER).send).toBe(false);
  });
});

describe('heldFetch', () => {
  const answered = (url: string, redirected: boolean) => Object.defineProperties(new Response('body'), { url: { value: url }, redirected: { value: redirected } });

  it('judges a Request as it judges an address, and sends neither when refused', async () => {
    const send = vi.fn<typeof fetch>();
    const refused = vi.fn();
    const held = heldFetch(send, DECLARED, () => undefined, refused);
    for (const input of ['https://other.example.org/', new URL('https://other.example.org/'), new Request('https://other.example.org/')]) {
      expect((await held(input)).status).toBe(403);
    }
    expect(send).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledTimes(3);
  });

  it('answers the public-read line itself: https on every hop, no credentials, and only where one is declared', async () => {
    const hops: Record<string, string> = { 'https://files.example.org/a': '/b', 'https://files.example.org/b': 'http://files.example.org/c' };
    const send = vi.fn<typeof fetch>(async (url) =>
      hops[String(url)] ? new Response(null, { status: 302, headers: { location: hops[String(url)]! } }) : new Response('file'),
    );
    const reader = heldFetch(send, { ...DECLARED, publicRead: true }, () => undefined, () => {});
    expect(await (await reader(...publicReadLine('https://files.example.org/x?sig=1', { headers: { authorization: 'Bearer t', range: 'bytes=0-1' } }))).text()).toBe('file');
    expect([send.mock.calls[0]![0], Object.fromEntries(send.mock.calls[0]![1]!.headers as Headers)]).toEqual(['https://files.example.org/x?sig=1', { range: 'bytes=0-1' }]);
    send.mockClear();
    expect((await reader(...publicReadLine('https://files.example.org/a'))).status).toBe(403);
    expect(send.mock.calls.map(([url]) => url)).toEqual(['https://files.example.org/a', 'https://files.example.org/b']);
    send.mockClear();
    expect((await heldFetch(send, DECLARED, () => undefined, () => {})(...publicReadLine('https://api.example.com/x'))).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses an answer a redirect brought from an undeclared host', async () => {
    const at = (url: string) => heldFetch(async () => answered(url, true), DECLARED, () => undefined, () => {})('https://api.example.com/');
    expect((await at('https://eu.box.example/file')).status).toBe(200);
    expect(await (await at('https://other.example.org/file')).json()).toMatchObject({ error: 'outbound refused', host: 'other.example.org' });
  });

  it('strips credentials from a public read, whichever way they were passed', async () => {
    const send = vi.fn<typeof fetch>(async () => new Response('ok'));
    const held = heldFetch(send, { ...DECLARED, publicRead: true }, () => undefined, () => {});
    const headers = { authorization: 'Bearer t', accept: 'text/html' };
    await held('https://other.example.org/', { headers });
    await held(new Request('https://other.example.org/', { headers }));
    for (const [, init] of send.mock.calls) expect([...new Headers(init?.headers)]).toEqual([['accept', 'text/html']]);
  });
});

describe('isProjectEntry', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-entry-'));
    for (const path of ['app/src', 'app/node_modules/tool', 'linked']) mkdirSync(join(dir, path), { recursive: true });
    for (const file of ['app/src/server.ts', 'app/node_modules/tool/cli.js', 'linked/cli.js']) writeFileSync(join(dir, file), '');
    symlinkSync(join(dir, 'linked'), join(dir, 'app/node_modules/linked'), process.platform === 'win32' ? 'junction' : 'dir');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    ["the project's own file", 'app/src/server.ts', true],
    ['an installed tool', 'app/node_modules/tool/cli.js', false],
    ['a tool linked into node_modules', 'app/node_modules/linked/cli.js', false],
    ['a file outside the project', 'linked/cli.js', false],
  ])('%s', (_, entry, expected) => {
    expect(isProjectEntry(join(dir, entry), join(dir, 'app'))).toBe(expected);
  });

  it('reads the declaration a push would send, and holds to no host one it would refuse', () => {
    const write = (substrat: object) => writeFileSync(join(dir, 'app/package.json'), JSON.stringify({ substrat }));
    write({ slug: 'acme', outbound: ['api.example.com'], publicRead: true });
    expect(localOutboundOf(join(dir, 'app'))).toEqual({ outbound: { slug: 'acme', hosts: ['api.example.com'], publicRead: true } });
    write({ slug: 'acme', outbound: ['https://api.example.com/'] });
    expect(localOutboundOf(join(dir, 'app'))).toEqual({
      outbound: { slug: 'acme', hosts: [], publicRead: false },
      problem: expect.stringContaining('substrat.outbound is not a list of hosts a push accepts'),
    });
  });
});
