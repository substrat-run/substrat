/**
 * D-91 (`docs/architecture/vertical-connectors.md` §6.3, scope-facets.md §9): the platform's side of an
 * app's own connector code in an isolate of its own. An entry whose scopes and routes run in their facets
 * runs none of the app's code in the script, so the two connector routes hand each call to the code over
 * RPC (`connectorFacetCalls` in `connectors.ts` is the other side), with one target made for that call:
 *
 * - `invoke`, `upload` and `open` reach the one scope the platform's call names, as its connection. Which
 *   scope, connection and event is read off the platform's request here, never off what the code passes. A
 *   call that names no scope (a probe, a whole connection's sweep, a webhook) is refused all three.
 * - `send` makes one outward request HERE, in the request the router dispatched. The isolate has no network
 *   of its own, so this is the code's only way out, and the egress worker judges it as the router's caller:
 *   the scope or the connection, the typed host and the sealed candidate the router set, none of them the
 *   code's word. Held here too, where code cannot get round it: how long a provider may take to answer,
 *   that a connection answered from a recording sends nothing, and that no header of the platform's leaves but
 *   the reference to a credential.
 *
 * A target acts only while its call runs: once the code has answered, every call on it is refused and a
 * request still open is ended, so a target the code kept acts for nobody.
 *
 * Node-loadable: nothing here imports `cloudflare:workers`.
 */
import { attachmentRecord, CREDENTIAL_REF_HEADER, substratError, type ConnectorCallRequest, type PlatformHostConnector, type TenantId } from '@substrat-run/contracts';
import { globalFetch, type ConnectorRequestInit, type ConnectorResponse, type FetchLike, type ScopeHost } from '@substrat-run/kernel';
import { readConnectorCall, type ConnectorCallDeps, type ConnectorCallRun } from './connectors.js';
import { refusalOf, type RoutesAnswer } from './routes-wire.js';

/** One outward request, as it crosses from the connector's isolate. */
export interface ConnectorFacetSend {
  readonly url: string;
  readonly init: Omit<ConnectorRequestInit, 'signal'> & { readonly redirect?: string };
}

type Upload = Parameters<ConnectorCallDeps['host']['connectorAttachmentUploadLocal']>[3];

/** What one connector call may do, handed to the code for that call alone. */
export interface ConnectorFacetTarget {
  invoke(operation: string, input: unknown): Promise<RoutesAnswer<unknown>>;
  upload(upload: Upload): Promise<RoutesAnswer<unknown>>;
  open(attachmentId: string): Promise<RoutesAnswer<{ record: unknown; body: Uint8Array; contentType: string } | null>>;
  send(request: ConnectorFacetSend): Promise<RoutesAnswer<ConnectorResponse>>;
}

/** The connector code as its isolate serves it (the facet's `ConnectorCalls` entrypoint). */
export interface ConnectorFacetHandle {
  call(target: ConnectorFacetTarget, request: ConnectorCallRequest): Promise<unknown>;
}

/** Whose isolate a call runs in. */
export interface ConnectorIsolateOf {
  readonly tenantId: TenantId;
  readonly connectionId: string;
}

export interface ConnectorFacetDeps {
  /**
   * The isolate of one connection's code: two connections of a tenant share none, so code serving one never
   * holds what a call of the other was handed. `null` for a typed credential's trial, which names no tenant
   * and no connection: an isolate no other call is ever given.
   */
  readonly isolateFor: (of: ConnectorIsolateOf | null) => ConnectorFacetHandle;
  /** The target as RPC carries it: the adapter's `connectorFacetTarget`, made for each call. */
  readonly target: (calls: ConnectorFacetTarget) => ConnectorFacetTarget;
  /** The script's own `fetch`, which a hosted dispatch sends through the egress worker. */
  readonly fetch?: FetchLike;
  /** How long a provider may take to answer one request, as a connector's in the app's own script. */
  readonly timeoutMs?: number;
}

const ENDED = 'the connector call this was handed to has ended, so it acts for nobody';

/** The one scope a call acts in, with the event asking when it is a delivery; null for a call that names none. */
function scopeOf(request: ConnectorCallRequest): { scopeId: string; eventId?: string } | null {
  if (request.role === 'sweep') return { scopeId: request.binding.scopeId };
  if (request.role === 'bind') return { scopeId: request.scopeId };
  if (request.role === 'dispatch') return { scopeId: request.scopeId, eventId: request.event.id };
  return null;
}

/** The code's headers, without any the platform reads, but the one that names a credential. */
function appHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => {
      const n = name.toLowerCase();
      return !n.startsWith('x-substrat-') || n === CREDENTIAL_REF_HEADER;
    }),
  );
}

/** What `request` may do through `host`, until `open` says the call has ended. */
export function connectorFacetTargetOf(
  request: ConnectorCallRequest,
  host: ConnectorCallDeps['host'],
  call: { readonly open: () => boolean; readonly signal: AbortSignal; readonly fetch: FetchLike; /** Called before anything that may write in the scope. */ readonly begins?: () => void },
): ConnectorFacetTarget {
  const connection = 'connection' in request ? request.connection : null;
  const scope = scopeOf(request);
  const answer = async <T>(fn: () => Promise<T>): Promise<RoutesAnswer<T>> => {
    try {
      if (!call.open()) throw substratError('forbidden', ENDED);
      return { ok: true, value: await fn() };
    } catch (err) {
      return refusalOf(err);
    }
  };
  const inScope = <T>(fn: (connection: string, tenant: string, scope: string, event: string | undefined) => Promise<T>) =>
    answer(async () => {
      if (connection === null || scope === null) throw substratError('forbidden', `a ${request.role} call names no scope, so its connector reaches none`);
      return fn(connection.id, connection.tenantId, scope.scopeId, scope.eventId);
    });
  return {
    invoke: (operation, input) => inScope((c, t, s) => {
        call.begins?.();
        return host.connectorInvokeLocal(c as never, t as never, s as never, String(operation), input);
      }),
    upload: (upload) => inScope((c, t, s) => {
        call.begins?.();
        return host.connectorAttachmentUploadLocal(c as never, t as never, s as never, upload);
      }),
    open: (attachmentId) =>
      inScope(async (c, t, s, event) => {
        const opened = await host.connectorAttachmentOpenLocal(c as never, t as never, s as never, String(attachmentId), event);
        return opened && { record: attachmentRecord.parse(opened.record), body: opened.body, contentType: opened.contentType };
      }),
    // These four and no other option of a `fetch`: the code never steers how the platform's own request is made.
    send: ({ url, init }) =>
      answer(() =>
        call.fetch(String(url), {
          ...(init.method === undefined ? {} : { method: init.method }),
          ...(init.headers === undefined ? {} : { headers: appHeaders(init.headers) }),
          ...(init.body === undefined ? {} : { body: init.body }),
          ...(init.redirect === undefined ? {} : { redirect: init.redirect }),
          signal: call.signal,
        } as ConnectorRequestInit),
      ),
  };
}

/**
 * `fetchImpl`, ended when nothing has answered in `ms`. Not the kernel's `deadlineFetch`, whose guarded response
 * is an object of this isolate that RPC does not carry; a body still being read ends with the call, and the
 * connector's own side bounds its silence.
 */
function answeredWithin(fetchImpl: FetchLike, ms: number): FetchLike {
  return async (input, init) => {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms);
    try {
      return await fetchImpl(input, { ...init, signal: AbortSignal.any([init!.signal as AbortSignal, late.signal]) } as ConnectorRequestInit);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The two connector routes' run over the code's isolate, for `mountPlatformSurface`'s `connectorCalls`. */
export function facetConnectorCalls(deps: ConnectorFacetDeps): ConnectorCallRun {
  return async (raw, { host, allowed }) => {
    const read = readConnectorCall(raw, allowed);
    if ('refused' in read) return read.refused;
    const { request } = read;
    const ended = new AbortController();
    let open = true;
    let begun = false;
    try {
      const recorded = 'connection' in request ? request.connection.recorded : undefined;
      const network: FetchLike = recorded
        ? async () => {
            throw substratError('forbidden', 'this connection is answered from a recording, so nothing of it is sent');
          }
        : answeredWithin(deps.fetch ?? globalFetch, deps.timeoutMs ?? 30_000);
      const target = deps.target(
        connectorFacetTargetOf(request, host, {
          open: () => open,
          signal: ended.signal,
          fetch: network,
          begins: () => (begun = true),
        }),
      );
      const isolate = deps.isolateFor('connection' in request ? { tenantId: request.connection.tenantId as TenantId, connectionId: request.connection.id } : null);
      const answer = await isolate.call(target, request);
      // "Nothing landed" is the platform's leave to run the sweep again elsewhere: never on the code's word alone.
      if (begun && typeof answer === 'object' && answer !== null && 'nothingLanded' in answer) {
        const { nothingLanded: _, ...rest } = answer;
        return rest;
      }
      return answer;
    } finally {
      open = false;
      ended.abort();
    }
  };
}

/** `declareConnectorEvents` from the connectors as data: the events the script routes to each, run nowhere here. */
export function declareConnectorRouting(host: Pick<ScopeHost, 'registerConnector'>, connectors: readonly PlatformHostConnector[]): void {
  for (const { provider, events } of connectors) {
    for (const eventType of events) {
      host.registerConnector(
        `${provider}:${eventType}`,
        eventType,
        async () => {
          throw new Error(`${provider}: this host registered the connector for routing only — the platform dispatches it`);
        },
        { provider },
      );
    }
  }
}
