/**
 * A file a pass puts through the in-process door (`localContainerPasses`) streams, as it does hosted.
 * The pass SDK sends through `fetchLikeOf`, which hands the door a plain stream with its length in
 * `content-length`. The door takes that length rather than reading the stream to learn it: a large
 * output reaches `files.upload` unread, and one over `CONTAINER_PASS_FILE_MAX` is refused before a
 * byte of it is read, instead of being held whole first (#2498: a body too large to hold).
 */
import { describe, expect, it } from 'vitest';
import { attachmentRecord, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  CONTAINER_PASS_DOOR_HOST,
  fetchLikeOf,
  localContainerPasses,
  type ConnectorResponse,
  type ContainerPassDoorDeps,
  type ContainerPassFiles,
  type FetchLike,
} from '../src/index.js';
import { CONTAINER_PASS_FILE_MAX } from '../src/container-pass.js';

const CHUNK = 64 * 1024;
const CHUNKS = 8;

/** A source of `CHUNKS` chunks that counts how many have been pulled from it. */
function countedSource(): { stream: ReadableStream<Uint8Array>; pulled: () => number } {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (pulled === CHUNKS) return controller.close();
        controller.enqueue(new Uint8Array(CHUNK).fill(pulled % 251));
        pulled += 1;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, pulled: () => pulled };
}

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<number> {
  let total = 0;
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) total += chunk.byteLength;
  return total;
}

/** Put one sized body through the in-process door, as the pass SDK sends it; the door's answer and what `upload` saw. */
async function put(length: number, source: ReadableStream<Uint8Array>, pulled: () => number) {
  const uploads: { length: number; pulledAtUpload: number; read: number }[] = [];
  const files: ContainerPassFiles = {
    openStream: async () => null,
    upload: async (input) => {
      const body = input.body as { stream: ReadableStream<Uint8Array>; length: number };
      const pulledAtUpload = pulled();
      uploads.push({ length: body.length, pulledAtUpload, read: await bytesOf(body.stream) });
      return attachmentRecord.parse({
        id: 'file-1',
        entity: input.entity,
        filename: input.filename,
        contentType: input.contentType,
        size: body.length,
        sha256: '0'.repeat(64),
        visibility: 'internal',
        createdBy: 'system',
        createdAt: '2026-12-06T00:00:00.000Z',
      });
    },
  };
  let status = 0;
  const launcher = localContainerPasses({
    jobs: {
      encode: {
        placement: { runtime: 'node24', instance: 'lite', passDeadlineMs: 60_000 },
        entry: async (env) => {
          const send: FetchLike = fetchLikeOf(env.fetch as never);
          const res: ConnectorResponse = await send(`http://${CONTAINER_PASS_DOOR_HOST}/files`, {
            method: 'POST',
            headers: {
              'x-substrat-attachment': JSON.stringify({ entity: { entityType: 'episode', entityId: 'ep-1' }, filename: 'out.mp3', contentType: 'audio/mpeg' }),
            },
            body: { stream: source, length },
          });
          status = res.status;
        },
      },
    },
  });
  const ticket = { job: 'encode' } as unknown as ContainerPassDoorDeps['ticket'];
  await launcher.launch({
    tenantId: 't' as TenantId,
    scopeId: 's' as ScopeId,
    placement: { runtime: 'node24', instance: 'lite', passDeadlineMs: 60_000 },
    ticket,
    // The lease is always held; the launcher's bookkeeping after the entry is not under test.
    door: async () => ({
      store: { beginStep: async () => ({ held: true }) } as unknown as ContainerPassDoorDeps['store'],
      ticket,
      now: () => '2026-12-06T00:00:00.000Z',
      files: async () => files,
    }),
  });
  await launcher.settled();
  return { status, uploads };
}

describe('a pass puts a file through the in-process door without the door holding it whole', () => {
  it('streams the body to upload, sized by its content-length, unread when upload gets it', async () => {
    const source = countedSource();
    const { status, uploads } = await put(CHUNK * CHUNKS, source.stream, source.pulled);
    expect(status).toBe(201);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.length).toBe(CHUNK * CHUNKS);
    expect(uploads[0]!.read).toBe(CHUNK * CHUNKS);
    expect(uploads[0]!.pulledAtUpload).toBeLessThan(CHUNKS);
  });

  it('refuses a file over the cap by its declared length, before reading the stream', async () => {
    const source = countedSource();
    const { status, uploads } = await put(CONTAINER_PASS_FILE_MAX + 1, source.stream, source.pulled);
    expect(status).toBe(413);
    expect(uploads).toEqual([]);
    expect(source.pulled()).toBeLessThan(CHUNKS);
  });
});
