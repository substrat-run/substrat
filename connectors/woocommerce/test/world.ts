import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  connectionId,
  instant,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  type CommerceChange,
  type ConnectionId,
  type DomainEvent,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  credentialBoundFetch,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type ConnectionContext,
  type FetchLike,
  type ModuleRegistration,
  type OperationHandler,
} from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  runWooCommerceCall,
  woocommerceCredentialHosts,
  woocommerceConnectionActivity,
  type WooCommerceBinding,
  type WooCommerceConnectorOptions,
  type WooCommerceSweepOutcome,
} from '../src/index.js';
import type { WooCommerceMock } from '../src/mock.js';

export const RECORD = permissionKey.parse('commerce:record');
export const OPERATION = 'shop/record-commerce';

/**
 * The platform's half, stood in (#3377): what the control plane does around a call to the connector,
 * for the one connection and the one store of a world. It keeps each binding where the platform does
 * (`woocommerce:binding:<scope>`), hands a sweep the scope's state at the platform's keys, and lands
 * through the scope as the connection. Which connection a binding opens, and the refusals that keep a
 * scope's own shop in that scope, are the platform's (`packages/control-plane-api`'s
 * `keyed-connector-calls`), and are tested there.
 */
const BINDINGS = 'woocommerce:binding:';
type Host = SqliteScopeHost;

function stateDoor(host: Host, id: ConnectionId, binding: WooCommerceBinding): ConnectionContext['state'] {
  let row = binding;
  const raw = (key: string) => {
    const at = key.indexOf(':');
    const base = `woocommerce:${key.slice(0, at)}:${binding.scopeId}:`;
    return { base, raw: `${base}${key.slice(at + 1)}`, ns: key.slice(0, at) };
  };
  return {
    get: async (key) => (key === 'sync' ? row.lastSync : ((await host.admin.getConnectorState(id, raw(key).raw)) ?? undefined)),
    put: async (key, value) => {
      if (key !== 'sync') return host.admin.putConnectorState(id, raw(key).raw, value);
      // Only over the row as last read or written, as the platform can write it.
      const next = { ...row, lastSync: value as WooCommerceBinding['lastSync'] };
      if (await host.admin.swapConnectorState(id, `${BINDINGS}${binding.scopeId}`, row, next)) row = next;
    },
    list: async (prefix = '') => {
      const { base, raw: p, ns } = raw(prefix);
      return (await host.admin.listConnectorState(id, p)).filter((r) => r.value !== null).map((r) => ({ key: `${ns}:${r.key.slice(base.length)}`, value: r.value }));
    },
  };
}

const bindingsOf = async (host: Host, id: ConnectionId): Promise<WooCommerceBinding[]> =>
  (await host.admin.listConnectorState(id, BINDINGS)).map((r) => r.value).filter((v): v is WooCommerceBinding => v !== null && typeof v === 'object');

/** The call's connection, opened as the platform opens it: by the store its binding records. */
async function opened(host: Host, id: ConnectionId, tenant: string, account: string | null | undefined) {
  const open = await host.admin.openConnection(tenantId.parse(tenant), 'shop', 'woocommerce', account ?? undefined);
  if (open?.id !== id) throw new Error(`the stand-in opened ${open?.id ?? 'nothing'} for ${id}`);
  return { id, tenantId: tenantId.parse(tenant), vertical: 'shop', provider: 'woocommerce', externalAccountRef: account ?? null, expiresAt: null, secret: open.secret as Record<string, string> };
}

const contractBinding = (b: WooCommerceBinding) => ({ scopeId: b.scopeId, operation: b.operation, permission: b.permission, options: {}, declared: {}, boundAt: instant.parse(b.boundAt) });

/**
 * A host with one tenant, one `shop` scope, a WooCommerce connection to `mock`, and a stand-in for
 * the vertical's landing operation that records what it was handed. `onLand` runs inside the
 * landing, for a test that changes the store while a sweep is walking it.
 */
export async function world(
  mock: WooCommerceMock,
  opts: {
    grant?: boolean;
    onLand?: (c: CommerceChange) => void;
    /** The store the connection is keyed on (#3219); absent, a connection made before that. */
    account?: string;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-woocommerce-'));
  const landed: CommerceChange[] = [];
  /** Every landing with the scope it landed in, for the isolation tests (#3201). */
  const landedIn: { scopeId: string; change: CommerceChange }[] = [];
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
        // First, so a hook that throws (a landing the vertical refuses) records nothing as landed.
        opts.onLand?.(input);
        landed.push(input);
        landedIn.push({ scopeId: ctx.scopeId, change: input });
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const connId: ConnectionId = connectionId.parse(ulid());
  // D-81: every call the suite makes is held to the store the credential names, so a declaration
  // that leaves out a host a call path uses turns that path's test red.
  const fetch = credentialBoundFetch(mock.fetch, { provider: 'woocommerce', secret: mock.secret, bindings: woocommerceCredentialHosts(mock.secret) as never });
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch });
  host.registerModule(module);
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(staff, t, 'shop');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: 'shop' });
  await host.admin.activateScope(staff, t, s);
  await host.admin.createConnection(staff, { id: connId, tenantId: t, vertical: 'shop', provider: 'woocommerce', label: 'Acme store', secret: mock.secret, ...(opts.account ? { externalAccountRef: opts.account } : {}) });
  if (opts.grant !== false) {
    await host.admin.grantToConnection(staff, { connectionId: connId, permission: RECORD, node: { tenantId: t, scopeId: s }, grantedBy: staff });
  }
  const waited: number[] = [];
  const options = (over: Partial<WooCommerceConnectorOptions> = {}): WooCommerceConnectorOptions => ({
    fetch,
    sleep: async (ms) => {
      waited.push(ms);
    },
    ...over,
  });
  const door = (id: string, scope: string) => host.getConnectorScope(connectionId.parse(id), scopeId.parse(scope));
  /** A sweep of every scope `id` is bound to, one `sweep` call each, reported as the platform reports it. */
  const sweep = async (over: Partial<WooCommerceConnectorOptions> = {}, id: ConnectionId = connId) => {
    const { fetch, ...rest } = options(over);
    const result = { found: 0, synced: [] as Omit<Extract<WooCommerceSweepOutcome, { ok: true }>, 'ok'>[], unchanged: 0, failed: [] as { scopeId: string; error: string; said?: string }[] };
    for (const binding of await bindingsOf(host, id)) {
      result.found += 1;
      const answer = await runWooCommerceCall(
        { role: 'sweep', provider: 'woocommerce', connection: await opened(host, id, t, binding.externalAccountRef), binding: contractBinding(binding), state: [] },
        { fetch: fetch as FetchLike, options: rest, scope: door, state: stateDoor(host, id, binding) },
      );
      if (!answer.ok) throw new Error(answer.error);
      const { landed, outcome } = answer.result as { landed: number; outcome: WooCommerceSweepOutcome };
      if (!outcome.ok) result.failed.push({ scopeId: outcome.scopeId, error: outcome.error, ...(outcome.said ? { said: outcome.said } : {}) });
      else if (landed > 0) {
        const { ok: _, ...synced } = outcome;
        result.synced.push(synced);
      } else result.unchanged += 1;
    }
    return result;
  };
  /**
   * One write request dispatched from this world's scope, through its binding, answered as the call
   * answers it: a failure is `ok: false` with its status and who refused (#3377), never a throw.
   */
  const dispatch = async (event: DomainEvent, over: Partial<WooCommerceConnectorOptions> = {}) => {
    const { fetch, ...rest } = options(over);
    const [binding] = await bindingsOf(host, connId);
    return runWooCommerceCall(
      { role: 'dispatch', provider: 'woocommerce', connection: await opened(host, connId, t, binding?.externalAccountRef ?? opts.account), scopeId: s, binding: binding ? contractBinding(binding) : null, event, state: [] },
      { fetch: fetch as FetchLike, options: rest, scope: door },
    );
  };
  return {
    host,
    staff,
    connId,
    tenantId: t,
    scopeId: s,
    landed,
    landedIn,
    waited,
    options,
    bind: async () => {
      const binding: WooCommerceBinding = {
        scopeId: s,
        tenantId: t,
        vertical: 'shop',
        operation: OPERATION,
        permission: RECORD,
        ...(opts.account ? { externalAccountRef: opts.account } : {}),
        boundAt: new Date().toISOString(),
      };
      await host.admin.putConnectorState(connId, `${BINDINGS}${s}`, binding);
      return binding;
    },
    sweep,
    dispatch,
    bindings: () => bindingsOf(host, connId),
    activity: async () => woocommerceConnectionActivity(await bindingsOf(host, connId)),
    close: () => {
      host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type World = Awaited<ReturnType<typeof world>>;

/** Set a mock row's modified date (GMT and local) — a merchant saving it. */
export function touch(row: Record<string, unknown>, gmt: string, over: Record<string, unknown> = {}): void {
  Object.assign(row, over, { date_modified_gmt: gmt, date_modified: gmt });
}
