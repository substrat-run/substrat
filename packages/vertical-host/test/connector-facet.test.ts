/**
 * D-91: an app's own connector code in an isolate of its own. Here both sides are joined in one process: what
 * the script hands a call, and what the code can and cannot do with it. In workerd, through the platform's own
 * workers, it is demos/tock's gate.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import { substratError } from '@substrat-run/contracts';
import { ConnectorRefusal, ConnectorWaitsForPerson, type ConnectorResponse, type ScopedConnectionContext } from '@substrat-run/kernel';
import { connectorFacetCalls, defineConnectors, runConnectorCall, type ConnectorDefinition } from '../src/connectors.js';
import { CONNECTOR_CALL_MS, facetConnectorCalls, type ConnectorFacetDeps, type ConnectorFacetTarget } from '../src/connector-facet.js';

const [CONN, TENANT, SCOPE, OTHER] = ['01JZ0000000000000000CNX001', '01JZ0000000000000000TEN001', '01JZ0000000000000000SCP001', '01JZ0000000000000000SCP002'];
const P = 'acme.docbox';
const PATH = { roles: ['probe', 'probe-candidate', 'sweep', 'dispatch'], path: '/internal/connector-call' } as const;
const connection = { id: CONN, tenantId: TENANT, vertical: 'todo', provider: P, externalAccountRef: null, expiresAt: null, secret: {} };
const binding = { scopeId: SCOPE, operation: 'docs/land', permission: 'documents:land', options: {}, declared: {}, boundAt: '2026-10-01T00:00:00.000Z' };
const SWEEP = { role: 'sweep', provider: P, connection, binding, state: [] };
const PROBE = { role: 'probe', provider: P, connection, state: [] };
const EVENT = { id: '01JZ0000000000000000EVT001', type: 'docs.sent', schemaVersion: 1, occurredAt: '2026-10-01T00:00:00.000Z', tenantId: TENANT, scopeId: SCOPE, actor: '01JZ0000000000000000PRN001', entity: { entityType: 'doc', entityId: 'D1' }, piiClass: 'none', payload: {} };
const DISPATCH = { role: 'dispatch', provider: P, connection, scopeId: SCOPE, binding, event: EVENT, state: [] };

/** One call through both sides; `direct` is code that reaches past its context, straight for the target. */
function joined(code: Partial<ConnectorDefinition>, direct?: (target: ConnectorFacetTarget) => Promise<unknown>, limits: Pick<ConnectorFacetDeps, 'timeoutMs' | 'callMs' | 'mustGate'> = {}) {
  const host = {
    connectorInvokeLocal: vi.fn(async (): Promise<unknown> => ({ ok: 1 })),
    connectorAttachmentUploadLocal: vi.fn(async () => null),
    connectorAttachmentOpenLocal: vi.fn(async () => null),
  };
  const fetch = vi.fn(async (_url: string, _init?: { signal?: unknown }) => new Response('there') as unknown as ConnectorResponse);
  const ok = async () => ({ ok: true });
  const connectors = defineConnectors({ [P]: { label: 'D', description: 'D', fields: [], probeCandidate: ok, probe: ok, ...code } });
  const isolateFor = vi.fn(() => (direct ? { call: (t: ConnectorFacetTarget) => direct(t) } : connectorFacetCalls(connectors)));
  const run = facetConnectorCalls({ isolateFor, target: (t) => t, fetch: fetch as never, ...limits });
  return { host, fetch, isolateFor, call: (request: unknown) => run(request, { host: host as never, allowed: PATH as never }) };
}

describe("an app's own connector code, in its own isolate (D-91)", () => {
  it('reaches the one scope the platform named, as its connection, whatever the code asks for', async () => {
    const at = joined({}, async (t) => {
      // The code names another scope beside each argument the target takes.
      await (t.invoke as (...a: unknown[]) => Promise<unknown>)('docs/land', { n: 1 }, OTHER);
      await (t.open as (...a: unknown[]) => Promise<unknown>)('ATT', OTHER);
    });
    await at.call(DISPATCH);
    expect(at.host.connectorInvokeLocal.mock.calls).toEqual([[CONN, TENANT, SCOPE, 'docs/land', { n: 1 }]]);
    // A delivery opens an attachment for the event the platform delivers, never one the code names.
    expect(at.host.connectorAttachmentOpenLocal.mock.calls).toEqual([[CONN, TENANT, SCOPE, 'ATT', EVENT.id]]);
    expect(at.isolateFor).toHaveBeenCalledWith({ tenantId: TENANT, connectionId: CONN });
  });

  it('reaches no scope in a call that names none, and gives a typed credential an isolate of no tenant', async () => {
    const answers: unknown[] = [];
    const at = joined({}, async (t) => void answers.push(await t.invoke('docs/land', {}), await t.open('A'), await t.upload({} as never)));
    await at.call(PROBE);
    await at.call({ role: 'probe-candidate', provider: P, secret: {} });
    expect(answers).toHaveLength(6);
    for (const a of answers) expect(a).toMatchObject({ ok: false });
    expect(at.host.connectorInvokeLocal).not.toHaveBeenCalled();
    expect(at.isolateFor.mock.calls).toEqual([[{ tenantId: TENANT, connectionId: CONN }], [null]]);
  });

  it('makes each request at the script, with the four options a connector has and none that steers the platform', async () => {
    const form = new FormData();
    form.set('a', 'b');
    const at = joined({
      sweep: async (ctx: ScopedConnectionContext) => {
        await ctx.fetch('https://a.example/', { method: 'PUT', headers: { x: '1' }, body: 'b', redirect: 'manual', cf: { resolveOverride: 'b.example' } } as never);
        await ctx.fetch('https://a.example/', { method: 'POST', body: form } as never);
      },
    });
    expect(await at.call(SWEEP)).toMatchObject({ ok: true });
    const inits = at.fetch.mock.calls.map(([, { signal: _, ...init } = {}]) => init as Record<string, unknown>);
    expect(inits[0]).toEqual({ method: 'PUT', headers: { x: '1' }, body: 'b', redirect: 'manual' });
    // A form crosses as the bytes it is sent as.
    expect((inits[1]!.headers as Record<string, string>)['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(new TextDecoder().decode(inits[1]!.body as Uint8Array)).toContain('name="a"');
  });

  it("lets no header of the platform's out but the reference to a credential", async () => {
    const at = joined({}, (t) => t.send({ url: 'https://a.example/', init: { headers: { 'X-Substrat-Egress-Caller': '{}', 'x-substrat-credential': 'ref', accept: 'a/b' } } }));
    await at.call(SWEEP);
    expect(at.fetch.mock.calls[0]![1]).toMatchObject({ headers: { 'x-substrat-credential': 'ref', accept: 'a/b' } });
    expect(Object.keys((at.fetch.mock.calls[0]![1] as unknown as { headers: object }).headers)).toHaveLength(2);
  });

  it('answers a recorded connection from its recording, and ends a request past its time, whatever the code does', async () => {
    const send = (t: ConnectorFacetTarget) => t.send({ url: 'https://a.example/', init: {} });
    const recorded = joined({}, send);
    await recorded.call({ ...SWEEP, connection: { ...connection, recorded: { exchanges: [] } } });
    expect(recorded.fetch).not.toHaveBeenCalled();
    const slow = joined({}, send, { timeoutMs: 20 });
    slow.fetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => (init!.signal as AbortSignal).addEventListener('abort', () => reject((init!.signal as AbortSignal).reason as Error))));
    expect(await slow.call(SWEEP)).toMatchObject({ ok: false });
  });

  it('ends a call the code never answers, and lets its target act for nobody', async () => {
    expect(CONNECTOR_CALL_MS).toBe(840_000);
    let kept!: ConnectorFacetTarget;
    const at = joined({}, (t) => ((kept = t), new Promise(() => {})), { callMs: 20 });
    expect(await at.call(SWEEP)).toEqual({ ok: false, refused: false, error: expect.stringContaining('did not answer'), uses: [] });
    expect(await kept.invoke('docs/land', {})).toMatchObject({ ok: false });
  });

  it("says on each request that the gate must judge it, where the host is the platform's, whatever the code wrote", async () => {
    const send = (t: ConnectorFacetTarget) => t.send({ url: 'https://a.example/', init: { headers: { 'X-Substrat-Egress-Must-Gate': '', accept: 'a/b' } } });
    const headers = async (mustGate: boolean) => {
      const at = joined({}, send, { mustGate });
      await at.call(SWEEP);
      return (at.fetch.mock.calls[0]![1] as unknown as { headers: object }).headers;
    };
    expect(await headers(true)).toEqual({ accept: 'a/b', 'x-substrat-egress-must-gate': '1' });
    expect(await headers(false)).toEqual({ accept: 'a/b' });
  });

  it('takes no word that nothing landed from code that reached its scope', async () => {
    const claims = async () => ({ ok: false, nothingLanded: true });
    expect(await joined({}, claims).call(SWEEP)).toEqual({ ok: false, nothingLanded: true });
    expect(await joined({}, async (t) => (await t.invoke('docs/land', {}), claims())).call(SWEEP)).toEqual({ ok: false });
  });

  it.each<[string, () => Promise<never>]>([
    ['a refusal', async () => { throw new ConnectorRefusal('check the keys'); }],
    ["a provider's 429", async () => { throw Object.assign(new Error('slow down'), { status: 429 }); }],
    ['a wait for a person', async () => { throw new ConnectorWaitsForPerson('approval-needed'); }],
  ])("settles %s as a connector in the app's own script does", async (_, sweep) => {
    const connectors = defineConnectors({ [P]: { label: 'D', description: 'D', fields: [], probeCandidate: async () => ({ ok: true }), probe: async () => ({ ok: true }), sweep } });
    const at = joined({ sweep });
    expect(await at.call(SWEEP)).toEqual(await runConnectorCall(SWEEP, { connectors, host: at.host as never, fetch: at.fetch as never }));
  });

  it("stops waiting when the connector's own signal fires", async () => {
    let fired: unknown;
    const at = joined({
      sweep: async (ctx: ScopedConnectionContext) => {
        const stop = new AbortController();
        const asked = ctx.fetch('https://a.example/', { signal: stop.signal } as never);
        stop.abort(new Error('enough'));
        fired = await asked.catch((e: Error) => e.message);
      },
    });
    at.fetch.mockReturnValue(new Promise(() => {}));
    await at.call(SWEEP);
    expect(fired).toBe('enough');
  });

  it('acts for nobody once the call has ended, and ends a request still open', async () => {
    let kept!: ConnectorFacetTarget;
    const at = joined({}, async (t) => {
      kept = t;
      void t.send({ url: 'https://a.example/slow', init: {} });
    });
    await at.call(SWEEP);
    expect((at.fetch.mock.calls[0]![1]!.signal as AbortSignal).aborted).toBe(true);
    for (const late of [kept.invoke('docs/land', {}), kept.send({ url: 'https://a.example/', init: {} })]) {
      expect(await late).toMatchObject({ ok: false });
    }
    expect(at.host.connectorInvokeLocal).not.toHaveBeenCalled();
    expect(at.fetch).toHaveBeenCalledTimes(1);
  });

  it("hands the code the scope's own refusal, with its code", async () => {
    let caught: unknown;
    const at = joined({ sweep: async (ctx: ScopedConnectionContext) => void (caught = await ctx.land({}).catch((e) => e)) });
    at.host.connectorInvokeLocal.mockRejectedValue(substratError('conflict', 'already landed'));
    await at.call(SWEEP);
    expect(caught).toMatchObject({ code: 'conflict', message: expect.stringContaining('already landed') });
  });
});
