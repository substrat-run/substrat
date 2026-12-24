import { connectorCallOpened, connectorSendMessage } from './vertical-connector.js';

/**
 * One connector call and the bytes of the attachments it declares, as one HTTP body (#3377, D-73).
 *
 * A dispatch declares what the platform opened for it (`connectorCallOpened`): each attachment's id,
 * filename and length, with the bytes beside the call, in the order declared, never inside it. In
 * process they are handed beside the call as streams. Across a hop the call is a request, and a request
 * has one body, so this frames both into it:
 *
 *   4 bytes, big-endian: the length of the call
 *   the call, JSON, UTF-8
 *   for each attachment the call declares, in that order: its bytes, then one end mark
 *
 * Nothing here holds a file. The writer takes a chunk from an attachment when its reader asks for one,
 * and the reader hands it on the same way.
 *
 * **A document cut short never reads as whole.** The writer sends an attachment's end mark only once its
 * source ended exactly where the call declared, and the reader holds the chunk that completes an
 * attachment back until it has read the mark. A source that ends early or runs on, and a body cut
 * anywhere, therefore error the attachment's stream before its last bytes are handed on.
 *
 * Structural stream types, as the kernel's `ByteStream` is: a connector compiles against no platform's.
 */

/** What a framed call is sent as. A call with no bytes beside it stays `application/json`. */
export const CONNECTOR_CALL_FRAME_CONTENT_TYPE = 'application/vnd.substrat.connector-call';

/** A web `ReadableStream<Uint8Array>`, structurally. */
export interface ConnectorCallByteStream {
  getReader(): {
    read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
    cancel(reason?: unknown): Promise<void>;
    releaseLock(): void;
  };
}

const CALL_LENGTH_BYTES = 4;
const END_MARK = 1;

/**
 * Frame `call`, already serialised, with each attachment's bytes in the order the call declares them.
 * Cancelling the body cancels every attachment not yet sent whole, and so does a source that fails.
 */
export function connectorCallFrame(
  call: string,
  attachments: readonly { readonly stream: ConnectorCallByteStream; readonly length: number }[],
): ConnectorCallByteStream {
  const json = new TextEncoder().encode(call);
  const head = new Uint8Array(CALL_LENGTH_BYTES + json.byteLength);
  new DataView(head.buffer).setUint32(0, json.byteLength);
  head.set(json, CALL_LENGTH_BYTES);

  const sources = attachments.map((a) => ({ reader: a.stream.getReader(), length: a.length, sent: 0 }));
  let headSent = false;
  let at = 0;
  const release = async (reason: unknown) => {
    for (const source of sources.slice(at)) await source.reader.cancel(reason).catch(() => {});
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          if (!headSent) {
            headSent = true;
            controller.enqueue(head);
            if (sources.length === 0) controller.close();
            return;
          }
          const source = sources[at]!;
          for (;;) {
            const { done, value } = await source.reader.read();
            if (done) {
              if (source.sent !== source.length) throw new Error(`attachment ${at + 1} of the call ended after ${source.sent} bytes; the call declares ${source.length}`);
              controller.enqueue(new Uint8Array([END_MARK]));
              at += 1;
              if (at === sources.length) controller.close();
              return;
            }
            if (!value) throw new Error(`attachment ${at + 1} of the call yielded a read with neither a chunk nor its end`);
            if (value.byteLength === 0) continue;
            source.sent += value.byteLength;
            if (source.sent > source.length) throw new Error(`attachment ${at + 1} of the call carried more than the ${source.length} bytes the call declares`);
            controller.enqueue(value);
            return;
          }
        } catch (e) {
          controller.error(e);
          await release(e);
        }
      },
      cancel: release,
    },
    { highWaterMark: 0 },
  );
}

/** A framed call as its receiver reads it: the call, unparsed by any contract, and each attachment's bytes. */
export interface ConnectorCallFrameRead {
  readonly call: unknown;
  /**
   * One stream per attachment the call declares, in that order. They share one body, so they are read in
   * that order: reading one before the one in front of it was read to its end or cancelled errors it.
   */
  readonly attachments: ConnectorCallByteStream[];
}

/**
 * Read a framed call ({@link connectorCallFrame}). Throws when the body does not start with a whole call
 * or the call's declared attachments do not read; nothing of an attachment has been read by then.
 */
export async function readConnectorCallFrame(body: ConnectorCallByteStream): Promise<ConnectorCallFrameRead> {
  const reader = body.getReader();
  let held: Uint8Array = new Uint8Array(0);
  /** At most `max` of the next bytes, at least one; `null` at the end of the body. */
  const take = async (max: number): Promise<Uint8Array | null> => {
    while (held.byteLength === 0) {
      const { done, value } = await reader.read();
      if (done) return null;
      if (value) held = value;
    }
    const piece = held.subarray(0, max);
    held = held.subarray(piece.byteLength);
    return piece;
  };
  const exactly = async (length: number): Promise<Uint8Array> => {
    const pieces: Uint8Array[] = [];
    for (let size = 0; size < length; ) {
      const piece = await take(length - size);
      if (!piece) throw new Error('a framed connector call ended inside its call');
      pieces.push(piece);
      size += piece.byteLength;
    }
    const whole = new Uint8Array(length);
    let at = 0;
    for (const piece of pieces) {
      whole.set(piece, at);
      at += piece.byteLength;
    }
    return whole;
  };

  let call: unknown;
  let lengths: number[];
  try {
    const size = await exactly(CALL_LENGTH_BYTES);
    const json = await exactly(new DataView(size.buffer).getUint32(0));
    call = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
    const read = call as { role?: unknown; opened?: { attachments?: unknown }; message?: { attachments?: unknown } } | null;
    // A send (§5.2) names its attachments in its message, by size; a dispatch declares what was opened for it.
    lengths =
      read?.role === 'send'
        ? connectorSendMessage.shape.attachments.parse(read.message?.attachments ?? []).map((a) => a.size)
        : connectorCallOpened.shape.attachments.parse(read?.opened?.attachments ?? []).map((a) => a.length);
  } catch (e) {
    await reader.cancel(e).catch(() => {});
    throw e;
  }

  const parts = lengths.map((left) => ({ left, ended: false, cancelled: false }));
  type Part = (typeof parts)[number];
  /** The next piece of a part, or `null` once it is whole. Its last piece only after its end mark. */
  const next = async (part: Part): Promise<Uint8Array | null> => {
    const piece = part.left > 0 ? await take(part.left) : null;
    if (part.left > 0 && !piece) throw new Error(`the call's body ended with ${part.left} bytes of an attachment still to come`);
    // A copy: what is held is a view of the same chunk, and a consumer may take the buffer it is handed.
    const own = piece ? piece.slice() : null;
    part.left -= own?.byteLength ?? 0;
    if (part.left === 0) {
      const mark = await take(1);
      if (mark?.[0] !== END_MARK) throw new Error("the call's body ended before an attachment was marked whole");
      part.ended = true;
    }
    return own;
  };
  // One body under every part, so one read at a time.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = turn.then(work);
    turn = done.catch(() => {});
    return done;
  };

  const attachments = parts.map(
    (part, index) =>
      new ReadableStream<Uint8Array>(
        {
          pull: (controller) =>
            inTurn(async () => {
              if (part.cancelled) return;
              try {
                for (const earlier of parts.slice(0, index)) {
                  if (!earlier.ended && !earlier.cancelled) throw new Error("the attachments of a call are read in the order it declares them");
                  while (!earlier.ended) await next(earlier);
                }
                const piece = part.ended ? null : await next(part);
                // Cancelled while the read was out: there is nobody to hand it to.
                if (part.cancelled) return;
                if (piece) controller.enqueue(piece);
                if (part.ended) controller.close();
              } catch (e) {
                controller.error(e);
              }
            }),
          async cancel(reason) {
            part.cancelled = true;
            // Nobody is left to read the body: let its sender go.
            if (parts.every((p) => p.ended || p.cancelled)) await reader.cancel(reason).catch(() => {});
          },
        },
        { highWaterMark: 0 },
      ),
  );
  return { call, attachments };
}
