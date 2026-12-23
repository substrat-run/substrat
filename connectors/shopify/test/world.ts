import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectionId, instant, moduleManifest, permissionKey, platformActorId, scopeId, tenantId, type CommerceChange, type ConnectionId } from '@substrat-run/contracts';
import { assertAllowed, credentialBoundFetch, ulid, undeclaredOperations, webCryptoSecretBox, type ConnectionContext, type FetchLike, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { runShopifyCall, shopifyCredentialHosts, type ShopifyBinding, type ShopifyConnectorOptions, type ShopifySweepOutcome } from '../src/index.js';
import type { ShopifyMock } from '../src/mock.js';
import { NOW } from './fixture.js';

export const RECORD = permissionKey.parse('commerce:record');
export const OPERATION = 'shop/record-commerce';

/**
 * The platform's half, stood in (#3377): what the control plane does around a call to the connector,
 * for a world's one connection. It keeps each binding where the platform does (`shopify:binding:<scope>`),
 * hands a sweep the scope's state at the platform's keys — the cursor written back only over the
 * binding the pass started from — and lands through the scope as the connection. Which connection a
 * binding opens is the platform's (`packages/control-plane-api`'s `keyed-connector-calls`), tested there.
 */
const BINDINGS = 'shopify:binding:';
type Host = SqliteScopeHost;

function stateDoor(host: Host, id: ConnectionId, binding: ShopifyBinding): ConnectionContext['state'] {
  let row = binding;
  const raw = (key: string) => {
    const at = key.indexOf(':');
    const base = `shopify:${key.slice(0, at)}:${binding.scopeId}:`;
    return { base, raw: `${base}${key.slice(at + 1)}`, ns: key.slice(0, at) };
  };
  return {
    get: async (key) => (key === 'sync' ? row.lastSync : ((await host.admin.getConnectorState(id, raw(key).raw)) ?? undefined)),
    put: async (key, value) => {
      if (key !== 'sync') return host.admin.putConnectorState(id, raw(key).raw, value);
      const next = { ...row, lastSync: value as ShopifyBinding['lastSync'] };
      if (await host.admin.swapConnectorState(id, `${BINDINGS}${binding.scopeId}`, row, next)) row = next;
    },
    list: async (prefix = '') => {
      const { base, raw: p, ns } = raw(prefix);
      return (await host.admin.listConnectorState(id, p)).filter((r) => r.value !== null).map((r) => ({ key: `${ns}:${r.key.slice(base.length)}`, value: r.value }));
    },
  };
}

const bindingsOf = async (host: Host, id: ConnectionId): Promise<ShopifyBinding[]> =>
  (await host.admin.listConnectorState(id, BINDINGS)).map((r) => r.value).filter((v): v is ShopifyBinding => v !== null && typeof v === 'object');

/**
 * A host with one tenant, one `shop` scope, a Shopify connection to `mock`, and a stand-in for the
 * vertical's landing operation that records what it was handed. The sweep runs on `clock`, the same
 * clock the mock judges tokens and the 60-day window by; `onLand` runs inside the landing.
 */
export async function world(mock: ShopifyMock, opts: { grant?: boolean; onLand?: (c: CommerceChange) => void | Promise<void>; clock?: { now: number } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-shopify-'));
  const clock = opts.clock ?? { now: NOW };
  const landed: CommerceChange[] = [];
  const module: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@test/shop',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: RECORD, description: 'land a store record' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'shop',
    }),
    ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
      [OPERATION]: (async (ctx, input: CommerceChange) => {
        assertAllowed(await ctx.check(RECORD));
        await opts.onLand?.(input);
        landed.push(input);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const connId: ConnectionId = connectionId.parse(ulid());
  // D-81: every call the suite makes is held to the shop the credential names, so a declaration
  // that leaves out a host or path a call uses turns that path's test red.
  const fetch = credentialBoundFetch(mock.fetch, { provider: 'shopify', secret: mock.secret, bindings: shopifyCredentialHosts(mock.secret) as never });
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch });
  host.registerModule(module);
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(staff, t, 'shop');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: 'shop' });
  await host.admin.activateScope(staff, t, s);
  await host.admin.createConnection(staff, { id: connId, tenantId: t, vertical: 'shop', provider: 'shopify', label: 'Acme shop', secret: mock.secret, externalAccountRef: mock.shop });
  if (opts.grant !== false) {
    await host.admin.grantToConnection(staff, { connectionId: connId, permission: RECORD, node: { tenantId: t, scopeId: s }, grantedBy: staff });
  }
  const waited: number[] = [];
  const options = (over: Partial<ShopifyConnectorOptions> = {}): ShopifyConnectorOptions => ({
    fetch,
    now: () => clock.now,
    sleep: async (ms) => {
      waited.push(ms);
    },
    ...over,
  });
  const door = (id: string, scope: string) => host.getConnectorScope(connectionId.parse(id), scopeId.parse(scope));
  /** A sweep of every bound scope, one `sweep` call each, reported as the platform reports it. */
  const sweep = async (over: Partial<ShopifyConnectorOptions> = {}) => {
    const { fetch, ...rest } = options(over);
    const result = { found: 0, synced: [] as Omit<Extract<ShopifySweepOutcome, { ok: true }>, 'ok'>[], unchanged: 0, failed: [] as { scopeId: string; error: string; said?: string }[] };
    for (const binding of await bindingsOf(host, connId)) {
      result.found += 1;
      const open = await host.admin.openConnection(t, 'shop', 'shopify', binding.externalAccountRef ?? undefined);
      const connection = { id: connId, tenantId: t, vertical: 'shop', provider: 'shopify', externalAccountRef: binding.externalAccountRef ?? null, expiresAt: null, secret: open!.secret as Record<string, string> };
      const contract = { scopeId: binding.scopeId, operation: binding.operation, permission: binding.permission, options: {}, declared: {}, boundAt: instant.parse(binding.boundAt) };
      const answer = await runShopifyCall(
        { role: 'sweep', provider: 'shopify', connection, binding: contract, state: [] },
        { fetch: fetch as FetchLike, options: rest, scope: door, state: stateDoor(host, connId, binding) },
      );
      if (!answer.ok) throw new Error(answer.error);
      const { landed, outcome } = answer.result as { landed: number; outcome: ShopifySweepOutcome };
      if (!outcome.ok) result.failed.push({ scopeId: outcome.scopeId, error: outcome.error, ...(outcome.said ? { said: outcome.said } : {}) });
      else if (landed > 0) {
        const { ok: _, ...synced } = outcome;
        result.synced.push(synced);
      } else result.unchanged += 1;
    }
    return result;
  };
  return {
    host,
    connId,
    scopeId: s,
    /** Staff suspending the app's scope, or bringing it back: the host's gate judges every landing. */
    suspend: () => host.admin.suspendScope(staff, t, s),
    unsuspend: () => host.admin.unsuspendScope(staff, t, s),
    landed,
    waited,
    clock,
    options,
    bind: async () => {
      const binding: ShopifyBinding = { scopeId: s, tenantId: t, vertical: 'shop', operation: OPERATION, permission: RECORD, externalAccountRef: mock.shop, boundAt: new Date().toISOString() };
      await host.admin.putConnectorState(connId, `${BINDINGS}${s}`, binding);
      return binding;
    },
    unbind: () => host.admin.putConnectorState(connId, `${BINDINGS}${s}`, null),
    sweep,
    bindings: () => bindingsOf(host, connId),
    binding: async () => (await bindingsOf(host, connId))[0]!,
    close: () => {
      host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type World = Awaited<ReturnType<typeof world>>;

/** A merchant saving a mock row at `updatedAt`. */
export function touch(row: Record<string, unknown>, updatedAt: string, over: Record<string, unknown> = {}): void {
  Object.assign(row, over, { updatedAt });
}
