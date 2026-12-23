/**
 * The local router in front of wrangler's assets (#4636). With a declared build command wrangler
 * computes each asset's tag when the run starts and never again, so a rebuilt file answers its old
 * tag with a 304. The stand-in entry below does the same.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { localRouter } from '../src/serve.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});
const listen = async (server: Server) => {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
};

const ASSET_TAG = '"9b72cbd77563e15989cb90e20fa26c8b"';

it('offers no revalidation for an asset, and leaves the routes of the app theirs', async () => {
  let body = 'first build';
  const entry = createServer((req, res) => {
    const api = req.url === '/api/thing';
    const etag = api ? '"7"' : ASSET_TAG;
    const headers = { etag, 'cache-control': 'public, max-age=0, must-revalidate', ...(api ? {} : { 'cf-cache-status': 'HIT' }) };
    if (req.headers['if-none-match'] === etag) return void res.writeHead(304, headers).end();
    res.writeHead(200, headers).end(body);
  });
  const port = await listen(localRouter(await listen(entry), () => undefined));
  const get = (path: string, ifNoneMatch?: string) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((done, fail) => {
      const headers = ifNoneMatch === undefined ? {} : { 'if-none-match': ifNoneMatch };
      request({ host: '127.0.0.1', port, path, headers }, (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => done({ status: res.statusCode!, headers: res.headers, body: text }));
      })
        .on('error', fail)
        .end();
    });

  const first = await get('/assets/a.css');
  expect([first.headers.etag, first.headers['cache-control']]).toEqual([undefined, 'no-store']);
  // A tag the browser kept from before, weak or strong, is not passed on: the entry would answer 304.
  body = 'second build';
  for (const kept of [ASSET_TAG, `W/${ASSET_TAG}`]) {
    const reload = await get('/assets/a.css', kept);
    expect([reload.status, reload.body]).toEqual([200, 'second build']);
  }

  const api = await get('/api/thing');
  expect([api.headers.etag, api.headers['cache-control']]).toEqual(['"7"', 'public, max-age=0, must-revalidate']);
  expect((await get('/api/thing', '"7"')).status).toBe(304);
});
