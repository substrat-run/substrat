/**
 * #3995: the supplied pass box fails a pass whose container never reaches its door, naming why, instead
 * of leaving it to wait out its lease. workerd's test pool runs no containers, so the box is built
 * over a fake `ctx`: its storage, its alarm and a container whose `monitor()` the test settles.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SubstratPassBox, SubstratPassDoor, SubstratPassEgress } from '../src/supplied-pass-box.js';

const HOST_KEY = Symbol.for('substrat.scope-due-host');
const globals = globalThis as unknown as Record<symbol, unknown>;
const failed: { runId: string; error: string }[] = [];
const servedWhenCounted: number[] = [];
// A test's way to slow or fail the record write, and the runs whose pass a commit has closed.
const record = { delayMs: 0, hang: false, failNext: 0, closed: new Set<string>(), late: [] as number[], wrote: [] as number[] };
const counted: { runId: string; host: string; bytes: number; requests?: number }[] = [];

globals[HOST_KEY] = () => ({
  serveContainerPass: async (_tenant: string, _scope: string, ticket: { runId: string }, request: Request) => {
    servedWhenCounted.push(counted.length);
    if (new URL(request.url).pathname.endsWith('/commit')) {
      record.closed.add(ticket.runId);
      return new Response('{}');
    }
    failed.push({ runId: ticket.runId, ...((await request.json()) as { error: string }) });
    return new Response('{}');
  },
  recordContainerPassEgress: async (
    _tenant: string,
    _scope: string,
    ticket: { runId: string },
    egress: { host: string; bytes: number; requests?: number },
  ) => {
    if (record.delayMs) await new Promise((resolve) => setTimeout(resolve, record.delayMs));
    if (record.hang) await new Promise(() => {});
    if (record.failNext > 0) {
      record.failNext--;
      // The scope committed the upsert and only the reply was lost.
      record.wrote.push(egress.bytes);
      counted.push({ runId: ticket.runId, ...egress });
      throw new Error('the scope did not answer');
    }
    // The ledger takes nothing for a pass that is closed.
    if (record.closed.has(ticket.runId)) {
      record.late.push(egress.bytes);
      return false;
    }
    counted.push({ runId: ticket.runId, ...egress });
    return true;
  },
});
afterAll(() => {
  delete globals[HOST_KEY];
  delete globals[Symbol.for('substrat.container-passes')];
});
beforeEach(() => {
  failed.length = 0;
  counted.length = 0;
  servedWhenCounted.length = 0;
  Object.assign(record, { delayMs: 0, hang: false, failNext: 0, wrote: [], late: [] });
  record.closed.clear();
});

const ticket = (runId: string) => ({ runId, moduleId: 'acme', job: 'encode', instance: 'i-1' });
const launch = (runId: string, passDeadlineMs = 3_600_000) => ({
  tenantId: 't',
  scopeId: 's',
  ticket: ticket(runId),
  placement: { runtime: 'node24-ffmpeg', instance: 'standard-1', passDeadlineMs },
});

function box(opts: { startThrows?: Error; timeoutRequest?: Promise<void> } = {}) {
  const data = new Map<string, unknown>();
  const state = { alarm: null as number | null, keepFor: null as number | null, monitors: [] as { resolve(): void; reject(err: unknown): void }[] };
  const container = {
    running: false,
    images: { 'node24-ffmpeg': 'registry.cloudflare.com/a/substrat-pass-node24-ffmpeg@sha256:1' },
    start() {
      if (opts.startThrows) throw opts.startThrows;
      container.running = true;
    },
    setInactivityTimeout: async (ms: number) => {
      state.keepFor = ms;
      return opts.timeoutRequest;
    },
    monitor: () => new Promise<void>((resolve, reject) => state.monitors.push({ resolve, reject })),
    destroy: async () => {
      container.running = false;
    },
    interceptOutboundHttp: async () => {},
    interceptOutboundHttps: async () => {},
    interceptAllOutboundHttp: async () => {},
  };
  const storage = {
    get: async (key: string) => structuredClone(data.get(key)),
    put: async (key: string | Record<string, unknown>, value?: unknown) => {
      for (const [k, v] of typeof key === 'string' ? [[key, value] as const] : Object.entries(key)) data.set(k, structuredClone(v));
    },
    delete: async (keys: string | string[]) => {
      for (const k of [keys].flat()) data.delete(k);
    },
    deleteAll: async () => data.clear(),
    setAlarm: async (at: number) => {
      state.alarm = at;
    },
    deleteAlarm: async () => {
      state.alarm = null;
    },
  };
  const ctx = { storage, container, exports: { SubstratPassDoor: () => ({}), SubstratPassEgress: () => ({}) } };
  // workerd's base constructor refuses any state but its own, so the box is made from its prototype.
  const passBox = Object.create(SubstratPassBox.prototype) as SubstratPassBox;
  Object.defineProperties(passBox, { ctx: { value: ctx }, env: { value: {} } });
  const startedAt = () => (data.get('started') as { at: number }).at;
  return { passBox, data, state, startedAt };
}

/** Let the box's monitor callbacks run to their end. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the pass box watches its container start (#3995)', () => {
  it('fails the pass at once, naming why, when its container stops before it reaches its door', async () => {
    const { passBox, data, state } = box();
    await passBox.start(launch('r1'));
    state.monitors[0]!.reject(new Error('the image has not been prepared'));
    await settled();
    expect(failed).toEqual([
      { runId: 'r1', error: "the container could not start (runtime 'node24-ffmpeg', instance 'standard-1'): the image has not been prepared" },
    ]);
    expect([...data.keys()]).toEqual([]);
    expect(state.alarm).toBeNull();
  });

  it('fails it when the start window passes, and holds the deadline instead once it reaches its door', async () => {
    const silent = box();
    await silent.passBox.start(launch('r2'));
    expect(silent.state.alarm).toBe(silent.startedAt() + 120_000);
    await silent.passBox.alarm();
    expect(failed).toEqual([{ runId: 'r2', error: expect.stringMatching(/^the container could not start .*: it did not reach its door within \d+ s$/) }]);

    failed.length = 0;
    const live = box();
    await live.passBox.start(launch('r3'));
    await live.passBox.reached(ticket('another-run'));
    expect(live.state.alarm).toBe(live.startedAt() + 120_000);
    await live.passBox.reached(ticket('r3'));
    expect(live.state.alarm).toBe(live.startedAt() + 3_600_000);
    // Reached, and stopped with its pass still open: that is the pass's end too.
    live.state.monitors[0]!.resolve();
    await settled();
    expect(failed).toEqual([{ runId: 'r3', error: 'the container stopped before its pass ended' }]);
  });

  it('keeps the full deadline when the door is reached during the inactivity timeout request', async () => {
    let finish!: () => void;
    const timeoutRequest = new Promise<void>((resolve) => { finish = resolve; });
    const { passBox, state, startedAt } = box({ timeoutRequest });
    const starting = passBox.start(launch('fast'));
    await settled();
    expect(state.keepFor).not.toBeNull();
    const monitors = state.monitors.length;
    const startupAlarm = state.alarm;
    await passBox.reached(ticket('fast'));
    finish();
    await starting;
    expect(state.alarm).toBe(startedAt() + 3_600_000);
    expect(startupAlarm).toBe(startedAt() + 120_000);
    expect(monitors).toBe(1);
  });

  it("never reads an earlier container's exit, or one after the pass ended, as the pass's failure", async () => {
    const { passBox, state } = box();
    await passBox.start(launch('r4'));
    await passBox.start(launch('r4'));
    state.monitors[0]!.reject(new Error('a later pass of this run took over'));
    await settled();
    await passBox.reached(ticket('r4'));
    await passBox.ended();
    state.monitors[1]!.resolve();
    await settled();
    expect(failed).toEqual([]);
  });

  it('keeps its container past the box going idle, for the deadline and the grace after it', async () => {
    // The container talks to the door, not the box: without this the runtime stops it a minute or two
    // into the pass, and a long encode dies with its ffmpeg killed.
    const hour = box();
    await hour.passBox.start(launch('r6'));
    expect(hour.state.keepFor).toBe(3_600_000 + 15_000 + 60_000);
    const short = box();
    await short.passBox.start(launch('r7', 30_000));
    expect(short.state.keepFor).toBe(120_000 + 15_000 + 60_000);
    const longest = box();
    await longest.passBox.start(launch('r8', 6 * 3_600_000));
    expect(longest.state.keepFor).toBe(6 * 3_600_000);
  });

  it('turns a start the runtime refuses into a launch error naming the runtime and image', async () => {
    const { passBox, data } = box({ startThrows: new Error('There is no container application assigned to this Durable Object namespace') });
    await expect(passBox.start(launch('r5'))).rejects.toThrow(
      /^the container could not start \(runtime 'node24-ffmpeg', instance 'standard-1', image '.*substrat-pass-node24-ffmpeg@sha256:1'\): There is no container application/,
    );
    expect([...data.keys()]).toEqual([]);
  });
});

describe('the pass box counts egress on the pass record (D-85, K-70)', () => {
  const exit = (records: string | undefined, maxBytes: number | null, timeoutMs?: number, runId = 'r6', flushBytes?: number, flushWaitMs?: number) => {
    const egress = Object.create(SubstratPassEgress.prototype) as SubstratPassEgress;
    const props = { tenantId: 't', scopeId: 's', ticket: ticket(runId), maxBytes, ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(flushBytes === undefined ? {} : { flushBytes }), ...(flushWaitMs === undefined ? {} : { flushWaitMs }) };
    Object.defineProperties(egress, {
      ctx: { value: { props, waitUntil: () => {} } },
      env: { value: records === undefined ? {} : { SUBSTRAT_PASS_RECORDS: records } },
    });
    return egress;
  };
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it('counts a read that went out, with its bytes, before its body ends; nothing off, or for a request never sent', async () => {
    globalThis.fetch = (async () => new Response('hello')) as typeof fetch;
    const read = await exit('on', 1_000).fetch(new Request('https://example.com/a'));
    // The request is counted before the container has the answer: a pass may use only the status and commit.
    // Nothing is read, or counted, from the body until the container asks for it (no speculative pull).
    await settled();
    expect(counted).toEqual([{ runId: 'r6', host: 'example.com', bytes: 0, requests: 1 }]);
    expect(await read.text()).toBe('hello');
    expect(counted.at(-1)).toEqual({ runId: 'r6', host: 'example.com', bytes: 5, requests: 0 });

    counted.length = 0;
    await (await exit(undefined, 1_000).fetch(new Request('https://example.com/a'))).text();
    expect((await exit('on', null).fetch(new Request('https://example.com/a'))).status).toBe(403);
    expect(counted).toEqual([]);
  });

  it('counts no bytes for a chunk the cap refused, which the container never received', async () => {
    // A streamed body: no Content-Length, so only the cap on what flows judges it.
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('hello'));
            c.close();
          },
        }),
      )) as typeof fetch;
    const read = await exit('on', 4).fetch(new Request('https://example.com/a'));
    await expect(read.text()).rejects.toThrow(/4-byte maximum/);
    expect(counted).toEqual([{ runId: 'r6', host: 'example.com', bytes: 0, requests: 1 }]);
  });

  it('writes a body\'s bytes once, however many chunks it came in: at its end and on a cancel', async () => {
    const chunked = (n: number, end: boolean) => async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            for (let i = 0; i < n; i++) c.enqueue(new Uint8Array(1024));
            if (end) c.close();
          },
        }),
      );
    // The budget: a 50 MB body is 50 chunks of 1 MiB; before, each was a write. Here 5 000 of 1 KiB
    // stand for it, the count is what matters. Ended: the request and the bytes, two writes in all.
    globalThis.fetch = chunked(5_000, true) as typeof fetch;
    const done = await exit('on', 100_000_000).fetch(new Request('https://example.com/big'));
    await done.arrayBuffer();
    expect(counted).toEqual([
      { runId: 'r6', host: 'example.com', bytes: 0, requests: 1 },
      { runId: 'r6', host: 'example.com', bytes: 5_000 * 1024, requests: 0 },
    ]);

    // Cancelled mid-body: still once, with what was read.
    counted.length = 0;
    globalThis.fetch = chunked(3, false) as typeof fetch;
    const reader = (await exit('on', 1_000_000).fetch(new Request('https://example.com/big'))).body!.getReader();
    for (let i = 0; i < 3; i++) await reader.read();
    expect(counted).toHaveLength(1);
    await reader.cancel('read enough');
    await reader.cancel().catch(() => {});
    expect(counted).toEqual([
      { runId: 'r6', host: 'example.com', bytes: 0, requests: 1 },
      { runId: 'r6', host: 'example.com', bytes: 3 * 1024, requests: 0 },
    ]);
  });

  const open = (chunks: number) => async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < chunks; i++) c.enqueue(new Uint8Array(1024));
        },
      }),
    );
  const door = (runId: string, flushWaitMs?: number) => {
    const d = Object.create(SubstratPassDoor.prototype) as SubstratPassDoor;
    Object.defineProperties(d, { ctx: { value: { props: { tenantId: 't', scopeId: 's', ticket: ticket(runId), flushWaitMs } } }, env: { value: {} } });
    return d;
  };

  it('writes what open bodies carried before the pass is closed, once per host however many are open', async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const readers = [] as ReadableStreamDefaultReader<Uint8Array>[];
    for (let i = 0; i < 3; i++) {
      const r = (await exit('on', 1_000_000, undefined, 'r9').fetch(new Request('https://example.com/big'))).body!.getReader();
      await r.read();
      await r.read();
      readers.push(r);
    }
    const before = counted.length; // the three requests
    expect(counted.filter((c) => c.requests === 0)).toEqual([]);
    await door('r9').fetch(new Request('https://door/commit', { method: 'POST', body: '{}' }));
    // One write for the host, 3 x 2 KiB, and it is on the record before the commit reaches the host.
    expect(counted.slice(before)).toEqual([{ runId: 'r9', host: 'example.com', bytes: 6 * 1024, requests: 0 }]);
    expect(servedWhenCounted.at(-1)).toBe(before + 1);
    // Ending a body afterwards adds nothing already written.
    for (const r of readers) await r.cancel();
    expect(counted).toHaveLength(before + 1);
  });

  it('writes a body nobody ends at the chain\'s time limit, which a test shrinks and production keeps at ten minutes', async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const r = (await exit('on', 1_000_000, 30, 'r10').fetch(new Request('https://example.com/big'))).body!.getReader();
    await r.read();
    await r.read();
    expect(counted.filter((c) => c.requests === 0)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(counted.filter((c) => c.requests === 0)).toEqual([{ runId: 'r10', host: 'example.com', bytes: 2048, requests: 0 }]);
    await r.cancel().catch(() => {});
    expect(counted.filter((c) => c.requests === 0)).toHaveLength(1);

    // The default is the contract's ten minutes.
    const seen: number[] = [];
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = ((ms: number) => (seen.push(ms), timeout.call(AbortSignal, ms))) as typeof AbortSignal.timeout;
    try {
      globalThis.fetch = (async () => new Response('x')) as typeof fetch;
      await (await exit('on', 1_000, undefined, 'r11').fetch(new Request('https://example.com/a'))).text();
    } finally {
      AbortSignal.timeout = timeout;
    }
    expect(seen).toEqual([600_000]);
  });

  it('has the bytes of a write still in flight on the record before the commit, which waits for it', async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const r = (await exit('on', 1_000_000, 30, 'r12').fetch(new Request('https://example.com/big'))).body!.getReader();
    await r.read();
    await r.read();
    // The time limit starts a write that takes 120 ms; the commit comes while it is under way.
    record.delayMs = 120;
    await new Promise((resolve) => setTimeout(resolve, 60));
    await door('r12').fetch(new Request('https://door/commit', { method: 'POST', body: '{}' }));
    expect(record.late).toEqual([]);
    expect(counted.filter((c) => c.requests === 0)).toEqual([{ runId: 'r12', host: 'example.com', bytes: 2048, requests: 0 }]);
  });

  it('does not write again a write that threw, which may have landed: the record is a lower bound, never counted twice', async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const r = (await exit('on', 1_000_000, undefined, 'r13').fetch(new Request('https://example.com/big'))).body!.getReader();
    await r.read();
    await r.read();
    record.failNext = 1;
    await door('r13').fetch(new Request('https://door/fail', { method: 'POST', body: '{"error":"x"}' }));
    await door('r13').fetch(new Request('https://door/fail', { method: 'POST', body: '{"error":"x"}' }));
    await r.cancel();
    expect(counted.filter((c) => c.requests === 0)).toEqual([{ runId: 'r13', host: 'example.com', bytes: 2048, requests: 0 }]);
  });

  it('goes on with the commit when a write never answers, and logs the loss in one line; the time is an option', async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const r = (await exit('on', 1_000_000, undefined, 'r18').fetch(new Request('https://example.com/big'))).body!.getReader();
    await r.read();
    await r.read();
    record.hang = true;
    const errors: string[] = [];
    const log = console.error;
    console.error = (m: unknown) => void errors.push(String(m));
    try {
      const reply = await door('r18', 30).fetch(new Request('https://door/commit', { method: 'POST', body: '{}' }));
      expect(reply.status).toBe(200);
    } finally {
      console.error = log;
    }
    expect(servedWhenCounted.length).toBe(1);
    expect(errors.filter((e) => /did not answer in time/.test(e))).toHaveLength(1);
    record.hang = false;
    await r.cancel().catch(() => {});
  });

  it('bounds the write itself, so the next flush of the run is not held by a write that never answers', async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const r = (await exit('on', 1_000_000, undefined, 'r19', undefined, 30).fetch(new Request('https://example.com/big'))).body!.getReader();
    await r.read();
    await r.read();
    record.hang = true;
    const errors: string[] = [];
    const log = console.error;
    console.error = (m: unknown) => void errors.push(String(m));
    try {
      await r.cancel();
    } finally {
      console.error = log;
    }
    expect(errors.filter((e) => /did not answer in time/.test(e))).toHaveLength(1);
    record.hang = false;
  });

  it('writes a host\'s bytes whenever 8 MiB are unwritten, so a body\'s writes grow with its size over that, not its chunks', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            for (let i = 0; i < 17; i++) c.enqueue(chunk);
            c.close();
          },
        }),
      )) as typeof fetch;
    // The default is 8 MiB: 17 MiB in 1 MiB chunks writes at 8, at 16 and at its end.
    await (await exit('on', 100_000_000, undefined, 'r14').fetch(new Request('https://example.com/big'))).arrayBuffer();
    expect(counted.filter((c) => c.requests === 0).map((c) => c.bytes / 1024 / 1024)).toEqual([8, 8, 1]);
    // Handed over at most one chunk past a write: a read of 3 chunks has seen one write at a threshold of 2.
    counted.length = 0;
    const reader = (await exit('on', 100_000_000, undefined, 'r15', 2 * 1024 * 1024).fetch(new Request('https://example.com/big'))).body!.getReader();
    await reader.read();
    await reader.read();
    expect(counted.filter((c) => c.requests === 0).map((c) => c.bytes / 1024 / 1024)).toEqual([2]);
    await reader.cancel();
  });

  it("flushes a run's open bodies in the box's own fail(), before the pass is failed", async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const r = (await exit('on', 1_000_000, undefined, 'r16').fetch(new Request('https://example.com/big'))).body!.getReader();
    await r.read();
    await r.read();
    const before = counted.length;
    const { passBox, state } = box();
    await passBox.start(launch('r16'));
    state.monitors[0]!.reject(new Error('the image has not been prepared'));
    await settled();
    expect(failed.map((f) => f.runId)).toEqual(['r16']);
    expect(counted.slice(before)).toEqual([{ runId: 'r16', host: 'example.com', bytes: 2048, requests: 0 }]);
    expect(servedWhenCounted.at(-1)).toBe(before + 1);
  });

  it('writes nothing while another body of the run is open, and the last to end writes for all', async () => {
    globalThis.fetch = open(2) as typeof fetch;
    const readers = [];
    for (let i = 0; i < 2; i++) {
      const r = (await exit('on', 1_000_000, undefined, 'r17').fetch(new Request('https://example.com/big'))).body!.getReader();
      await r.read();
      await r.read();
      readers.push(r);
    }
    await readers[0]!.cancel();
    expect(counted.filter((c) => c.requests === 0)).toEqual([]);
    await readers[1]!.cancel();
    expect(counted.filter((c) => c.requests === 0)).toEqual([{ runId: 'r17', host: 'example.com', bytes: 4096, requests: 0 }]);
  });

  it('still stops a body at its cap, counting in memory, and records once what was handed over', async () => {
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            for (let i = 0; i < 10; i++) c.enqueue(new Uint8Array(1024));
            c.close();
          },
        }),
      )) as typeof fetch;
    const read = await exit('on', 4 * 1024).fetch(new Request('https://example.com/big'));
    await expect(read.arrayBuffer()).rejects.toThrow(/maximum/);
    expect(counted).toEqual([
      { runId: 'r6', host: 'example.com', bytes: 0, requests: 1 },
      { runId: 'r6', host: 'example.com', bytes: 4 * 1024, requests: 0 },
    ]);
  });
});

describe("the pass box follows a public read's redirects itself, at most five (D-86)", () => {
  const exit = () => {
    const egress = Object.create(SubstratPassEgress.prototype) as SubstratPassEgress;
    Object.defineProperties(egress, {
      ctx: { value: { props: { tenantId: 't', scopeId: 's', ticket: ticket('r7'), maxBytes: 1_000 }, waitUntil: () => {} } },
      env: { value: { SUBSTRAT_PASS_RECORDS: 'on', SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run' } },
    });
    return egress;
  };
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  const internet = (answer: (url: string) => Response) => {
    const sent: { url: string; redirect: string; authorization: string | null }[] = [];
    globalThis.fetch = (async (input: URL, init: RequestInit) => {
      const url = String(input);
      sent.push({ url, redirect: String(init.redirect), authorization: new Headers(init.headers).get('authorization') });
      return answer(url);
    }) as unknown as typeof fetch;
    return sent;
  };

  it('hands the container the answer the chain ended at, each hop sent without credentials and counted under its own host', async () => {
    const sent = internet((url) =>
      url === 'https://feeds.example.com/rss'
        ? new Response('moved', { status: 302, headers: { location: 'https://cdn.example.org/rss' } })
        : new Response('<rss/>'),
    );
    const read = await exit().fetch(new Request('https://feeds.example.com/rss', { headers: { authorization: 'Bearer t' } }));
    expect(read.status).toBe(200);
    expect(await read.text()).toBe('<rss/>');
    expect(sent).toEqual([
      { url: 'https://feeds.example.com/rss', redirect: 'manual', authorization: null },
      { url: 'https://cdn.example.org/rss', redirect: 'manual', authorization: null },
    ]);
    expect(counted).toEqual([
      { runId: 'r7', host: 'feeds.example.com', bytes: 0, requests: 1 },
      { runId: 'r7', host: 'cdn.example.org', bytes: 0, requests: 1 },
      { runId: 'r7', host: 'cdn.example.org', bytes: 6, requests: 0 },
    ]);
  });

  it.each([
    ['a sixth redirect', 'https://feeds.example.com/loop', 6, /at most 5 redirects/],
    ['a hop that is not a public read', 'http://169.254.169.254/latest/meta-data/', 1, /next hop is not a public read/],
  ])('refuses %s, sending nothing for it and counting each request once', async (_what, location, requests, detail) => {
    const sent = internet(() => new Response(null, { status: 301, headers: { location } }));
    const refused = await exit().fetch(new Request('https://feeds.example.com/loop'));
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(detail);
    expect(sent).toHaveLength(requests);
    expect(counted).toHaveLength(requests);
  });

  it.each([
    ['a body', new Request('https://feeds.example.com/rss', { method: 'POST', body: 'x' }), /GET or a HEAD/],
    ['an address', new Request('http://169.254.169.254/latest/meta-data/'), /is an address/],
    ['a private name', new Request('http://metadata.google.internal/computeMetadata/v1/'), /private name/],
    ["the platform's own host", new Request('https://acme.substrat.run/api'), /platform's own/],
    ['a Location that is no address', new Request('https://feeds.example.com/odd'), /not one/],
  ])('refuses %s before anything is sent to it', async (what, request, detail) => {
    const sent = internet(() => new Response(null, { status: 302, headers: { location: 'http://[bad' } }));
    const refused = await exit().fetch(request);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(detail);
    expect(sent).toHaveLength(what === 'a Location that is no address' ? 1 : 0);
  });

  it('never caps a HEAD by the length it announces: no body follows it', async () => {
    internet(() => new Response(null, { status: 200, headers: { 'content-length': '5000' } }));
    const head = await exit().fetch(new Request('https://feeds.example.com/big.bin', { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('5000');
  });

  describe('names the host alone when a read fails, never its address, which can be signed (#4880)', () => {
    const logged: string[] = [];
    const realLog = console.log;
    beforeEach(() => {
      logged.length = 0;
      console.log = (line: string) => void logged.push(line);
    });
    afterAll(() => {
      console.log = realLog;
    });
    const SIGNED = 'https://files.example.com/f?sig=SECRETSIG';

    it('in the answer and the line, when the host cannot be reached', async () => {
      globalThis.fetch = (async (input: URL) => {
        throw new TypeError(`Fetch API cannot load: ${String(input)}`);
      }) as unknown as typeof fetch;
      const failed = await exit().fetch(new Request(SIGNED));
      expect(failed.status).toBe(502);
      const body = await failed.text();
      expect(body).toMatch(/'files\.example\.com' could not be reached/);
      expect(body).not.toMatch(/SECRETSIG/);
      expect(logged.join('\n')).not.toMatch(/SECRETSIG/);
      expect(logged.map((l) => JSON.parse(l).verdict)).toEqual(['failed']);
    });

    it('in the error and the line, when the body stops before its end, and the read is settled at what it carried', async () => {
      internet(
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(new TextEncoder().encode('part'));
              },
              pull() {
                throw new TypeError(`Network connection lost: ${SIGNED}`);
              },
            }),
          ),
      );
      const read = await exit().fetch(new Request(SIGNED));
      const error = await read.text().then(
        () => null,
        (err: unknown) => String(err),
      );
      expect(error).toMatch(/'files\.example\.com' stopped answering/);
      expect(error).not.toMatch(/SECRETSIG/);
      expect(logged.join('\n')).not.toMatch(/SECRETSIG/);
      expect(logged.map((l) => JSON.parse(l)).at(-1)).toMatchObject({ verdict: 'failed', bytes: 4 });
      expect(counted.at(-1)).toEqual({ runId: 'r7', host: 'files.example.com', bytes: 4, requests: 0 });
    });
  });
});

describe("the pass box counts a public read against its (tenant, app)'s daily budget (D-86, owner decision 2026-12-09)", () => {
  type Admission = { ok: true; day: string; reserved: number; hold: string } | { ok: false; status: number; detail: string; retryAfter?: number };
  /** The egress worker's `PassPublicReads` as the binding presents it: what the box asked, and what it answers. */
  const budget = (answer: () => Admission | Promise<Admission>) => {
    const calls: unknown[][] = [];
    return {
      calls,
      binding: {
        admit: async (claim: unknown, request: unknown) => (calls.push(['admit', claim, request]), answer()),
        settle: async (claim: unknown, settle: unknown) => (calls.push(['settle', claim, settle]), true),
      },
    };
  };
  const exit = (binding: unknown) => {
    const egress = Object.create(SubstratPassEgress.prototype) as SubstratPassEgress;
    Object.defineProperties(egress, {
      ctx: { value: { props: { tenantId: 't', scopeId: 's', ticket: ticket('r8'), maxBytes: 1_000 }, waitUntil: () => {} } },
      env: { value: { SUBSTRAT_PASS_RECORDS: 'on', SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run', SUBSTRAT_PUBLIC_READS: binding } },
    });
    return egress;
  };
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  let sent: string[] = [];
  const internet = (answer: (url: string) => Response) => {
    sent = [];
    globalThis.fetch = (async (input: URL) => (sent.push(String(input)), answer(String(input)))) as unknown as typeof fetch;
  };

  it('admits each hop before it is sent and settles it once done, a redirect at none of its bytes and the answer at what it carried', async () => {
    internet((url) =>
      url === 'https://feeds.example.com/rss'
        ? new Response(null, { status: 302, headers: { location: 'https://cdn.example.org/rss' } })
        : new Response('hello world'),
    );
    const b = budget(() => ({ ok: true, day: '2026-12-09', reserved: 1_000, hold: 'h1' }));
    expect(await (await exit(b.binding).fetch(new Request('https://feeds.example.com/rss'))).text()).toBe('hello world');
    const claim = { tenantId: 't', scopeId: 's' };
    expect(b.calls).toEqual([
      ['admit', claim, { maxBytes: 1_000 }],
      ['settle', claim, { day: '2026-12-09', hold: 'h1', bytes: 0 }],
      ['admit', claim, { maxBytes: 1_000 }],
      ['settle', claim, { day: '2026-12-09', hold: 'h1', bytes: 11 }],
    ]);
  });

  it('cuts a read off at what the budget reserved for it, when that is less than the job declares, and settles it at no more', async () => {
    internet(() => new Response('hello world', { headers: { 'content-length': '11' } }));
    const b = budget(() => ({ ok: true, day: '2026-12-09', reserved: 4, hold: 'h1' }));
    const refused = await exit(b.binding).fetch(new Request('https://feeds.example.com/rss'));
    expect(refused.status).toBe(413);
    expect(b.calls.at(-1)).toEqual(['settle', { tenantId: 't', scopeId: 's' }, { day: '2026-12-09', hold: 'h1', bytes: 0 }]);
    // A streamed body, no Content-Length: cut off as it passes the reservation, and settled at it, never past.
    internet(() => new Response(new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new TextEncoder().encode('hello world')), c.close()) })));
    const capped = await exit(b.binding).fetch(new Request('https://feeds.example.com/rss'));
    await expect(capped.text()).rejects.toThrow(/4-byte maximum/);
    expect(b.calls.at(-1)).toEqual(['settle', { tenantId: 't', scopeId: 's' }, { day: '2026-12-09', hold: 'h1', bytes: 4 }]);
  });

  it.each([
    ['past the budget', () => ({ ok: false as const, status: 429, detail: 'used today', retryAfter: 60 }), 429, '60'],
    ['with no verdict from it', () => Promise.reject(new Error('unreachable')), 503, null],
  ])('refuses a read %s, sending nothing and counting nothing', async (_what, answer, status, retryAfter) => {
    internet(() => new Response('never'));
    const refused = await exit(budget(answer).binding).fetch(new Request('https://feeds.example.com/rss'));
    expect(refused.status).toBe(status);
    expect(refused.headers.get('retry-after')).toBe(retryAfter);
    expect(sent).toEqual([]);
    expect(counted).toEqual([]);
  });
});
