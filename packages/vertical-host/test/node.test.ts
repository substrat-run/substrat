/**
 * `serveNode` (#4591): the signal socket of `GET /api/reads` over a real node server and a REAL
 * `SqliteScopeHost` with signals on. What the socket decides is held by `readSignalsContractSuite`;
 * here it is the node half: that the upgrade completes, frames cross both ways, and a refusal before
 * the upgrade reaches the page as the status and mode it reads.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import WebSocket from 'ws';
import { platformActorId, principalId, scopeId, tenantId, z, type PrincipalId } from '@substrat-run/contracts';
import { READ_SIGNALS_BINDING, ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { readTogetherMod, READ_SIGNALS_SUITE_LIMITS } from '@substrat-run/contract-tests';
import { mountOperations } from '../src/operations-routes.js';
import { problemResponse } from '../src/errors.js';
import { readSignalsOn, serveNode } from '../src/node.js';

const operations = {
  'together/add': { input: z.object({}), http: { method: 'POST', path: '/notes' } },
  'together/count': { input: z.object({ label: z.string() }), http: { method: 'GET', path: '/count/{label}' } },
} as const;

const dirs = [mkdtempSync(join(tmpdir(), 'substrat-node-')), mkdtempSync(join(tmpdir(), 'substrat-node-off-'))];
const on = new SqliteScopeHost({ dir: dirs[0]!, readSignals: true, readSignalLimits: READ_SIGNALS_SUITE_LIMITS });
const off = new SqliteScopeHost({ dir: dirs[1]! });
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const alice = principalId.parse(ulid());
const servers: Server[] = [];
const pages: WebSocket[] = [];

/** The app on `host`, served on a free port, as alice (a real app resolves the person from the session). */
async function served(host: SqliteScopeHost, as: PrincipalId = alice): Promise<string> {
  const app = new Hono();
  app.onError((err, c) => problemResponse(c, err));
  mountOperations(app, operations, () => host.getScope(as, t, s), { reads: true });
  const port = await new Promise<number>((listening) => {
    servers.push(serveNode(app, { port: 0, hostname: '127.0.0.1', onListen: listening }));
  });
  return `127.0.0.1:${port}`;
}

beforeAll(async () => {
  for (const host of [on, off]) {
    host.registerModule(readTogetherMod);
    await host.admin.createTenant(staff, { id: t, slug: 'node-signals', name: 'Node signals' });
    await host.admin.grantEntitlement(staff, t, 'together');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
    await host.admin.activateScope(staff, t, s);
  }
});
afterAll(async () => {
  for (const ws of pages) ws.terminate();
  for (const server of servers) server.closeAllConnections();
  await Promise.all(servers.map((server) => new Promise((closed) => server.close(closed))));
  await on.close();
  await off.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Open the signal socket as this app's own page would. */
function open(at: string): { ws: WebSocket; frames: unknown[]; refused: Promise<{ status: number; mode: string | undefined }> } {
  const ws = new WebSocket(`ws://${at}/api/reads`, { headers: { origin: `http://${at}` } });
  const frames: unknown[] = [];
  pages.push(ws);
  // A refused page errors as it is refused, and again when cleanup ends it.
  ws.on('error', () => undefined);
  ws.on('message', (data) => frames.push(String(data) === 'pong' ? 'pong' : JSON.parse(String(data))));
  const refused = new Promise<{ status: number; mode: string | undefined }>((answered) => {
    ws.on('unexpected-response', (_req, res) => answered({ status: res.statusCode ?? 0, mode: res.headers['x-substrat-live'] as string | undefined }));
  });
  return { ws, frames, refused };
}

const until = async <T>(pick: () => T | undefined, ms = 1_500): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const found = pick();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`nothing came in ${ms} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('serveNode', () => {
  it('completes the upgrade, and a commit that changed a watched read reaches the page as `stale`', async () => {
    const at = await served(on);
    const asked = await fetch(`http://${at}/api/reads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, reads: [{ id: 'count', operation: 'together/count', input: { label: 'c' } }] }),
    });
    const token = ((await asked.json()) as { answers: { token: string }[] }).answers[0]!.token;
    const page = open(at);
    await new Promise((opened) => page.ws.once('open', opened));
    page.ws.send(JSON.stringify({ v: 1, watch: [{ id: 'count', operation: 'together/count', input: { label: 'c' }, have: token }] }));
    expect(await until(() => page.frames.find((f) => (f as { watching?: unknown }).watching))).toMatchObject({ watching: [{ id: 'count', live: 'full' }] });
    page.ws.send('ping');
    await (await on.getScope(alice, t, s)).invoke('together/add', { first: 0, count: 1 });
    await until(() => page.frames.find((f) => f === 'pong'));
    expect(await until(() => page.frames.find((f) => (f as { stale?: unknown }).stale))).toMatchObject({ stale: ['count'] });
    page.ws.close();
  });

  it('answers a refusal before the upgrade with the status and mode a page falls back on', async () => {
    const page = open(await served(off));
    expect(await page.refused).toEqual({ status: 501, mode: 'poll' });
  });

  /** The server still answers: what an `error` nobody heard would have ended. */
  const alive = async (at: string) => (await fetch(`http://${at}/api/count/c`)).status;

  it('survives a page that sends a malformed frame on an open signal socket', async () => {
    const at = await served(on);
    const page = open(at);
    await new Promise((opened) => page.ws.once('open', opened));
    const closed = new Promise((done) => page.ws.once('close', done));
    // A text frame a client sent unmasked: the server's receiver refuses it as an `error`.
    (page.ws as unknown as { _socket: Socket })._socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
    await closed;
    expect(await alive(at)).toBe(200);
  });

  it('survives a page that resets its connection while the app is still answering the upgrade', async () => {
    let entered!: () => void;
    const asked = new Promise<void>((r) => (entered = r));
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    const app = new Hono();
    app.get('/api/reads', async (c) => {
      entered();
      await held;
      return c.text('upgrade refused', 426);
    });
    app.get('/api/count/c', (c) => c.text('ok'));
    const port = await new Promise<number>((listening) => {
      servers.push(serveNode(app, { port: 0, hostname: '127.0.0.1', onListen: listening }));
    });
    const client = connect(port, '127.0.0.1');
    client.on('error', () => undefined);
    client.write(`GET /api/reads HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    await asked;
    client.resetAndDestroy();
    await new Promise((r) => setTimeout(r, 20));
    answer();
    await new Promise((r) => setTimeout(r, 20));
    expect(await alive(`127.0.0.1:${port}`)).toBe(200);
  });

  it('reads the switch the hosted path reads, off by default', () => {
    expect([readSignalsOn({}), readSignalsOn({ [READ_SIGNALS_BINDING]: 'on' }), readSignalsOn({ [READ_SIGNALS_BINDING]: '1' })]).toEqual([false, true, false]);
  });
});

describe('GET /api/reads without serveNode', () => {
  it('polls where nothing completes the upgrade the node host accepted', async () => {
    const app = new Hono();
    mountOperations(app, operations, () => on.getScope(alice, t, s), { reads: true });
    const res = await app.request('http://app.test/api/reads', { headers: { upgrade: 'websocket', origin: 'http://app.test' } });
    expect([res.status, res.headers.get('x-substrat-live')]).toEqual([501, 'poll']);
  });
});
