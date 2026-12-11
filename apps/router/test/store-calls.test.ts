import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  scopeId,
  scopeStoreObjectName,
  tenantId,
} from '@substrat-run/contracts';
import { generateScopeStoreKeyPair, verifyScopeStoreCall } from '@substrat-run/contracts/scope-store-envelope';
import { STORE_CALL_MAX_BYTES, scopeStoreBodyBytes } from '@substrat-run/contracts';
import { handleStoreCall } from '../src/store-calls.js';

const TENANT = tenantId.parse('01JTESTATTACHTENANT000000A');
const SCOPE = scopeId.parse('01J00000000000000000000S01');
const OTHER = scopeId.parse('01J00000000000000000000S02');
const vector = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../packages/contracts/test/vectors/scope-store-envelope.json', import.meta.url).href), 'utf8'),
) as { privateKeyPkcs8: string; publicKey: string };
const KEY = vector.privateKeyPkcs8;
/** #2996: a proof of the minted shape. The host's door spent it; the router checks only that it is there. */
const PROOF = 'sbsp_' + 'A'.repeat(43);

describe('handleStoreCall', () => {
  it.each([
    ['another scope', { scopeId: OTHER, binding: 'GRAPH', operation: 'read', proof: PROOF }, 403, 'substrat.scope_mismatch'],
    ['an undeclared binding', { scopeId: SCOPE, binding: 'BLOBS', operation: 'read', proof: PROOF }, 404, 'substrat.undeclared_binding'],
    ['a reserved operation', { scopeId: SCOPE, binding: 'GRAPH', operation: 'substrat.wipe', proof: PROOF }, 403, 'substrat.reserved_operation'],
    ['a body that is not a store call', { scopeId: SCOPE, binding: 'GRAPH' }, 400, 'substrat.refused'],
    ['a caller-supplied actor', { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF, actor: 'platform' }, 400, 'substrat.refused'],
    // #2996 (K-64): after the scope and the binding, before anything is signed or dispatched.
    ['a call with no proof', { scopeId: SCOPE, binding: 'GRAPH', operation: 'read' }, 403, 'substrat.proof_required'],
  ])('refuses %s with its rule code (#2406)', async (_, request, status, code) => {
    const caller = { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }] };
    const dispatch = { get: () => { throw new Error('not dispatched'); } };
    expect(await handleStoreCall({ STORE_CALLER_KEY: KEY, DISPATCH: dispatch }, caller, request)).toMatchObject({ ok: false, status, code });
  });

  it.each([[undefined, 1], ['another-store-script', 1], [' substrat-store-graph-docs ', 2], ['all', 2]] as const)('signs for the addressed script with %s selected and envelope v%s', async (selected, version) => {
    const seen: { script?: string; header?: string; signature?: string; name?: string; raw?: string } = {};
    const outcome = await handleStoreCall(
      {
        STORE_CALLER_KEY: KEY,
        STORE_CALLER_ENVELOPE_V2_SCRIPT: selected,
        DISPATCH: {
          get: (scriptName) => ({
            fetch: async (request) => {
              seen.script = scriptName;
              seen.raw = await request.text();
              seen.header = request.headers.get('x-substrat-store-envelope') ?? '';
              seen.signature = request.headers.get('x-substrat-store-signature') ?? '';
              seen.name = (JSON.parse(seen.raw) as { objectName?: string }).objectName;
              return Response.json({ result: 1 });
            },
          }),
        },
      },
      { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }] },
      { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF },
    );
    expect(outcome).toMatchObject({ ok: true });
    expect(seen.script).toBe('substrat-store-graph-docs');
    expect(seen.name).toBe(scopeStoreObjectName(TENANT, 'docs', SCOPE, 'GRAPH'));
    // #2996: the proof stops at the router; a store is never handed a bearer secret.
    expect(seen.raw).not.toContain('proof');
    // The store this was addressed to admits it, as the verifier every store entry runs.
    const verdict = await verifyScopeStoreCall({
      envelope: seen.header,
      signature: seen.signature,
      body: seen.raw ?? '',
      keys: { caller: [vector.publicKey], platform: [] },
      script: seen.script ?? '',
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    expect(verdict).toMatchObject({ ok: true, envelope: { v: version, aud: 'caller', script: 'substrat-store-graph-docs', name: seen.name, op: 'read' } });
    expect(verdict.ok && verdict.envelope.actor).toBe(version === 2 ? 'app' : undefined);
  });
});

describe('handleStoreCall carries the calling request’s trace (#3368)', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
  const sentTrace = async (context?: unknown): Promise<string | null> => {
    let trace: string | null = null;
    await handleStoreCall(
      { STORE_CALLER_KEY: KEY, DISPATCH: { get: () => ({ fetch: async (request) => ((trace = request.headers.get('traceparent')), Response.json({ result: 1 })) }) } },
      { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }] },
      { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF },
      context,
    );
    return trace;
  };

  it('continues a handed trace under a new span, and starts one for a missing or malformed one', async () => {
    expect(await sentTrace({ traceparent: `00-${TRACE}-00f067aa0ba902b7-01` })).toMatch(new RegExp(`^00-${TRACE}-(?!00f067aa0ba902b7)[0-9a-f]{16}-01$`));
    for (const context of [undefined, { traceparent: 'not-a-trace' }]) {
      const started = await sentTrace(context);
      expect(started).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
      expect(started).not.toContain(TRACE);
    }
  });
});

describe('handleStoreCall without a usable key (#2287)', () => {
  const caller = { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }] };
  const dispatch = { get: () => { throw new Error('not dispatched'); } };
  const request = { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF };

  it('refuses with 503 and logs whether the key is absent or set but unusable, never the key', async () => {
    const warnings: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)); });
    try {
      const pair = await generateScopeStoreKeyPair();
      const unavailable = { ok: false, status: 503, code: 'substrat.unavailable' };
      expect(await handleStoreCall({ DISPATCH: dispatch }, caller, request)).toMatchObject(unavailable);
      // A raw public key pasted where the PKCS8 private key belongs.
      expect(await handleStoreCall({ STORE_CALLER_KEY: pair.publicKey, DISPATCH: dispatch }, caller, request)).toMatchObject(unavailable);
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toMatch(/is not set/);
      expect(warnings[1]).toMatch(/set but unusable/);
      expect(warnings.join('\n')).not.toContain(pair.publicKey);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("handleStoreCall hands on the store's own answer", () => {
  const caller = { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }] };
  const request = { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF };
  const answering = (answer: () => Response) => ({ STORE_CALLER_KEY: KEY, DISPATCH: { get: () => ({ fetch: async () => answer() }) } });
  const BAD_ENVELOPE = { ok: true, status: 502, body: { error: { code: 'substrat.bad_envelope', status: 502 } } };
  const warnings: string[] = [];
  beforeEach(() => {
    warnings.length = 0;
    vi.spyOn(console, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)); });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes a store's refusal on in its envelope at the envelope's status, whatever HTTP status carried it", async () => {
    const refusal = { code: 'session.unknown', status: 404, body: { issues: [{ code: 'session.unknown', message: 'no session s1' }] } };
    for (const http of [404, 200, 500]) {
      const outcome = await handleStoreCall(answering(() => Response.json({ error: refusal }, { status: http })), caller, request);
      expect(outcome, `HTTP ${http}`).toEqual({ ok: true, status: 404, body: { error: refusal } });
    }
  });

  it("cuts the store's error to what a client may read: no 5xx body, a code of at most 64", async () => {
    const long = await handleStoreCall(
      answering(() => Response.json({ error: { code: `host_failed${'x'.repeat(80)}`, status: 500, body: 'Traceback (most recent call last)' } }, { status: 500 })),
      caller,
      request,
    );
    expect(long).toEqual({ ok: true, status: 500, body: { error: { code: `host_failed${'x'.repeat(53)}`, status: 500 } } });
    const exact = 'c'.repeat(64);
    const kept = await handleStoreCall(answering(() => Response.json({ error: { code: exact, status: 409 } }, { status: 409 })), caller, request);
    expect(kept).toEqual({ ok: true, status: 409, body: { error: { code: exact, status: 409 } } });
  });

  it('answers bad_envelope for a store reached that answered outside the envelope, and logs no body', async () => {
    const outside = [
      () => new Response('unauthorized: script', { status: 401 }),
      () => new Response('secret traceback', { status: 200 }),
      () => Response.json({ result: 'secret traceback' }, { status: 500 }),
      () => Response.json({ error: { code: 'odd', status: 200 } }, { status: 404 }),
    ];
    for (const answer of outside) {
      expect(await handleStoreCall(answering(answer), caller, request)).toEqual(BAD_ENVELOPE);
    }
    expect(warnings).toHaveLength(4);
    expect(warnings.join('\n')).not.toContain('secret');
  });

  it("answers a store's code reserved to the platform as bad_envelope, a rule's code included (#2815, #2406)", async () => {
    const reserved = () => Response.json({ error: { code: 'substrat.scope_mismatch', status: 403 } }, { status: 403 });
    expect(await handleStoreCall(answering(reserved), caller, request)).toEqual(BAD_ENVELOPE);
    expect(warnings).toEqual(['scope store substrat-store-graph-docs answered with a code reserved to the platform']);
  });

  it('answers 503 for a store it cannot reach, and logs no word of the error message', async () => {
    const throwing = (error: unknown) => ({ STORE_CALLER_KEY: KEY, DISPATCH: { get: () => ({ fetch: () => Promise.reject(error) }) } });
    const traceback = new Error('Traceback (most recent call last): secret row s1');
    for (const error of [new Error('Worker not found.'), traceback, 'secret string']) {
      expect(await handleStoreCall(throwing(error), caller, request)).toMatchObject({ ok: false, status: 503, code: 'substrat.unavailable' });
    }
    expect(warnings).toEqual([
      'scope store call to substrat-store-graph-docs failed: the script is not in the dispatch namespace',
      'scope store call to substrat-store-graph-docs failed: Error',
      'scope store call to substrat-store-graph-docs failed: a non-error was thrown',
    ]);
  });
});

describe('handleStoreCall and the limit on a store call body (#2811)', () => {
  const caller = { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }] };
  const objectName = scopeStoreObjectName(TENANT, 'docs', SCOPE, 'GRAPH');
  /** A request whose signed body is exactly `bytes` UTF-8 bytes (two-byte characters, one ASCII filler for an odd remainder). */
  const requestOf = (bytes: number) => {
    const frame = (pad: string) => ({ scopeId: SCOPE, binding: 'GRAPH', operation: 'put', input: { pad } });
    // The signed body is the call without its proof, which stops at the router (#2996).
    const sizeOf = (pad: string) => scopeStoreBodyBytes(JSON.stringify({ ...frame(pad), objectName }));
    const base = sizeOf('');
    const request = frame('é'.repeat(Math.floor((bytes - base) / 2)) + 'x'.repeat((bytes - base) % 2));
    expect(sizeOf(request.input.pad)).toBe(bytes);
    return { ...request, proof: PROOF };
  };
  const recording = (sent: Request[], answer: () => Response = () => Response.json({ result: 1 })) => ({
    STORE_CALLER_KEY: KEY,
    DISPATCH: { get: () => ({ fetch: async (request: Request) => { sent.push(request); return answer(); } }) },
  });

  it('refuses a body one byte over with 413 before it signs or dispatches', async () => {
    const sent: Request[] = [];
    const outcome = await handleStoreCall(recording(sent), caller, requestOf(STORE_CALL_MAX_BYTES + 1));
    expect(outcome).toMatchObject({
      ok: false,
      status: 413,
      code: 'substrat.too_large',
      message: expect.stringContaining(`over the limit of ${STORE_CALL_MAX_BYTES}`),
    });
    expect(sent).toHaveLength(0);
  });

  it('sends a body at the limit', async () => {
    const sent: Request[] = [];
    expect(await handleStoreCall(recording(sent), caller, requestOf(STORE_CALL_MAX_BYTES))).toMatchObject({ ok: true, status: 200 });
    expect(scopeStoreBodyBytes(await sent[0]!.text())).toBe(STORE_CALL_MAX_BYTES);
  });
});

describe('handleStoreCall asks the scope whether the proof is live (B5)', () => {
  const DEPLOYMENT = 'docs-01jversion';
  const caller = { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }], deploymentRef: DEPLOYMENT };
  const request = { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF };
  /** The deployment answers the ask with `confirm`; the store answers `{ result: 1 }`. Records who was reached. */
  const world = (confirm: () => Response | Promise<Response>) => {
    const reached: string[] = [];
    const asks: { url: string; secret: string | null; body: unknown }[] = [];
    const DISPATCH = {
      get: (script: string) => ({
        fetch: async (req: Request) => {
          reached.push(script);
          if (script !== DEPLOYMENT) return Response.json({ result: 1 });
          asks.push({ url: req.url, secret: req.headers.get('x-substrat-platform'), body: await req.json() });
          return confirm();
        },
      }),
    };
    return { reached, asks, env: { STORE_CALLER_KEY: KEY, STORE_PROOF_CONFIRM: 'on', PLATFORM_SECRET: 'platform-secret', DISPATCH } };
  };

  it('with the setting on, a confirmed proof reaches the store, the ask signed as the router for that deployment', async () => {
    const w = world(() => Response.json({ confirmed: true }));
    const signed: unknown[] = [];
    const outcome = await handleStoreCall(
      { ...w.env, signCall: async (unsigned, claims) => (signed.push(claims), unsigned()) },
      caller,
      request,
    );
    expect(outcome).toMatchObject({ ok: true, status: 200, body: { result: 1 } });
    expect(w.reached).toEqual([DEPLOYMENT, 'substrat-store-graph-docs']);
    expect(w.asks).toEqual([
      { url: 'https://vertical/internal/store-proof-confirm', secret: 'platform-secret', body: { scopeId: SCOPE, proof: PROOF, binding: 'GRAPH', operation: 'read' } },
    ]);
    expect(signed).toEqual([{ aud: DEPLOYMENT, tenantId: TENANT, scopeId: SCOPE, vertical: 'docs' }]);
  });

  it('asks once more, signed afresh, when the deployment’s entry could not verify the ask', async () => {
    const answers = [
      () => Response.json({ status: 503, detail: 'this request could not be verified' }, { status: 503, headers: { 'content-type': 'application/problem+json' } }),
      () => Response.json({ confirmed: true }),
    ];
    const w = world(() => answers.shift()!());
    let signed = 0;
    expect(await handleStoreCall({ ...w.env, signCall: async (unsigned) => (signed++, unsigned()) }, caller, request)).toMatchObject({ ok: true });
    expect(signed).toBe(2);
  });

  it('refuses a proof the scope does not confirm (made up, or already used), and nothing reaches the store', async () => {
    const w = world(() => Response.json({ error: 'store call refused' }, { status: 403 }));
    expect(await handleStoreCall(w.env, caller, request)).toMatchObject({ ok: false, status: 403, code: 'substrat.proof_required' });
    expect(w.reached).toEqual([DEPLOYMENT]);
  });

  it.each([
    ['a dispatch that names no deployment', { deploymentRef: null }, {}, () => Response.json({ confirmed: true })],
    ['a router with no platform credential', {}, { PLATFORM_SECRET: undefined }, () => Response.json({ confirmed: true })],
    ['a deployment that predates the ask', {}, {}, () => new Response('no', { status: 501 })],
    ['a deployment that answers outside the shape', {}, {}, () => Response.json({ confirmed: 'yes' })],
    ['a deployment that cannot be reached', {}, {}, () => Promise.reject(new Error('Worker not found.'))],
  ])('fails closed on %s, sending nothing to the store', async (_, callerChange, envChange, confirm) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const w = world(confirm);
      expect(await handleStoreCall({ ...w.env, ...envChange }, { ...caller, ...callerChange }, request)).toMatchObject({
        ok: false,
        status: 503,
        code: 'substrat.unavailable',
      });
      expect(w.reached).not.toContain('substrat-store-graph-docs');
    } finally {
      warn.mockRestore();
    }
  });

  it('with the setting off, asks nothing, as before', async () => {
    const w = world(() => {
      throw new Error('asked');
    });
    expect(await handleStoreCall({ ...w.env, STORE_PROOF_CONFIRM: 'off' }, caller, request)).toMatchObject({ ok: true, body: { result: 1 } });
    expect(w.reached).toEqual(['substrat-store-graph-docs']);
  });
});
