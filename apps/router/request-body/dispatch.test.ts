/**
 * A routed request's body, handed to the vertical (vitest.request-body.config.ts).
 *
 * A scanner POSTs to paths an app does not serve, and the app answers 404 without reading the body.
 * Passed on as it came, the body was pumped into the dispatch by the runtime, still reading after the
 * router's response had gone, by which time workerd has neutered it: production saw such requests end
 * `ok` with `TypeError: Can't read from request stream after response has been sent.` on the router's
 * trace (WordPress probe paths, `wp-json/batch`). The router now pumps the body itself.
 *
 * What this suite can hold is the router's half. The workerd this suite runs no longer reports the
 * runtime's own pump failing (the 2026-07-30 release did, through a service binding as here), but the
 * router's pump meets the same neutered body and the same TypeError, so the first test fails if the
 * router lets that end go uncaught. The second holds that the pump still delivers a body whole, with
 * the length it declared. `test/worker.test.ts` holds that the router owns the pump at all.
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
