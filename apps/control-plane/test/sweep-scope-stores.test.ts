import { describe, expect, it } from 'vitest';
import { scopeId, scopeStoreScriptName, tenantId, type Scope, type StoreDriverRegistration } from '@substrat-run/contracts';
import { scopeStoreSignerPublicKey, verifyScopeStoreCall } from '@substrat-run/contracts/scope-store-envelope';
import { ulid } from '@substrat-run/kernel';
import { declaredScopeStoresFence, declaredStoreSizes, platformStoresFor } from '../src/worker.js';

/**
 * #2207: the sweep's reap wipe and storage gauge name a scope's stores from the version its
 * deployment runs (`scopeStoresOf`), as the router does. An install on the serving pin has no
 * bound version; reading only the bound one skipped its store. Anything that cannot be told, or
 * no route to the stores, refuses (503) instead of skipping.
 */
describe('the sweep reaches a serving-pinned store, and never skips one silently (#2207)', () => {
  const driver = { driver: 'graph' } as never;
  const manifest = JSON.stringify({
    version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01',
    digests: { manifest: 'm', permission: 'p', migration: 'g' },
    scopeStores: [{ binding: 'GRAPH', driver: 'graph' }],
  });
  const scope = (servingRef: string | null): Scope => ({
    id: scopeId.parse(ulid()), tenantId: tenantId.parse(ulid()), vertical: 'graphy',
    servingRef, verticalVersionId: null,
  }) as unknown as Scope;
  const admin = {
    verticalServing: async () => ({ ref: 'graphy-stable', versionId: 'served', doClasses: [], migrationTag: 't' }),
    versionManifest: async () => manifest,
    verticalScopeStores: async () => [{ binding: 'GRAPH', driver: 'graph' }],
  };
  const status = (e: unknown) => (e as { status?: number } | undefined)?.status;
  const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);
  const fence = async (env: Parameters<typeof platformStoresFor>[0], s: Scope, drivers?: readonly StoreDriverRegistration[]) =>
    (await declaredScopeStoresFence(platformStoresFor(env), admin, s, drivers))();

  it('a serving-pinned install with a store is not skipped: with no route to the stores, the wipe and the gauge refuse', async () => {
    // `undefined` is the hosted registry, `STORE_DRIVERS`, which holds graph.
    for (const drivers of [[driver], undefined]) {
      expect(status(await refusal(fence({}, scope('graphy-stable'), drivers)))).toBe(503);
      expect(status(await refusal(declaredStoreSizes({}, admin, scope('graphy-stable'), drivers)))).toBe(503);
    }
  });

  it('a serving-pinned install is fenced and sized with the enabled platform envelope for its script', async () => {
    // The shared vector's PKCS8 key (packages/contracts/test/vectors/scope-store-envelope.json).
    const key = 'MC4CAQAwBQYDK2VwBCIEIOPA7a30FgDjM6aB-oV3_tRs_eDbRaDFHMxNOY5aAiZJ';
    const { publicKey } = await scopeStoreSignerPublicKey(key);
    const scriptName = scopeStoreScriptName('graphy', 'graph');
    const asked: { script: string; op: string; v: number; actor?: string }[] = [];
    const routed = {
      STORE_PLATFORM_KEY: key,
      DISPATCH: {
        get: (script: string) => ({
          fetch: async (request: Request) => {
            const body = await request.text();
            const result = await verifyScopeStoreCall({
              envelope: request.headers.get('x-substrat-store-envelope'), signature: request.headers.get('x-substrat-store-signature'),
              script, body, keys: { platform: [publicKey], caller: [] }, nowSeconds: Math.floor(Date.now() / 1000),
            });
            if (!result.ok) throw new Error('test store rejected the envelope');
            const { op, v, actor } = result.envelope;
            asked.push({ script, op, v, actor });
            return Response.json({ result: op === 'substrat.size' ? { bytes: 7 } : {} });
          },
        }),
      },
    } as unknown as Parameters<typeof platformStoresFor>[0];
    const selected = { ...routed, STORE_PLATFORM_ENVELOPE_V2_SCRIPT: ` ${scriptName} ` };
    const s = scope('graphy-stable');
    await fence(selected, s, [driver]);
    expect(await declaredStoreSizes(selected, admin, s, [driver])).toEqual([{ binding: 'GRAPH', bytes: 7 }]);
    await fence(routed, s, [driver]);
    expect(asked).toEqual([
      { script: scriptName, op: 'substrat.fence', v: 2, actor: 'platform' },
      { script: scriptName, op: 'substrat.size', v: 2, actor: 'platform' },
      { script: scriptName, op: 'substrat.fence', v: 1, actor: undefined },
    ]);
  });

  it('a scope whose version cannot be told refuses once a driver is registered', async () => {
    for (const s of [scope(null), scope('graphy-older')]) {
      expect(status(await refusal(fence({}, s, [driver])))).toBe(503);
      expect(status(await refusal(declaredStoreSizes({}, admin, s, [driver])))).toBe(503);
    }
  });

  it('with no driver registered nothing can hold a store, and both proceed as before', async () => {
    await expect(fence({}, scope('graphy-stable'), [])).resolves.toBeUndefined();
    await expect(declaredStoreSizes({}, admin, scope(null), [])).resolves.toEqual([]);
  });
});
