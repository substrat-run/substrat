/**
 * `substrat serve`'s local router passes a WebSocket handshake to the entry and joins the two sockets
 * (#4361 row 6): the signal socket at `GET /api/reads`, as the hosted router passes it.
 */
import { afterEach, expect, it } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { localRouter } from '../src/serve.js';

const servers: Server[] = [];
/** An upgraded socket is the server's no longer, and would hold it open. */
const upgraded: Socket[] = [];
afterEach(async () => {
  for (const socket of upgraded.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});
const listen = async (server: Server) => {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
};

it('joins an upgrade to the entry, hands on a refused one as it is, and refuses the platform verbs', async () => {
  const entry = createServer();
  entry.on('upgrade', (req, socket: Socket) => {
    upgraded.push(socket);
    // A refusal the entry sends in chunks: the router answers it whole, with its length.
    if (req.url !== '/api/reads') {
      return socket.end(
        'HTTP/1.1 426 Upgrade Required\r\ncontent-type: application/problem+json\r\nx-substrat-live: not-an-upgrade\r\n' +
          'transfer-encoding: chunked\r\n\r\na\r\n{"status":\r\n4\r\n426}\r\n0\r\n\r\n',
      );
    }
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: echo\r\nconnection: Upgrade\r\nx-host: ${req.headers.host}\r\n\r\n`);
    socket.on('data', (chunk) => socket.write(chunk));
  });
  const port = await listen(localRouter(await listen(entry), () => undefined));

  const ask = (path: string) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body?: string; socket?: Socket }>((done, fail) => {
      const req = request({ host: '127.0.0.1', port, path, headers: { connection: 'Upgrade', upgrade: 'echo', host: 'todo.localhost' } });
      req.on('upgrade', (res, socket) => done({ status: res.statusCode!, headers: res.headers, socket }));
      req.on('response', (res) => {
        let body = '';
        res.on('data', (c: Buffer) => (body += c.toString()));
        res.on('end', () => done({ status: res.statusCode!, headers: res.headers, body }));
      });
      req.on('error', fail);
      req.end();
    });

  const joined = await ask('/api/reads');
  expect([joined.status, joined.headers['x-host']]).toEqual([101, 'todo.localhost']);
  const echoed = new Promise<string>((done) => joined.socket!.once('data', (c: Buffer) => done(c.toString())));
  joined.socket!.write('watch');
  expect(await echoed).toBe('watch');
  joined.socket!.destroy();

  const refused = await ask('/api/other');
  expect([refused.status, refused.headers['x-substrat-live'], refused.body]).toEqual([426, 'not-an-upgrade', '{"status":426}']);
  expect((await ask('/internal/drain')).status).toBe(404);
});
