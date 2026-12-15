/**
 * `@substrat-run/vertical-host/node`: serve an app's Hono app from node (#4591), with the signal socket
 * of `GET /api/reads` completed here. A worker never imports this: it holds node's HTTP server and a
 * WebSocket server, which a Worker does not have.
 *
 * ```ts
 * import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
 * import { readSignalsOn, serveNode } from '@substrat-run/vertical-host/node';
 *
 * const host = new SqliteScopeHost({ dir: './data', readSignals: readSignalsOn(process.env) });
 * serveNode(app, { port: 8891 });
 * ```
 *
 * Signals on the node host cover one process: its write notes are in memory. An install run as
 * several processes over the same files leaves `SUBSTRAT_READ_SIGNALS` off, and its pages poll.
 */
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { serve } from '@hono/node-server';
import { WebSocketServer, type RawData } from 'ws';
import { PROBLEM_CONTENT_TYPE, problemForStatus } from '@substrat-run/contracts';
import { READ_SIGNALS_BINDING, READ_SIGNALS_ON, type AcceptedReadSignals } from '@substrat-run/kernel';
import { READ_SIGNALS_UPGRADE, type ReadSignalsUpgrade } from './read-signals-upgrade.js';

/** What `serveNode` serves: a Hono app, or anything with its `fetch`. */
export interface NodeApp {
  fetch(request: Request, env?: unknown): Response | Promise<Response>;
}

export interface ServeNodeOptions {
  port: number;
  /** Where to listen. Node's default (every interface) when omitted. */
  hostname?: string;
  /** Called once the server listens, with the port it took. */
  onListen?: (port: number) => void;
}

/**
 * Whether signals for reads are on, read from the process environment: `SUBSTRAT_READ_SIGNALS=on`,
 * the switch the hosted path reads. Off by default. Pass it to `SqliteScopeHost`'s `readSignals`.
 */
export function readSignalsOn(env: Record<string, string | undefined>): boolean {
  return env[READ_SIGNALS_BINDING] === READ_SIGNALS_ON;
}

/**
 * Serve `app` on node: every request through `app.fetch`, and an upgrade to the signal socket
 * completed here when the host accepts it. Any other upgrade is answered with what the app answers.
 */
export function serveNode(app: NodeApp, options: ServeNodeOptions): Server {
  const server = serve(
    { fetch: (request, env) => app.fetch(request, env), port: options.port, ...(options.hostname === undefined ? {} : { hostname: options.hostname }) },
    (info) => options.onListen?.(info.port),
  ) as Server;
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node takes its own error listener off a socket it hands to `upgrade`, and the app is asked before
    // `ws` adds one: a page that resets meanwhile must not take the process down with it.
    socket.on('error', () => socket.destroy());
    void upgradeOne(app, sockets, req, socket, head).catch(() => {
      if (socket.destroyed) return;
      const problem = problemForStatus(500, 'the signal socket could not be opened; poll instead');
      writeAnswer(socket, new Response(JSON.stringify(problem), { status: 500, headers: { 'content-type': PROBLEM_CONTENT_TYPE } }));
    });
  });
  server.on('close', () => sockets.close());
  return server;
}

async function upgradeOne(app: NodeApp, sockets: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  let accepted: AcceptedReadSignals | null = null;
  const upgrade: ReadSignalsUpgrade = (signals) => {
    accepted = signals;
    // What the route returns while the socket is completed here; never written to the page.
    return new Response(null, { status: 200 });
  };
  const answer = await app.fetch(requestOf(req), { [READ_SIGNALS_UPGRADE]: upgrade });
  const signals = accepted as AcceptedReadSignals | null;
  if (signals === null) {
    writeAnswer(socket, answer);
    return;
  }
  sockets.handleUpgrade(req, socket, head, (ws) => {
    const channel = signals.attach({
      send: (text) => ws.send(text),
      close: (code, reason) => ws.close(code, reason),
    });
    ws.on('message', (data: RawData, binary: boolean) => {
      if (!binary) channel.message(textOf(data));
    });
    // A malformed frame (unmasked, bad UTF-8, too large) is an `error` on the socket, then a close,
    // which still tells the channel. Unheard, it would end the process.
    ws.on('error', () => ws.terminate());
    ws.on('close', () => channel.closed());
  });
}

function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data as ArrayBuffer).toString('utf8');
}

/** The upgrade request as the app reads it. */
function requestOf(req: IncomingMessage): Request {
  const headers = new Headers();
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  return new Request(url, { method: req.method ?? 'GET', headers });
}

/** An answer that is not an upgrade, written on the raw socket, which then closes. */
function writeAnswer(socket: Duplex, answer: Response): void {
  void answer.text().then(
    (body) => {
      if (socket.destroyed) return;
      const bytes = Buffer.from(body, 'utf8');
      const lines = [`HTTP/1.1 ${answer.status} ${answer.statusText || 'Refused'}`];
      answer.headers.forEach((value, name) => {
        if (name !== 'content-length' && name !== 'connection') lines.push(`${name}: ${value}`);
      });
      lines.push(`content-length: ${bytes.length}`, 'connection: close', '', '');
      socket.end(Buffer.concat([Buffer.from(lines.join('\r\n'), 'utf8'), bytes]));
    },
    () => socket.destroy(),
  );
}
