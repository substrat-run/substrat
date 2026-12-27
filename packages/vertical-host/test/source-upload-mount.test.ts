import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { sourceUploadRelayRequest, sourceUploadRelayResult, substratError, type ScopeId, type SourceUploadStep, type TenantId } from '@substrat-run/contracts';
import { SourceUploadError, readStepAnswer, uploadSourceFile, type SourceUploadSteps } from '@substrat-run/app-client/source-upload';
import { mountSourceUpload, type SourceUploadMountOptions } from '../src/source-upload-mount.js';
import type { SourceOpenPerson } from '../src/source-open.js';

const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const PROOF = 'sbsu_' + 'A'.repeat(43);
const OPS = { start: 'files/start', parts: 'files/parts', status: 'files/status', complete: 'files/complete', abort: 'files/abort' } as const;
const TARGET = { directory: '', name: 'a.bin', size: 10, contentType: 'application/octet-stream', conflict: 'fail' } as const;

/** The control plane, as far as an app's host code sees it: it holds every request to the contracts' own schemas. */
function controlPlane(answer?: (step: SourceUploadStep, body: unknown) => Response | undefined) {
  const relayed: { step: SourceUploadStep; body: unknown }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const step = new URL(url).pathname.split('/').pop() as SourceUploadStep;
    const body = sourceUploadRelayRequest[step].parse(JSON.parse(String(init.body)));
    relayed.push({ step, body });
    const forced = answer?.(step, body);
    if (forced) return forced;
    const results: Record<SourceUploadStep, unknown> = {
      start: { sessionId: 'S1', plan: { kind: 'single' }, expiresAt: '2026-12-25T10:00:00.000Z' },
      parts: { links: [] },
      status: { kind: 'single', present: false },
      complete: { itemId: 'item-1' },
      abort: {},
    };
    sourceUploadRelayResult[step].parse(results[step]);
    return new Response(JSON.stringify(results[step]), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, relayed };
}

function harness(opts: { signedIn?: boolean; invoke?: (op: string, input: unknown) => unknown; cp?: ReturnType<typeof controlPlane>; mount?: Partial<SourceUploadMountOptions> } = {}) {
  const invoked: [string, unknown][] = [];
  const cp = opts.cp ?? controlPlane();
  const person: SourceOpenPerson = {
    tenantId: TENANT,
    scopeId: SCOPE,
    sessionId: 'session-1',
    invoke: async <O,>(operation: string, input: unknown) => {
      invoked.push([operation, input]);
      if (opts.invoke) return (await opts.invoke(operation, input)) as O;
      return { proof: PROOF, sessionId: 'S1', step: operation.split('/').pop(), provider: 'acme.files', connectionId: 'conn-1', entity: { entityType: 'folder', entityId: 'F1' }, target: TARGET, expiresAt: '2026-12-25T10:01:00.000Z' } as O;
    },
  };
  const app = new Hono();
  mountSourceUpload(app, { path: '/api/upload/:step', operations: OPS, person: () => (opts.signedIn === false ? null : person), access: () => ({ controlPlaneUrl: 'https://cp.example.test', fetchImpl: cp.fetchImpl }), ...opts.mount });
  const post = (step: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    app.request(`/api/upload/${step}`, { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { post, invoked, relayed: cp.relayed, app };
}

describe('mountSourceUpload: the folder a completion is for', () => {
  const proofFor = (more: object) => ({ proof: PROOF, sessionId: 'S1', step: 'complete', provider: 'acme.files', connectionId: 'conn-1', entity: { entityType: 'folder', entityId: 'F1' }, expiresAt: '2026-12-25T10:01:00.000Z', ...more });

  it("hands the platform the folder the app's operation answered, never one the browser sent", async () => {
    const h = harness({ invoke: () => proofFor({ folder: { directory: 'clips', name: 'a.mov' } }) });
    expect((await h.post('complete', { sessionId: 'S1', folder: { directory: 'elsewhere', name: 'b.mov' } })).status).toBe(200);
    expect(h.relayed.find((r) => r.step === 'complete')!.body).toMatchObject({ folder: { directory: 'clips', name: 'a.mov' } });
    const none = harness({ invoke: () => proofFor({}) });
    await none.post('complete', { sessionId: 'S1', folder: { directory: 'elsewhere', name: 'b.mov' } });
    expect(none.relayed.find((r) => r.step === 'complete')!.body).not.toHaveProperty('folder');
  });

  it('refuses an operation that answers a folder that is no directory and name', async () => {
    const h = harness({ invoke: () => proofFor({ folder: { path: 'clips/a.mov' } }) });
    expect((await h.post('complete', { sessionId: 'S1' })).status).toBe(500);
    expect(h.relayed).toEqual([]);
  });
});

describe('mountSourceUpload: the rules of the route, one each', () => {
  it('refuses a request with an Authorization header before any operation runs', async () => {
    const h = harness();
    const res = await h.post('start', {}, { authorization: 'Bearer x' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reason: 'source_link_delegation' });
    expect(h.invoked).toEqual([]);
  });

  it('refuses a cross-site request and one with no Sec-Fetch-Site, before any operation runs', async () => {
    const h = harness();
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }]) {
      const res = await h.post('status', { sessionId: 'S1' }, headers);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ reason: 'source_open_cross_site' });
    }
    const bare = await h.app.request('/api/upload/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"sessionId":"S1"}' });
    expect(bare.status).toBe(403);
    expect(h.invoked).toEqual([]);
  });

  it('takes JSON only, and a body no larger than the cap, however it is declared', async () => {
    const h = harness({ mount: { maxBodyBytes: 100 } });
    expect((await h.post('start', '{}', { 'content-type': 'text/plain' })).status).toBe(400);
    expect((await h.post('start', '[]')).status).toBe(400);
    expect((await h.post('start', '{not json')).status).toBe(400);
    const big = JSON.stringify({ name: 'x'.repeat(200) });
    expect((await h.post('start', big)).status).toBe(400);
    expect((await h.post('start', big, { 'content-length': '5' })).status).toBe(400);
    expect(h.invoked).toEqual([]);
  });

  it('stops a body sent in chunks with no length at the cap, and reads nothing from a caller who is not signed in', async () => {
    const h = harness({ mount: { maxBodyBytes: 100 } });
    const chunks = (n: number, pulled?: { count: number }) =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          if (pulled) pulled.count++;
          c.enqueue(new TextEncoder().encode('x'.repeat(60)));
          if (--n === 0) c.close();
        },
      }, { highWaterMark: 0 });
    const chunked = (body: ReadableStream<Uint8Array>, app: Hono) =>
      app.request('/api/upload/start', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit);
    const over = await chunked(chunks(5), h.app);
    expect(over.status).toBe(400);
    expect(await over.json()).toMatchObject({ reason: 'body_too_large' });
    expect(h.invoked).toEqual([]);
    const pulled = { count: 0 };
    const anonymous = harness({ signedIn: false });
    expect((await chunked(chunks(5, pulled), anonymous.app)).status).toBe(401);
    expect(pulled.count).toBe(0);
  });

  it('answers 401 with no session, and 404 to a step that is not one', async () => {
    const h = harness({ signedIn: false });
    expect((await h.post('start')).status).toBe(401);
    expect((await harness().post('delete')).status).toBe(404);
    expect(h.invoked).toEqual([]);
  });

  it('judges a body against the platform\u2019s shapes before it mints anything', async () => {
    const h = harness();
    expect((await h.post('status', {})).status).toBe(400);
    expect((await h.post('parts', { sessionId: 'S1', parts: Array.from({ length: 101 }, (_, i) => ({ number: i + 1 })) })).status).toBe(400);
    expect((await h.post('parts', { sessionId: 'S1', parts: [] })).status).toBe(400);
    expect((await h.post('complete', { sessionId: 'S1', etags: 'x' })).status).toBe(400);
    expect(h.invoked).toEqual([]);
  });

  it('refuses a path with no :step', () => {
    expect(() => mountSourceUpload(new Hono(), { path: '/x', operations: OPS, person: () => null, access: () => ({ controlPlaneUrl: 'x' }) })).toThrow(/:step/);
  });
});

describe('mountSourceUpload: what each step does', () => {
  it('runs the step\u2019s own operation as the person and relays its proof, answering no-store JSON', async () => {
    const h = harness();
    const start = await h.post('start', { folderId: 'F1', name: 'a.bin' });
    expect(start.headers.get('cache-control')).toBe('no-store');
    expect(await start.json()).toMatchObject({ sessionId: 'S1', plan: { kind: 'single' } });
    await h.post('parts', { sessionId: 'S1', parts: [{ number: 1 }] });
    await h.post('status', { sessionId: 'S1' });
    await h.post('complete', { sessionId: 'S1', etags: [{ number: 1, etag: '"a"' }] });
    await h.post('abort', { sessionId: 'S1' });
    expect(h.invoked).toEqual([
      [OPS.start, { folderId: 'F1', name: 'a.bin' }],
      [OPS.parts, { sessionId: 'S1' }],
      [OPS.status, { sessionId: 'S1' }],
      [OPS.complete, { sessionId: 'S1' }],
      [OPS.abort, { sessionId: 'S1' }],
    ]);
    expect(h.relayed.map((r) => r.step)).toEqual(['start', 'parts', 'status', 'complete', 'abort']);
    expect(h.relayed[0]?.body).toMatchObject({ tenantId: TENANT, scopeId: SCOPE, proof: PROOF, connectionId: 'conn-1', sessionId: 'S1', target: TARGET });
    expect(h.relayed[1]?.body).toMatchObject({ parts: [{ number: 1 }] });
    expect(h.relayed[3]?.body).toMatchObject({ etags: [{ number: 1, etag: '"a"' }] });
  });

  it('answers the platform\u2019s refusal by code and reason, with Retry-After, and never its words or a link', async () => {
    const cp = controlPlane(() => new Response(JSON.stringify({ type: 'x', title: 't', status: 429, code: 'rate_limited', reason: 'source_secret https://x?sig=1', detail: 'https://store.example/k?X-Amz-Signature=zz' }), { status: 429, headers: { 'retry-after': '120' } }));
    const limited = await harness({ cp }).post('start');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('120');
    expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(JSON.stringify(await limited.json())).not.toMatch(/store\.example|X-Amz|source_secret/);

    // A reason the contracts do not name falls back to the code, however well formed.
    const unknown = controlPlane(() => new Response(JSON.stringify({ code: 'not_found', reason: 'source_made_up_later' }), { status: 404 }));
    const plain = await (await harness({ cp: unknown }).post('status', { sessionId: 'S1' })).json();
    expect(plain).toMatchObject({ code: 'not_found' });
    expect(plain).not.toHaveProperty('reason');

    const gone = controlPlane(() => new Response(JSON.stringify({ code: 'not_found', reason: 'source_upload_expired', detail: 'secret detail' }), { status: 404 }));
    const res = await harness({ cp: gone }).post('status', { sessionId: 'S1' });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toMatchObject({ reason: 'source_upload_expired' });
    expect(JSON.stringify(body)).not.toContain('secret detail');
  });

  it('answers a platform that could not be reached as 503 with fixed wording, never the raw error', async () => {
    const down = controlPlane();
    const dead = harness({ cp: { ...down, fetchImpl: (async () => { throw new TypeError('connect ECONNREFUSED 10.0.0.7:443 secret-host'); }) as unknown as typeof fetch } });
    const res = await dead.post('start');
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(text).not.toMatch(/ECONNREFUSED|secret-host|10\.0\.0\.7/);
    expect(JSON.parse(text)).toMatchObject({ code: 'unavailable' });
  });

  it('passes an operation\u2019s own refusal through, and fails a start that answers no proof', async () => {
    const denied = harness({ invoke: () => { throw substratError('permission_denied', 'no'); } });
    expect((await denied.post('start')).status).toBe(403);
    expect(denied.relayed).toEqual([]);
    const noProof = harness({ invoke: () => ({ nothing: true }) });
    expect((await noProof.post('start')).status).toBe(500);
    expect(noProof.relayed).toEqual([]);
  });
});

describe('the client and the mount, against each other', () => {
  /** A control plane with an S3-like store behind it, holding every request and answer to the contracts' schemas. */
  function platform() {
    const held = new Map<number, Uint8Array>();
    let tick = 0;
    const links = new Map<string, number>();
    const cp = controlPlane((step, body) => {
      const json = (v: unknown) => new Response(JSON.stringify(sourceUploadRelayResult[step].parse(v)), { status: 200 });
      if (step === 'start') return json({ sessionId: 'S1', plan: { kind: 'multipart', partSize: 4, partCount: 3 }, expiresAt: '2026-12-25T10:00:00.000Z' });
      if (step === 'parts') {
        const parts = (body as { parts: { number: number }[] }).parts;
        return json({
          links: parts.map(({ number }) => {
            const url = `https://store.example/S1/${number}?sig=${tick++}`;
            links.set(url, number);
            return { number, url, expiresAt: new Date(Date.now() + 300_000).toISOString(), headers: { 'content-length': String(number < 3 ? 4 : 2) } };
          }),
        });
      }
      if (step === 'status') return json({ kind: 'multipart', received: [...held].map(([number, b]) => ({ number, size: b.length })), missing: [1, 2, 3].filter((n) => !held.has(n)) });
      if (step === 'complete') {
        if (held.size < 3) return new Response(JSON.stringify({ code: 'conflict', reason: 'source_upload_incomplete' }), { status: 409 });
        return json({ itemId: 'item-1' });
      }
      return json({});
    });
    return { cp, held, links };
  }

  const stepsOver = (app: Hono): SourceUploadSteps => {
    const call = async (step: string, body: unknown, signal: AbortSignal) =>
      readStepAnswer(await app.request(`/api/upload/${step}`, { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify(body), signal }));
    return {
      start: (file, { signal }) => call('start', file, signal) as never,
      parts: (sessionId, parts, { signal }) => call('parts', { sessionId, parts }, signal) as never,
      status: (sessionId, { signal }) => call('status', { sessionId }, signal) as never,
      complete: (sessionId, etags, { signal }) => call('complete', { sessionId, etags }, signal) as never,
      abort: async (sessionId, { signal }) => void (await call('abort', { sessionId }, signal)),
    };
  };

  it('uploads a file in parts through the route, retrying a part and completing a short upload', async () => {
    const p = platform();
    const h = harness({ cp: p.cp });
    let dropped = false;
    const bytes = Uint8Array.from({ length: 10 }, (_, i) => i + 1);
    const result = await uploadSourceFile(new File([bytes as BlobPart], 'a.bin', { lastModified: 1 }), stepsOver(h.app), {
      sleep: async () => undefined,
      put: async ({ url, body }) => {
        const n = p.links.get(url) as number;
        if (n === 2 && !dropped) {
          dropped = true;
          throw new TypeError('dropped');
        }
        p.held.set(n, new Uint8Array(await body.arrayBuffer()));
        return { status: 200, etag: null };
      },
    });
    expect(result).toMatchObject({ itemId: 'item-1', sentBytes: 10 });
    expect(Uint8Array.from([...p.held.get(1)!, ...p.held.get(2)!, ...p.held.get(3)!])).toEqual(bytes);
    expect(h.invoked.map(([op]) => op)).toContain(OPS.start);
    // The browser's `readStepAnswer` reads the route's reason, so a refusal reaches the person by it.
    const gone = harness({ cp: controlPlane(() => new Response(JSON.stringify({ code: 'forbidden', reason: 'source_write_refused' }), { status: 403 })) });
    await expect(uploadSourceFile(new File([bytes as BlobPart], 'a.bin'), stepsOver(gone.app))).rejects.toSatisfy(
      (e: unknown) => e instanceof SourceUploadError && e.kind === 'refused' && e.reason === 'source_write_refused',
    );
  });
});
