import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STORE_CALL_MAX_BYTES, STORE_DUMP_PAGE_MAX_BYTES, STORE_SETTINGS_REFUSAL, StoreError, scopeStoreBodyBytes, scopeStoreScriptName } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { verifyScopeStoreCall } from '@substrat-run/contracts/scope-store-envelope';
import { callPlatformScopeStore, callPlatformScopeStoreAt, exportStoreDumps, platformScopeStoresFor } from '../src/platform-scope-stores.js';

const vector = JSON.parse(
  readFileSync(new URL('../../contracts/test/vectors/scope-store-envelope.json', import.meta.url), 'utf8'),
) as { privateKeyPkcs8: string; publicKey: string };

describe('callPlatformScopeStore', () => {
  const script = scopeStoreScriptName('acme/crm', 'graph');
  it('signs envelope version 2 with the platform actor for the addressed script', async () => {
    let seen: { script: string; header: string; signature: string; raw: string; body: { objectName?: string } } | undefined;
    const dispatch = {
      platformKey: vector.privateKeyPkcs8,
      fetch: async (scriptName: string, request: Request) => {
        const raw = await request.text();
        seen = {
          script: scriptName,
          header: request.headers.get('x-substrat-store-envelope') ?? '',
          signature: request.headers.get('x-substrat-store-signature') ?? '',
          raw,
          body: JSON.parse(raw) as { objectName?: string },
        };
        return Response.json({ result: { bytes: 4 } });
      },
    };
    await expect(
      callPlatformScopeStore(
        dispatch,
        { vertical: 'acme/crm', driver: 'graph', tenantId: 'T', scopeId: 'S', binding: 'GRAPH' },
        'substrat.size',
      ),
    ).resolves.toEqual({ bytes: 4 });
    expect(seen?.script).toBe(scopeStoreScriptName('acme/crm', 'graph'));
    expect(seen?.body.objectName).toBe('T/acme/crm/S/GRAPH');
    // The store this was addressed to admits it, as the verifier every store entry runs.
    const verdict = await verifyScopeStoreCall({
      envelope: seen?.header,
      signature: seen?.signature,
      body: seen?.raw ?? '',
      keys: { caller: [], platform: [vector.publicKey] },
      script: seen?.script ?? '',
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    expect(verdict).toMatchObject({
      ok: true,
      envelope: { v: 2, aud: 'platform', script, name: 'T/acme/crm/S/GRAPH', op: 'substrat.size', actor: 'platform' },
    });
  });
});

describe('platformScopeStoresFor fences a store being deleted (D-71)', () => {
  const stores = (answer: () => Response | Promise<Response>, sent: string[] = []) => platformScopeStoresFor({
    platformKey: vector.privateKeyPkcs8,
    fetch: async (_script, request) => {
      sent.push(((await request.json()) as { operation: string }).operation);
      return answer();
    },
  }).fenceStores({ tenantId: 'T', scopeId: 'S', vertical: 'docs', stores: [{ binding: 'A', driver: 'graph' }, { binding: 'B', driver: 'graph' }] });

  it('sends the fence, signed for the platform, to every store, and takes the wipe it answers', async () => {
    const sent: string[] = [];
    await expect(stores(() => Response.json({ result: {} }), sent)).resolves.toBeUndefined();
    expect(sent).toEqual(['substrat.fence', 'substrat.fence']);
  });

  it('refuses while calls inside the object outlast its wait, so the reap is retried, and stops at the first store', async () => {
    const sent: string[] = [];
    const draining = () => Response.json({ error: { code: 'store_fence_draining', status: 503 } }, { status: 503 });
    await expect(stores(draining, sent)).rejects.toMatchObject({ status: 503 });
    expect(sent).toEqual(['substrat.fence']);
  });

  it('refuses when a store script is older than the fence: no store is taken for fenced that was not', async () => {
    // An entry from before D-71 refuses the operation in plain text, outside the envelope.
    await expect(stores(() => new Response('unauthorized: audience', { status: 401 }))).rejects.toMatchObject({ status: 502 });
  });

  it('refuses a driver whose wipe answers the wrong shape', async () => {
    await expect(stores(() => Response.json({ result: 'wiped' }))).rejects.toMatchObject({ status: 502 });
  });
});

describe('a store read whole, for a pull, moves in pages the driver declared (D-69)', () => {
  const target = { tenantId: 'T', scopeId: 'S', vertical: 'acme/crm' };
  const table = (rows: unknown[][]) => ({ name: 'nodes', ddl: 'CREATE TABLE nodes (a TEXT)', columns: ['a'], rows });

  /** A store that answers an empty page and records each call it is sent. */
  function recording(answer: (operation: string, input: any) => unknown) {
    const calls: { operation: string; input: any; objectName: string }[] = [];
    const dispatch = {
      platformKey: vector.privateKeyPkcs8,
      fetch: async (_script: string, request: Request) => {
        const body = JSON.parse(await request.text()) as { operation: string; input?: unknown; objectName: string };
        calls.push({ operation: body.operation, input: body.input, objectName: body.objectName });
        return Response.json({ result: answer(body.operation, body.input) });
      },
    };
    return { calls, stores: platformScopeStoresFor(dispatch) };
  }

  it('asks for pages of the size the registration declares: 900 000 bytes for graph', async () => {
    const { calls, stores } = recording(() => ({ tables: [table([['a']])], next: null, revision: '1' }));
    const exported = await exportStoreDumps(stores, target, [{ binding: 'GRAPH', driver: 'graph' }]);
    expect(exported).toEqual([{ binding: 'GRAPH', driver: 'graph', tables: [table([['a']])] }]);
    expect(calls.map((c) => [c.operation, c.input])).toEqual([['substrat.export-page', { cursor: null, maxBytes: 900_000 }]]);
  });

  it('follows the chain to its end, one binding at a time, and merges the pages', async () => {
    const pages = [
      { tables: [table([['a']])], next: 'c1', revision: '1' },
      { tables: [table([['b']])], next: null, revision: '1' },
    ];
    let served = 0;
    const { calls, stores } = recording(() => pages[served++ % 2]);
    const exported = await exportStoreDumps(stores, target, [
      { binding: 'ONE', driver: 'graph' },
      { binding: 'TWO', driver: 'graph' },
    ]);
    expect(exported.map((s) => [s.binding, s.tables[0]!.rows])).toEqual([
      ['ONE', [['a'], ['b']]],
      ['TWO', [['a'], ['b']]],
    ]);
    expect(calls.map((c) => c.input.cursor)).toEqual([null, 'c1', null, 'c1']);
    expect(calls.map((c) => c.objectName)).toEqual(['T/acme/crm/S/ONE', 'T/acme/crm/S/ONE', 'T/acme/crm/S/TWO', 'T/acme/crm/S/TWO']);
  });

  it('asks a driver the registry does not hold for no more than the store page cap', async () => {
    const { calls, stores } = recording(() => ({ tables: [table([])], next: null, revision: '1' }));
    await exportStoreDumps(stores, target, [{ binding: 'X', driver: 'unregistered' }]);
    expect(calls[0]!.input.maxBytes).toBe(STORE_DUMP_PAGE_MAX_BYTES);
  });
});

describe('the platform refuses a call body over the limit before it signs (#2811)', () => {
  const target = { scriptName: scopeStoreScriptName('acme/crm', 'graph'), objectName: 'T/acme/crm/S/GRAPH' };
  const dispatchOf = (sent: Request[]) => ({
    platformKey: vector.privateKeyPkcs8,
    fetch: async (_script: string, request: Request) => {
      sent.push(request);
      return Response.json({ result: { staged: true } });
    },
  });
  /** A stage-page input whose whole call body is `bytes` UTF-8 bytes, non-ASCII included. */
  const stageOf = (bytes: number) => {
    const body = (pad: string) =>
      JSON.stringify({ operation: 'substrat.stage-page', input: { stageId: 's', seq: 0, tables: [{ name: 't', ddl: 'd', columns: ['a'], rows: [[pad]] }] }, objectName: target.objectName });
    const base = scopeStoreBodyBytes(body(''));
    // 'é' is two bytes: use pairs and fill an odd remainder with one ASCII character.
    const pad = 'é'.repeat(Math.floor((bytes - base) / 2)) + 'x'.repeat((bytes - base) % 2);
    expect(scopeStoreBodyBytes(body(pad))).toBe(bytes);
    return { stageId: 's', seq: 0, tables: [{ name: 't', ddl: 'd', columns: ['a'], rows: [[pad]] }] };
  };

  it('answers 413 and sends nothing for a body one byte over', async () => {
    const sent: Request[] = [];
    await expect(callPlatformScopeStoreAt(dispatchOf(sent), target, 'substrat.stage-page', stageOf(STORE_CALL_MAX_BYTES + 1))).rejects.toMatchObject({
      status: 413,
      message: expect.stringContaining(`over the limit of ${STORE_CALL_MAX_BYTES}`),
    });
    expect(sent).toHaveLength(0);
  });

  it('sends a body at the limit, signed over exactly those bytes', async () => {
    const sent: Request[] = [];
    await expect(callPlatformScopeStoreAt(dispatchOf(sent), target, 'substrat.stage-page', stageOf(STORE_CALL_MAX_BYTES))).resolves.toEqual({ staged: true });
    expect(sent).toHaveLength(1);
    const raw = await sent[0]!.text();
    expect(scopeStoreBodyBytes(raw)).toBe(STORE_CALL_MAX_BYTES);
    const verdict = await verifyScopeStoreCall({
      envelope: sent[0]!.headers.get('x-substrat-store-envelope'),
      signature: sent[0]!.headers.get('x-substrat-store-signature'),
      body: raw,
      keys: { caller: [], platform: [vector.publicKey] },
      script: target.scriptName,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    expect(verdict.ok).toBe(true);
  });

  it('counts bytes, not characters: a body of 3 000 000 two-byte characters is over', async () => {
    const sent: Request[] = [];
    const pad = 'é'.repeat(3_000_000);
    await expect(
      callPlatformScopeStoreAt(dispatchOf(sent), target, 'substrat.stage-page', { stageId: 's', seq: 0, tables: [{ name: 't', ddl: 'd', columns: ['a'], rows: [[pad]] }] }),
    ).rejects.toMatchObject({ status: 413 });
    expect(sent).toHaveLength(0);
  });
});

describe("a store's refusal reaches the control plane with the store's error as its cause (D-100)", () => {
  it("hands on settings_unknown as a ControlPlaneError at the store's status, its cause the StoreError", async () => {
    const dispatch = {
      platformKey: vector.privateKeyPkcs8,
      fetch: async () => Response.json({ error: { ...STORE_SETTINGS_REFUSAL.unknown, message: "this release takes no namespace 'index'" } }),
    };
    const refused = await callPlatformScopeStoreAt(dispatch, { scriptName: 'substrat-store-graph--canary', objectName: 'o' }, 'substrat.read-settings', { namespace: 'index' })
      .then(() => undefined, (e: unknown) => e);
    expect(refused).toBeInstanceOf(ControlPlaneError);
    expect((refused as ControlPlaneError).status).toBe(STORE_SETTINGS_REFUSAL.unknown.status);
    const cause = (refused as ControlPlaneError).cause;
    expect(cause).toBeInstanceOf(StoreError);
    expect({ code: (cause as StoreError).storeCode, status: (cause as StoreError).storeStatus }).toEqual(STORE_SETTINGS_REFUSAL.unknown);
  });
});
