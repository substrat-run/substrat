/**
 * A container pass's door, reached by Node's own `fetch` (D-85). Hosted, the boot hands the pass
 * `globalThis.fetch.bind(globalThis)`: the runtime's `fetch`, which takes no `SizedByteStream`. Given
 * one as it is, Node sends `"[object Object]"` under the file's `content-length`, and undici fails the
 * request with `TypeError: fetch failed` (`UND_ERR_REQ_CONTENT_LENGTH_MISMATCH`). Every `files.put` of
 * a hosted pass failed that way, while every suite stayed green: the contract suite reaches the door
 * through an in-process stand-in, which never sends a request.
 *
 * So the door here is a real HTTP server, and the pass gets exactly what the boot gives it.
 */
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { bytesStream } from '../src/byte-stream.js';
import { containerPass } from '../src/container-pass-sdk.js';
import type { FetchLike } from '../src/connector-transport.js';

interface Landed {
  readonly path: string;
  readonly contentLength: string | undefined;
  readonly bytes: Uint8Array;
}

async function bodyOf(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}

/** A door that answers the pass's calls and keeps every file it is sent. */
async function serveDoor(): Promise<{ origin: string; files: Landed[]; committed: unknown[]; failed: unknown[]; close(): Promise<void> }> {
  const files: Landed[] = [];
  const committed: unknown[] = [];
  const failed: unknown[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      const bytes = await bodyOf(req);
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (req.url === '/pass') {
        return json(200, {
          run: { id: 'run-1', module: 'm', job: 'encode', instance: 'i' },
          payload: null,
          cursor: null,
          counters: {},
          definitionVersion: null,
          renewEveryMs: 60_000,
        });
      }
      if (req.url === '/files' && req.method === 'POST') {
        files.push({ path: req.url, contentLength: req.headers['content-length'], bytes });
        return json(200, { id: `file-${files.length}`, size: bytes.byteLength });
      }
      if (req.url === '/commit') {
        committed.push(JSON.parse(new TextDecoder().decode(bytes)));
        return json(200, {});
      }
      if (req.url === '/fail') {
        failed.push(JSON.parse(new TextDecoder().decode(bytes)));
        return json(200, {});
      }
      return json(200, {});
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    files,
    committed,
    failed,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** What the boot hands the pass: the runtime's `fetch`, bound, not a `FetchLike` built by `fetchLikeOf`. */
const bootFetch = globalThis.fetch.bind(globalThis) as unknown as FetchLike;

describe("a container pass stores files through Node's own fetch", { timeout: 20_000 }, () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  const entity = { type: 'episode', id: 'ep-1' } as never;
  const sizes = [0, 15, 1024 * 1024 + 7];

  it.each(sizes)('a buffer of %i bytes lands whole', async (size) => {
    const door = await serveDoor();
    close = door.close;
    const body = new Uint8Array(size).map((_, i) => i % 251);
    await containerPass(async (pass) => {
      await pass.files.put({ entity, filename: 'out.mp3', contentType: 'audio/mpeg', body });
      return { done: true };
    })({ door: door.origin, fetch: bootFetch });

    expect(door.failed).toEqual([]);
    expect(door.committed).toHaveLength(1);
    expect(door.files).toHaveLength(1);
    expect(door.files[0]!.contentLength).toBe(String(size));
    expect(door.files[0]!.bytes).toEqual(body);
  });

  it('a sized stream lands whole', async () => {
    const door = await serveDoor();
    close = door.close;
    const bytes = new Uint8Array(1024 * 1024 + 3).map((_, i) => i % 13);
    await containerPass(async (pass) => {
      await pass.files.put({ entity, filename: 'out.mp3', contentType: 'audio/mpeg', body: bytesStream(bytes) });
      return { done: true };
    })({ door: door.origin, fetch: bootFetch });

    expect(door.failed).toEqual([]);
    expect(door.files[0]!.bytes).toEqual(bytes);
  });
});
