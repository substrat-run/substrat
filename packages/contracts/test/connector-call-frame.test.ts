import { describe, expect, it } from 'vitest';
import { connectorCallFrame, readConnectorCallFrame, type ConnectorCallByteStream } from '../src/index.js';

/** The frame a call and its declared attachments cross a hop in (#3377). */

const bytes = (text: string) => new TextEncoder().encode(text);

/** A stream of `pieces`, saying whether it was cancelled. */
function source(...pieces: Uint8Array[]) {
  const seen = { cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces.shift();
      if (piece) controller.enqueue(piece);
      else controller.close();
    },
    cancel: () => void (seen.cancelled = true),
  }, { highWaterMark: 0 });
  return Object.assign(seen, { stream });
}

const read = async (stream: ConnectorCallByteStream): Promise<Uint8Array> => {
  const pieces: number[] = [];
  await drain(stream, (piece) => pieces.push(...piece));
  return new Uint8Array(pieces);
};
const drain = async (stream: ConnectorCallByteStream, take: (piece: Uint8Array) => void) => {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    take(value!);
  }
};
const text = async (stream: ConnectorCallByteStream) => new TextDecoder().decode(await read(stream));

const callOf = (...lengths: number[]) => ({
  role: 'dispatch',
  note: 'åäö',
  opened: { cells: [], attachments: lengths.map((length, i) => ({ id: `a${i}`, filename: `${i}.pdf`, contentType: 'application/pdf', length })) },
});
const frame = (call: unknown, ...files: string[]) =>
  connectorCallFrame(JSON.stringify(call), files.map((f) => ({ stream: source(bytes(f)).stream, length: f.length })));
/** The frame's own bytes, handed out again `size` at a time, so no boundary lines up with a chunk. */
const rechunked = (whole: Uint8Array, size: number) =>
  source(...Array.from({ length: Math.ceil(whole.byteLength / size) }, (_, i) => whole.slice(i * size, (i + 1) * size)));

describe('a connector call framed with its attachments', () => {
  it.each([1, 3, 7, 10_000])('reads back the call and each attachment, an empty one included, in chunks of %i', async (size) => {
    const call = callOf(5, 0, 6);
    const got = await readConnectorCallFrame(rechunked(await read(frame(call, 'first', '', 'second')), size).stream);
    expect(got.call).toEqual(call);
    expect(got.attachments).toHaveLength(3);
    expect([await text(got.attachments[0]!), await text(got.attachments[1]!), await text(got.attachments[2]!)]).toEqual(['first', '', 'second']);
  });

  it.each([
    ['short of', 'doc', 4, /ended after 3 bytes; the call declares 4/],
    ['past', 'document', 4, /carried more than the 4 bytes/],
  ])('errors the body of a source that ends %s its declared length, and lets the rest go', async (_, file, length, message) => {
    const after = source(bytes('x'));
    const body = connectorCallFrame(JSON.stringify(callOf(length, 1)), [{ stream: source(bytes(file)).stream, length }, { stream: after.stream, length: 1 }]);
    await expect(read(body)).rejects.toThrow(message);
    expect(after.cancelled).toBe(true);
  });

  it.each([
    ['inside the attachment', 3],
    ['after its last byte, before its end mark', 1],
  ])("a body cut %s never hands on the attachment's last bytes", async (_, missing) => {
    const whole = await read(frame(callOf(6), 'second'));
    const got = await readConnectorCallFrame(rechunked(whole.slice(0, whole.byteLength - missing), 10_000).stream);
    let size = 0;
    await expect(drain(got.attachments[0]!, (piece) => (size += piece.byteLength))).rejects.toThrow(/body ended/);
    expect(size).toBeLessThan(6);
  });

  it('refuses a body that ends inside its call, and lets it go', async () => {
    const whole = await read(frame(callOf(1), 'x'));
    await expect(readConnectorCallFrame(source(whole.slice(0, 20)).stream)).rejects.toThrow(/ended inside its call/);
  });

  it('refuses an attachment read ahead of the one in front of it', async () => {
    const got = await readConnectorCallFrame(frame(callOf(5, 6), 'first', 'second'));
    await expect(read(got.attachments[1]!)).rejects.toThrow(/in the order it declares them/);
    expect(await text(got.attachments[0]!)).toBe('first');
  });

  it('steps over a cancelled attachment, and lets the body go once nobody is left to read it', async () => {
    const whole = await read(frame(callOf(5, 6), 'first', 'second'));
    const stepped = await readConnectorCallFrame(rechunked(whole, 3).stream);
    await stepped.attachments[0]!.getReader().cancel();
    expect(await text(stepped.attachments[1]!)).toBe('second');

    const body = rechunked(whole, 3);
    const unread = await readConnectorCallFrame(body.stream);
    await unread.attachments[0]!.getReader().cancel();
    expect(body.cancelled).toBe(false);
    await unread.attachments[1]!.getReader().cancel();
    expect(body.cancelled).toBe(true);
  });
});
