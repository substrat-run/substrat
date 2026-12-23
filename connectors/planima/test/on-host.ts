/**
 * The connector driven on a real host the way the platform drives it (#3377): one connection's
 * doors built from the host, the sweep a `sweep-connection` call of the contract (parsed as the
 * platform parses it, the provider host carried only in its `config`) answered by `runPlanimaCall`
 * and landed here. A test copy of
 * `@substrat-run/control-plane-api`'s first-party connection doors and `sweepFirstPartyConnection`,
 * which this package cannot import (that package's own suites run this connector, so the edge would
 * be a cycle). The control plane's wiring is held in `apps/control-plane/test/connectors.test.ts` and
 * `packages/control-plane-api/test/connection-landings.test.ts`.
 */
import { connectionId as connectionIdSchema, connectorScriptCallRequest, scopeId as scopeIdSchema, tenantId as tenantIdSchema } from '@substrat-run/contracts';
import { credentialBoundFetch, deadlineFetch, settleConnectionUse, type ConnectionContext, type FetchLike, type ScopeHost } from '@substrat-run/kernel';
import {
  planimaCallConfig,
  planimaConnectionBindings,
  planimaCredentialHosts,
  readPlanimaScope,
  runPlanimaCall,
  type PlanimaBinding,
  type PlanimaBindingDoor,
  type PlanimaConnectionSweepResult,
  type PlanimaConnectorOptions,
  type PlanimaSweepResult,
  type PlanimaSyncResult,
} from '../src/index.js';

export function stateOn(host: ScopeHost, id: string): ConnectionContext['state'] {
  const c = connectionIdSchema.parse(id);
  return {
    get: (key) => host.admin.getConnectorState(c, key),
    put: (key, value) => host.admin.putConnectorState(c, key, value),
    list: (prefix) => host.admin.listConnectorState(c, prefix),
  };
}

export function bindingDoorOn(host: ScopeHost, id: string): PlanimaBindingDoor {
  return {
    state: stateOn(host, id),
    holds: async ({ tenantId, scopeId, permission }) =>
      (await host.connectionGrantsInScope(tenantIdSchema.parse(tenantId), scopeIdSchema.parse(scopeId))).some(
        (g) => g.connectionId === id && g.permission === permission,
      ),
  };
}

/**
 * Open the connection `id` at (tenant, vertical), refusing any other, with each call recorded, and
 * held to the hosts the connector declares for its token (D-81): a declaration that leaves out a host
 * a call path uses turns that path's test red.
 */
async function openOn(host: ScopeHost, id: string, at: { tenantId: string; vertical: string }, fetch: FetchLike, apiBase?: string) {
  const open = await host.admin.openConnection(tenantIdSchema.parse(at.tenantId), at.vertical, 'planima');
  if (!open) throw new Error(`no live 'planima' connection for tenant ${at.tenantId} / vertical '${at.vertical}'`);
  if (open.id !== id) throw new Error(`the live 'planima' connection is ${open.id}, not ${id}: a call for one connection is never handed another`);
  const bounded = credentialBoundFetch(deadlineFetch(fetch, 30_000), { provider: 'planima', secret: open.secret, bindings: planimaCredentialHosts(apiBase ? { apiBase } : {}) as never });
  const recorded: FetchLike = async (input, init) => {
    const started = Date.now();
    try {
      const res = await bounded(input, init);
      await host.admin.recordConnectionUse(open.id, settleConnectionUse('planima', Date.now() - started, { response: res }));
      return res;
    } catch (err) {
      await host.admin.recordConnectionUse(open.id, settleConnectionUse('planima', Date.now() - started, { error: err }));
      throw err;
    }
  };
  return {
    connection: { id: open.id, provider: 'planima', tenantId: tenantIdSchema.parse(at.tenantId), vertical: at.vertical, externalAccountRef: null, expiresAt: open.expiresAt },
    secret: open.secret,
    fetch: recorded,
    state: stateOn(host, open.id),
    scope: (scopeId: string) => host.getConnectorScope(open.id, scopeIdSchema.parse(scopeId)),
  };
}

type Options = Omit<PlanimaConnectorOptions, 'fetch'> & { fetch: FetchLike; window?: { fromYear: number; toYear: number } };

/** Land one scope's answer: every page in order, then its cursor. */
async function land(conn: Awaited<ReturnType<typeof openOn>>, binding: Pick<PlanimaBinding, 'scopeId' | 'operation'>, pages: readonly unknown[], state: Record<string, unknown>) {
  const scope = await conn.scope(binding.scopeId);
  for (const page of pages) await scope.invoke(binding.operation, page);
  for (const [key, value] of Object.entries(state)) await conn.state.put(key, value);
}

/** One scope's read, landed — what one scope of a sweep does. */
export async function syncOn(host: ScopeHost, id: string, binding: PlanimaBinding, options: Options): Promise<PlanimaSyncResult> {
  const { fetch, ...rest } = options;
  const conn = await openOn(host, id, binding, fetch, rest.apiBase);
  const read = await readPlanimaScope(conn, binding, rest);
  if (read.sync.changed) await land(conn, binding, read.land, read.state);
  return read.sync;
}

/** A whole sweep of a connection, as the platform runs it: one `sweep-connection` call, landed. */
export async function sweepOn(host: ScopeHost, id: string, options: Options): Promise<PlanimaSweepResult> {
  const { fetch, apiBase, now, sleep, passMs } = options;
  const bindings = await planimaConnectionBindings(stateOn(host, id));
  if (bindings.length === 0) return { found: 0, synced: [], unchanged: 0, unfinished: [], failed: [] };
  const conn = await openOn(host, id, bindings[0]!.at, fetch, apiBase);
  const config = planimaCallConfig({ apiBase });
  const request = connectorScriptCallRequest.parse({
    role: 'sweep-connection',
    provider: 'planima',
    connection: { ...conn.connection, secret: conn.secret },
    bindings: bindings.map((b) => b.binding),
    state: bindings.flatMap((b) => b.state),
    ...(Object.keys(config).length > 0 ? { config } : {}),
  });
  const answer = await runPlanimaCall(request, { fetch: conn.fetch, clocks: { now, sleep, passMs } });
  if (answer.status !== 200 || !answer.body.ok) throw new Error(`the sweep-connection call failed: ${JSON.stringify(answer.body)}`);
  const { scopes, report } = answer.body.result as PlanimaConnectionSweepResult;
  const result: PlanimaSweepResult = { found: bindings.length, synced: [], unchanged: report.unchanged.length, unfinished: report.unfinished, failed: [...report.failed] };
  // The answer's own writes come before any landing, as the platform applies them.
  for (const w of answer.body.state) await conn.state.put(w.key, w.value);
  for (const s of scopes) {
    const carried = bindings.find((b) => b.binding.scopeId === s.scopeId)!.binding;
    try {
      await land(conn, carried, s.land, Object.fromEntries(s.state.map((w) => [w.key, w.value])));
      result.synced.push(...report.changed.filter((c) => c.scopeId === s.scopeId));
    } catch (err) {
      result.failed.push({ scopeId: s.scopeId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
