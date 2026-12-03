/**
 * The connector driven on a real host the way the platform drives it (#3377): one connection's doors
 * built from the host, under the `(host, …)` signatures the suite was written against, so what it
 * asserts did not move with the code. A test copy of `@substrat-run/control-plane-api`'s first-party
 * connection doors (`connectionBindingDoor`, `firstPartyConnectionDoor`) and of `keyedInspection`'s
 * probe, which this package cannot import (that package's own suites run this connector, so the edge
 * would be a cycle). The control plane's wiring is held in `apps/control-plane/test/connectors.test.ts`
 * and `packages/control-plane-api/test/connection-landings.test.ts`.
 */
import { connectionId as connectionIdSchema, scopeId as scopeIdSchema, tenantId as tenantIdSchema, type ConnectionId, type ConnectionProbe } from '@substrat-run/contracts';
import { credentialBoundFetch, deadlineFetch, settleConnectionUse, type FetchLike, type ScopeHost } from '@substrat-run/kernel';
import {
  bindFortnoxScope as bindWith,
  fortnoxCallConfig,
  fortnoxCredentialHosts,
  fortnoxScopeBinding,
  fortnoxBoundScopes,
  fortnoxSweepPass,
  fortnoxSweepResultOf,
  fortnoxConnectionActivity as activityOf,
  listFortnoxBindings as listIn,
  pollFortnoxScope as pollWith,
  runFortnoxCall,
  sweepFortnoxLedger as sweepWith,
  syncFortnoxScope as syncScopeWith,
  syncFortnoxSupplierInvoices as syncInvoicesWith,
  unbindFortnoxScope as unbindIn,
  type FortnoxBinding,
  type FortnoxBindingDoor,
  type FortnoxConnectionDoor,
  type FortnoxConnectionState,
  type FortnoxConnectorOptions,
  type FortnoxOpened,
  type FortnoxScopePoll,
  type FortnoxSweepPass,
  type FortnoxSweepResult,
} from '../src/index.js';

export function stateOn(host: ScopeHost, id: string): FortnoxConnectionState {
  const c = connectionIdSchema.parse(id);
  return {
    get: (key) => host.admin.getConnectorState(c, key),
    put: (key, value) => host.admin.putConnectorState(c, key, value),
    list: (prefix) => host.admin.listConnectorState(c, prefix),
  };
}

export function bindingDoorOn(host: ScopeHost, id: string): FortnoxBindingDoor {
  return {
    state: stateOn(host, id),
    holds: async ({ tenantId, scopeId, permission }) =>
      (await host.connectionGrantsInScope(tenantIdSchema.parse(tenantId), scopeIdSchema.parse(scopeId))).some(
        (g) => g.connectionId === id && g.permission === permission,
      ),
  };
}

/** A `fetch` recording every call against the connection as it is made. */
function recording(host: ScopeHost, id: ConnectionId, fetch: FetchLike): FetchLike {
  return async (input, init) => {
    const started = Date.now();
    try {
      const res = await fetch(input, init);
      await host.admin.recordConnectionUse(id, settleConnectionUse('fortnox', Date.now() - started, { response: res }));
      return res;
    } catch (err) {
      await host.admin.recordConnectionUse(id, settleConnectionUse('fortnox', Date.now() - started, { error: err }));
      throw err;
    }
  };
}

/**
 * D-81: every call the suite makes is held to the hosts this connector declares for its credential,
 * so a declaration that leaves out a host a call path uses turns the test of that path red.
 */
function bound(secret: Record<string, string>, fetch: FetchLike, oauthBase?: string): FetchLike {
  return credentialBoundFetch(fetch, { provider: 'fortnox', secret, bindings: fortnoxCredentialHosts(oauthBase ? { oauthBase } : {}) as never });
}

type At = { tenantId: string; vertical: string; externalAccountRef?: string | null; ownerScopeId?: string | null };

/** The live connection at `at`, as the platform's keyed open finds it, refused unless it is `expected`. */
async function openRow(host: ScopeHost, at: At, expected?: string) {
  const t = tenantIdSchema.parse(at.tenantId);
  const owner = at.ownerScopeId ? scopeIdSchema.parse(at.ownerScopeId) : undefined;
  const open =
    (at.externalAccountRef ? await host.admin.openConnection(t, at.vertical, 'fortnox', at.externalAccountRef, owner) : undefined) ??
    (await host.admin.openConnection(t, at.vertical, 'fortnox', undefined, owner));
  if (!open) throw new Error(`no live 'fortnox' connection for tenant ${at.tenantId} / vertical '${at.vertical}'`);
  if (expected !== undefined && open.id !== expected) {
    throw new Error(`binding names connection ${expected}, but the live 'fortnox' connection for tenant ${at.tenantId} / vertical '${at.vertical}' is ${open.id}. Re-bind the scope against ${open.id}.`);
  }
  return open;
}

export function doorOn(host: ScopeHost, id: string, io: { fetch: FetchLike; timeoutMs?: number; oauthBase?: string }): FortnoxConnectionDoor {
  const connectionId = connectionIdSchema.parse(id);
  return {
    connectionId,
    state: stateOn(host, connectionId),
    open: async (at): Promise<FortnoxOpened> => {
      const open = await openRow(host, at, connectionId);
      return {
        connection: {
          id: open.id,
          provider: 'fortnox',
          tenantId: tenantIdSchema.parse(at.tenantId),
          vertical: at.vertical,
          externalAccountRef: at.externalAccountRef ?? null,
          expiresAt: open.expiresAt,
        },
        secret: open.secret as Record<string, string>,
        fetch: recording(host, open.id, bound(open.secret as Record<string, string>, deadlineFetch(io.fetch, io.timeoutMs ?? 30_000), io.oauthBase)),
        state: stateOn(host, open.id),
        scope: (scopeId) => host.getConnectorScope(open.id, scopeIdSchema.parse(scopeId)),
        attachments: (scopeId) => host.getConnectorAttachments(open.id, scopeIdSchema.parse(scopeId)),
      };
    },
  };
}

const io = (o: Pick<FortnoxConnectorOptions, 'fetch' | 'timeoutMs' | 'oauthBase'>) => ({ fetch: o.fetch, ...(o.timeoutMs === undefined ? {} : { timeoutMs: o.timeoutMs }), ...(o.oauthBase === undefined ? {} : { oauthBase: o.oauthBase }) });
const pass = <O extends FortnoxConnectorOptions>({ fetch: _f, timeoutMs: _t, ...rest }: O) => rest;

export const bindFortnoxScope = (host: ScopeHost, input: Parameters<typeof bindWith>[1]) => bindWith(bindingDoorOn(host, input.connectionId), input);
export const listFortnoxBindings = (host: ScopeHost, id: string) => listIn(stateOn(host, id));
export const unbindFortnoxScope = (host: ScopeHost, id: string, scopeId: string) => unbindIn(stateOn(host, id), scopeId);
export const fortnoxConnectionActivity = (host: ScopeHost, id: string) => activityOf(stateOn(host, id));

export const sweepFortnoxLedger = (host: ScopeHost, id: string, options: FortnoxConnectorOptions & Omit<Parameters<typeof sweepWith>[1], 'fetch'>) =>
  sweepWith(doorOn(host, id, io(options)), pass(options));

export const pollFortnoxScope = (host: ScopeHost, id: string, scopeId: string, options: FortnoxConnectorOptions) =>
  pollWith(doorOn(host, id, io(options)), scopeId, pass(options));

/**
 * One scope's contract `sweep` call as the platform makes it (`sweepFirstPartyScopeThrough`, #3377): the
 * scope's binding read, the connection opened where it says, and one call carrying the deployment's
 * configuration (`config`) and handed nothing beside it but the doors no hop carries, the pass it is
 * part of, if any, and the suite's clock. `null` when the scope has no binding.
 */
async function sweepCall(host: ScopeHost, id: string, scopeId: string, options: FortnoxConnectorOptions, pass?: FortnoxSweepPass) {
  const door = doorOn(host, id, io(options));
  const found = await fortnoxScopeBinding(id, door.state, scopeId);
  if (found === null) return null;
  const opened = await door.open(found.at);
  const { secret, connection, fetch, state, scope, attachments } = opened;
  const response = await runFortnoxCall(
    {
      role: 'sweep',
      provider: 'fortnox',
      connection: { ...connection, secret },
      binding: { scopeId, operation: found.binding.operation, permission: found.binding.permission, options: {}, declared: {}, boundAt: found.binding.boundAt },
      state: [],
      config: fortnoxCallConfig(options),
    },
    { fetch, state, scope, attachments, rethrow: true, ...(pass ? { pass } : {}), ...(options.now ? { options: { now: options.now } } : {}) },
  );
  if (!response.ok) throw new Error(response.error);
  return response.result as { poll: FortnoxScopePoll; swept: FortnoxSweepResult };
}

/**
 * A poll of one scope as the platform makes it (`sweepFirstPartyScope`, #3377): one contract `sweep`
 * call. `null` when the scope has no binding. The suite's options reach the poll only through `config`.
 */
export async function pollFortnoxScopeOverContract(host: ScopeHost, id: string, scopeId: string, options: FortnoxConnectorOptions): Promise<FortnoxScopePoll | null> {
  return (await sweepCall(host, id, scopeId, options))?.poll ?? null;
}

/**
 * The scheduled pass as the platform makes it (`sweepFirstPartyScopes`, #3377): one contract `sweep` call
 * per bound scope, each handed the same pass, and their answers read back as one pass. A scope whose
 * call could not be made or threw is that scope's failure; one unbound since the listing is passed by.
 */
export async function sweepFortnoxLedgerOverContract(host: ScopeHost, id: string, options: FortnoxConnectorOptions, pass: FortnoxSweepPass = fortnoxSweepPass()): Promise<FortnoxSweepResult> {
  const parts: FortnoxSweepResult[] = [];
  const unanswered: { scopeId: string; error: string }[] = [];
  for (const scopeId of await fortnoxBoundScopes(stateOn(host, id))) {
    try {
      const answer = await sweepCall(host, id, scopeId, options, pass);
      if (answer) parts.push(answer.swept);
    } catch (e) {
      unanswered.push({ scopeId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return fortnoxSweepResultOf(parts, unanswered);
}

/** One binding's sync, opened where the binding says, as the sweep opens it. */
async function openedFor(host: ScopeHost, id: string, binding: FortnoxBinding, options: FortnoxConnectorOptions) {
  return doorOn(host, id, io(options)).open({ tenantId: binding.tenantId, vertical: binding.vertical, externalAccountRef: binding.externalAccountRef ?? null, ownerScopeId: binding.ownerScopeId ?? null });
}

export const syncFortnoxScope = async (host: ScopeHost, id: string, binding: FortnoxBinding, options: FortnoxConnectorOptions & { period?: { from: string; to: string } }) =>
  syncScopeWith(await openedFor(host, id, binding, options), binding, pass(options));

export const syncFortnoxSupplierInvoices = async (host: ScopeHost, id: string, binding: FortnoxBinding, options: FortnoxConnectorOptions & { budget?: { details: number } }) =>
  syncInvoicesWith(await openedFor(host, id, binding, options), binding, pass(options));

/**
 * A stored connection's probe, as the platform runs it (`keyedInspection`): the row's company and
 * owner opened, the probe called over the contract, and the state it answers written.
 */
export async function probeFortnoxConnection(
  host: ScopeHost,
  connection: { id?: string; tenantId: string; vertical: string; externalAccountRef?: string | null; ownerScopeId?: string | null },
  options: FortnoxConnectorOptions,
): Promise<ConnectionProbe> {
  const open = await openRow(host, connection, connection.id);
  const { fetch: _f, timeoutMs: _t, sleep: _s, rateWindow: _r, ...callOptions } = options;
  const response = await runFortnoxCall(
    {
      role: 'probe',
      provider: 'fortnox',
      connection: {
        id: open.id,
        tenantId: connection.tenantId,
        vertical: connection.vertical,
        provider: 'fortnox',
        externalAccountRef: connection.externalAccountRef ?? null,
        expiresAt: open.expiresAt,
        secret: open.secret as Record<string, string>,
      },
      state: [],
    },
    { fetch: recording(host, open.id, bound(open.secret as Record<string, string>, deadlineFetch(options.fetch, options.timeoutMs ?? 15_000), options.oauthBase)), options: callOptions, rethrow: true },
  );
  if (!response.ok) throw new Error(response.error);
  for (const { key, value } of response.state) await host.admin.putConnectorState(open.id, key, value);
  return response.result as ConnectionProbe;
}
