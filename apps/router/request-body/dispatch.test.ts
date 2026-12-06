/**
 * A routed request's body, handed to the vertical (vitest.request-body.config.ts).
 *
 * A scanner POSTs to paths an app does not serve, and the app answers 404 without reading the body.
 * The router passed that body on as it came, so the runtime's pump into the dispatch was still reading
 * it after the router's response had gone, by which time workerd has neutered it: every such request
 * ended `ok` and left `TypeError: Can't read from request stream after response has been sent.` on
 * the router's trace. Seen in production on WordPress probe paths (`wp-json/batch`).
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

interface Trace {
  url: string | null;
  outcome: string;
  exceptions: string[];
}

/** The router's trace for `url`, once its tail worker has it. */
async function traceOf(url: string): Promise<Trace> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const traces = (await (await env.ROUTER_TRACES.fetch('https://tail/')).json()) as Trace[];
    const trace = traces.find((t) => t.url === url);
    if (trace) return trace;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`no router trace for ${url}`);
}

/** A body of no declared length that is still arriving when the vertical answers. */
function trickled(): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(bytes.encode('{"requests":['));
      await new Promise((resolve) => setTimeout(resolve, 100));
      controller.enqueue(bytes.encode(']}'));
      controller.close();
    },
  });
}

describe('a routed request body', () => {
  it('leaves nothing thrown on the router when the vertical answers without reading it', async () => {
    const url = 'https://acme.example.com/wp-json/batch/v1';
    const response = await env.ROUTER.fetch(url, { method: 'POST', body: trickled() });
    expect(response.status).toBe(404);
    await response.arrayBuffer();
    expect(await traceOf(url)).toMatchObject({ outcome: 'ok', exceptions: [] });
  });

  it('still reaches a vertical that reads it, whole and with its declared length', async () => {
    const url = 'https://acme.example.com/read';
    const response = await env.ROUTER.fetch(url, { method: 'POST', body: 'x'.repeat(5000) });
    expect(await response.text()).toBe('5000 5000');
    expect(await traceOf(url)).toMatchObject({ outcome: 'ok', exceptions: [] });
  });
});
