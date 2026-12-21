import { CONNECTOR_CALL_FRAME_CONTENT_TYPE, CONNECTOR_CALL_PATH, readConnectorCallFrame } from '@substrat-run/contracts';

/**
 * A connector script that only reads what it is sent (`test/connector-call-frame.test.ts`): it answers
 * the call it was handed and what each attachment beside it came to, or `cut` with why one did not
 * arrive whole. It stands in for a connector whose dispatch sends a document on.
 */
export default {
  async fetch(request: Request): Promise<Response> {
    const answer = (result: unknown) => Response.json({ ok: true, result, state: [], uses: [] });
    if (new URL(request.url).pathname !== CONNECTOR_CALL_PATH) return Response.json({ error: 'not the call path' }, { status: 404 });
    if (request.headers.get('content-type') !== CONNECTOR_CALL_FRAME_CONTENT_TYPE) return answer({ call: await request.json(), files: [] });
    const { call, attachments } = await readConnectorCallFrame(request.body!);
    const files: { size: number; sum: number }[] = [];
    try {
      for (const stream of attachments) {
        const file = { size: 0, sum: 0 };
        const reader = stream.getReader();
        for (let read = await reader.read(); !read.done; read = await reader.read()) {
          file.size += read.value!.byteLength;
          for (const byte of read.value!) file.sum = (file.sum * 31 + byte) % 1_000_003;
        }
        files.push(file);
      }
    } catch (e) {
      return answer({ cut: e instanceof Error ? e.message : String(e), files });
    }
    return answer({ call, files });
  },
};
