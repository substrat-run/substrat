import {
  CONNECTION_BINDING_APPLIED,
  CONNECTION_BINDING_REFUSED,
  CONNECTION_BIND_KIND,
  CONNECTION_REVOKED,
  CONNECTION_REVOKE_KIND,
  CONNECTION_REVOKE_REFUSED,
  CONNECTION_UNBIND_KIND,
  CONNECT_LINK_REVOKED,
  CONNECT_LINK_REVOKE_KIND,
  CONNECT_LINK_REVOKE_REFUSED,
  MAIL_IN_ADDRESS_APPLIED,
  MAIL_IN_ADDRESS_KIND,
  MAIL_IN_ADDRESS_REFUSED,
  PLATFORM_REQUEST_ENTITY_TYPE,
  codeForRefusalStatus,
  connectLinkRevokeIntent,
  connectionBindIntent,
  connectionRevokeIntent,
  connectionUnbindIntent,
  mailInAddressIntent,
  principalId,
  type ConnectLinkRevokeRelayRequest,
  type ConnectLinkRevokeRelayResult,
  type ConnectionBindRequest,
  type ConnectionBindResult,
  type ConnectionRevokeRequest,
  type ConnectionRevokeResult,
  type ConnectionUnbindRequest,
  type ConnectionUnbindResult,
  type MailInAddressIntent,
  type PlatformRequest,
  type PlatformRequestFailure,
  type PrincipalId,
  type RelayWriteOutcomeEvent,
  type ScopeId,
  type TenantId,
  type z,
  type EntityRef,
} from '@substrat-run/contracts';
import { attributeFailure } from './failure-attribution.js';
import { deliveryPathOf, type PlatformRequestContext, type PlatformRequestHandler, type PlatformRequestOutcome } from './platform-drain.js';

/**
 * The drain's handlers for the relay writes a vertical asks for by writing (K-58 step 6, #3374
 * decision (d)(1)): `connection-bind`, `connection-unbind`, `connect-link-revoke`, `mail-in-address`; and
 * `connection-revoke` (#4828), a scope ending its own connection.
 *
 * Each runs the core its synchronous relay runs, with two inputs the relay took on the caller's word
 * now read from where they cannot be forged:
 *
 * - **The scope** is the one the drain read the row from (`ctx.tenantId`, `ctx.scopeId`). The relay
 *   needed a caller the egress hop proved; a row in the scope's own journal is the stronger proof, so
 *   each core is handed a proven caller.
 * - **The principal** is the kernel's stamp on the row (`requestedBy`), the actor of the operation
 *   whose check passed. A bind, an unbind, a connection's revoke and a mail-in act record a person
 *   (`boundBy`, `revokedBy`, `createdBy`),
 *   so they are refused for a requester who is not one: a schedule or a consumer. A link's revoke only
 *   takes something away and records nobody, so any requester may ask for it.
 *
 * A preview or a fork never reaches these: the drain settles a non-primary scope's intents inert first.
 *
 * **What is journaled.** Never a credential, and never the mail-in address: the address is a
 * capability into the scope, so the row's `result` and the outcome event say whether the scope holds
 * one, and the address is read when a screen shows it (the proven-caller read, `action: 'get'`). A
 * refusal's full text stays in `last_error`; the event carries the code and the status only.
 *
 * **Retries.** A relay's refusal (any 4xx, or 501 for a provider with no binder) is final and writes
 * the `…-refused` event. Anything else (a 5xx, a deployment that could not be reached, a throw with no
 * status) is retried with a doubling wait from 30 s, capped at 30 minutes, and deferred between, so a
 * kick after every operation does not burn attempts. At {@link MAX_RELAY_INTENT_ATTEMPTS} the handler
 * gives up itself and writes the refused event with `gaveUp: true`, rather than leaving the give-up to
 * the drain's generic ceiling, which writes none.
 *
 * **At least once.** A write whose settle is lost runs again on the next pass. Bind, unbind, a
 * connection's revoke, a link's revoke and a mail-in request are idempotent. A connection's revoke
 * writes `connection.revoked` only once the relay read the connection revoked, its credential deleted;
 * anything short of that is `connection.revoke-refused`, never a revoked. A rotation is made idempotent by the address's own time:
 * a scope whose live address is no older than the request has been rotated since it asked, so a
 * repeat does not rotate again.
 */

/** Attempts before a write that keeps failing transiently is given up. Well under the drain's ceiling. */
export const MAX_RELAY_INTENT_ATTEMPTS = 10;
/** The first retry's wait; doubled per attempt. */
export const RELAY_INTENT_RETRY_BASE_MS = 30_000;
/** The longest wait between attempts. */
export const RELAY_INTENT_RETRY_MAX_MS = 30 * 60_000;

/** The relay cores the handlers run, each for the drained scope. Wired by the control plane. */
export interface RelayWriteIntentDeps {
  /**
   * `relayConnectionBind`, with a proven caller; `relayConnectionEntityBind` when the intent names an
   * entity (#4857).
   */
  bind(input: Omit<ConnectionBindRequest, 'entity'> & { entity?: EntityRef }): Promise<ConnectionBindResult>;
  /** `relayConnectionUnbind`, with a proven caller. */
  unbind(input: ConnectionUnbindRequest): Promise<ConnectionUnbindResult>;
  /** `relayConnectionRevoke`, with a proven caller (#4828). */
  revoke(input: ConnectionRevokeRequest): Promise<ConnectionRevokeResult>;
  /** `relayConnectLinkRevoke`. */
  revokeLink(input: ConnectLinkRevokeRelayRequest): Promise<ConnectLinkRevokeRelayResult>;
  /**
   * The mail-in lifecycle on the tenant's address book: `requestMailInAddress`, `rotateMailInAddress`
   * or `revokeMailInAddress`. Answers the scope's address after the act, which the handler reads only
   * to say whether there is one.
   */
  mailIn(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    action: MailInAddressIntent['action'];
    createdBy: PrincipalId;
    allowlist?: string[];
  }): Promise<{ createdAt: string } | null>;
  /** The scope's live address now (`mailInAddressOf`), for a rotation's repeat. */
  currentMailIn(input: { tenantId: TenantId; scopeId: ScopeId }): Promise<{ createdAt: string } | null>;
  now?(): Date;
  maxAttempts?: number;
}

interface RetryState {
  retryAt: string;
}

/** What one kind needs from the shared machinery. */
interface RelayWriteSpec<P> {
  kind: string;
  schema: z.ZodType<P>;
  /** A person must have asked: the act records who. */
  needsPerson: boolean;
  /**
   * Run the write; answer what the row's `result` keeps and the applied event's own fields. An object,
   * so the drain's `deliveryPath` rides beside it (#3473).
   */
  run(
    ctx: PlatformRequestContext,
    payload: P,
    requester: PrincipalId | null,
    request: PlatformRequest,
  ): Promise<{ result: Record<string, unknown>; event: RelayWriteOutcomeEvent }>;
  /** The refused event for this payload. */
  refused(request: PlatformRequest, payload: P, why: Refusal): RelayWriteOutcomeEvent;
}

interface Refusal {
  attempts: number;
  code: string | null;
  status: number | null;
  gaveUp: boolean;
}

/** A relay's own refusal, read by shape: `ConnectionRelayError`, `ConnectUrlRelayError`, `MailInError`. */
function relayStatusOf(e: unknown): number | undefined {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === 'number' && Number.isInteger(status) ? status : undefined;
}

/** Final when the relay refused (a 4xx, or 501: no binder for the provider). Else retried. */
const isFinal = (status: number | undefined) => status !== undefined && ((status >= 400 && status < 500) || status === 501);

const entityOf = (request: PlatformRequest) => ({ entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id });

/** A relay's error class is ours, whatever its status: attributed as the platform's, never a provider's. */
function failureOf(e: unknown, status: number | undefined): PlatformRequestFailure {
  if (status === undefined) return attributeFailure(e);
  const declared = (e as { code?: unknown }).code;
  const code = typeof declared === 'string' ? declared : (codeForRefusalStatus(status) ?? null);
  return { origin: 'platform', code: code as PlatformRequestFailure['code'], permission: null };
}

function retryAtOf(request: PlatformRequest): number | null {
  const at = (request.result as Partial<RetryState> | null | undefined)?.retryAt;
  if (typeof at !== 'string') return null;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
}

function relayWriteHandler<P>(spec: RelayWriteSpec<P>, deps: Pick<RelayWriteIntentDeps, 'now' | 'maxAttempts'>): PlatformRequestHandler {
  const now = deps.now ?? (() => new Date());
  const maxAttempts = deps.maxAttempts ?? MAX_RELAY_INTENT_ATTEMPTS;
  return async (ctx, request): Promise<PlatformRequestOutcome> => {
    const parsed = spec.schema.safeParse(request.payload);
    if (!parsed.success) {
      // Only a row written past the kernel's helper gets here, and it names nothing an event could.
      return {
        status: 'failed',
        error: `the ${spec.kind} request does not parse`,
        failure: { origin: 'platform', code: 'validation_failed', permission: null },
      };
    }
    const payload = parsed.data;
    const attempts = request.attempts + 1;
    const refuse = (error: string, failure: PlatformRequestFailure, why: Omit<Refusal, 'attempts'>): PlatformRequestOutcome => ({
      status: 'failed',
      error,
      failure,
      event: spec.refused(request, payload, { attempts, ...why }),
    });

    const person = principalId.safeParse(request.requestedBy);
    if (spec.needsPerson && !person.success) {
      return refuse(
        `a ${spec.kind} request records who asked, so it is asked for by a person, not by ${JSON.stringify(request.requestedBy)}`,
        { origin: 'platform', code: 'forbidden', permission: null },
        { code: 'forbidden', status: 403, gaveUp: false },
      );
    }

    const retryAt = retryAtOf(request);
    if (retryAt !== null && now().getTime() < retryAt) return { status: 'deferred' };

    try {
      const { result, event } = await spec.run(ctx, payload, person.success ? person.data : null, request);
      // #3473: the drain's own trigger while the app runs broker-live, as a connector delivery records it.
      return { status: 'done', result: { ...result, ...deliveryPathOf(ctx) }, event };
    } catch (e) {
      const status = relayStatusOf(e);
      const failure = failureOf(e, status);
      const error = e instanceof Error ? e.message : String(e);
      if (isFinal(status)) return refuse(error, failure, { code: failure.code, status: status ?? null, gaveUp: false });
      if (attempts >= maxAttempts) {
        return refuse(`gave up after ${attempts} attempts — last error: ${error}`, failure, {
          code: failure.code,
          status: status ?? null,
          gaveUp: true,
        });
      }
      const backoff = Math.min(RELAY_INTENT_RETRY_BASE_MS * 2 ** (attempts - 1), RELAY_INTENT_RETRY_MAX_MS);
      const retry: RetryState = { retryAt: new Date(now().getTime() + backoff).toISOString() };
      return { status: 'pending', result: retry, error, failure };
    }
  };
}

const applied = { code: null, status: null, gaveUp: false } as const;

/**
 * The five handlers, keyed by kind, for the control plane's drain. Every outcome that ends a request
 * writes its event into the scope; see the module note for what is journaled and what is retried.
 */
export function relayWriteIntentHandlers(deps: RelayWriteIntentDeps): Record<string, PlatformRequestHandler> {
  return {
    [CONNECTION_BIND_KIND]: relayWriteHandler(
      {
        kind: CONNECTION_BIND_KIND,
        schema: connectionBindIntent,
        needsPerson: true,
        run: async (ctx, p, person, request) => {
          const bound = await deps.bind({
            tenantId: ctx.tenantId,
            scopeId: ctx.scopeId,
            connectionId: p.connectionId,
            ...(p.options ? { options: p.options } : {}),
            ...(p.entity ? { entity: p.entity } : {}),
            boundBy: person!,
          });
          return {
            result: bound,
            event: {
              type: CONNECTION_BINDING_APPLIED,
              entity: entityOf(request),
              payload: { request: request.id, attempts: request.attempts + 1, ...applied, connectionId: p.connectionId, action: 'bind' },
            },
          };
        },
        refused: (request, p, why) => ({
          type: CONNECTION_BINDING_REFUSED,
          entity: entityOf(request),
          payload: { request: request.id, ...why, connectionId: p.connectionId, action: 'bind' },
        }),
      },
      deps,
    ),
    [CONNECTION_UNBIND_KIND]: relayWriteHandler(
      {
        kind: CONNECTION_UNBIND_KIND,
        schema: connectionUnbindIntent,
        needsPerson: true,
        run: async (ctx, p, person, request) => {
          const unbound = await deps.unbind({ tenantId: ctx.tenantId, scopeId: ctx.scopeId, connectionId: p.connectionId, unboundBy: person! });
          return {
            result: unbound,
            event: {
              type: CONNECTION_BINDING_APPLIED,
              entity: entityOf(request),
              payload: { request: request.id, attempts: request.attempts + 1, ...applied, connectionId: p.connectionId, action: 'unbind' },
            },
          };
        },
        refused: (request, p, why) => ({
          type: CONNECTION_BINDING_REFUSED,
          entity: entityOf(request),
          payload: { request: request.id, ...why, connectionId: p.connectionId, action: 'unbind' },
        }),
      },
      deps,
    ),
    [CONNECTION_REVOKE_KIND]: relayWriteHandler(
      {
        kind: CONNECTION_REVOKE_KIND,
        schema: connectionRevokeIntent,
        needsPerson: true,
        run: async (ctx, p, person, request) => {
          const done = await deps.revoke({ tenantId: ctx.tenantId, scopeId: ctx.scopeId, connectionId: p.connectionId, revokedBy: person! });
          return {
            result: { connectionId: done.connectionId, revoked: done.revoked },
            event: {
              type: CONNECTION_REVOKED,
              entity: entityOf(request),
              payload: { request: request.id, attempts: request.attempts + 1, ...applied, connectionId: p.connectionId },
            },
          };
        },
        refused: (request, p, why) => ({
          type: CONNECTION_REVOKE_REFUSED,
          entity: entityOf(request),
          payload: { request: request.id, ...why, connectionId: p.connectionId },
        }),
      },
      deps,
    ),
    [CONNECT_LINK_REVOKE_KIND]: relayWriteHandler(
      {
        kind: CONNECT_LINK_REVOKE_KIND,
        schema: connectLinkRevokeIntent,
        needsPerson: false,
        run: async (ctx, p, _person, request) => {
          const { link } = await deps.revokeLink({ tenantId: ctx.tenantId, scopeId: ctx.scopeId, linkId: p.linkId });
          return {
            // The link's view: its status and times, never a URL (a revoke has none to give).
            result: { linkId: link.id, status: link.status },
            event: {
              type: CONNECT_LINK_REVOKED,
              entity: entityOf(request),
              payload: { request: request.id, attempts: request.attempts + 1, ...applied, linkId: p.linkId, linkStatus: link.status },
            },
          };
        },
        refused: (request, p, why) => ({
          type: CONNECT_LINK_REVOKE_REFUSED,
          entity: entityOf(request),
          payload: { request: request.id, ...why, linkId: p.linkId, linkStatus: null },
        }),
      },
      deps,
    ),
    [MAIL_IN_ADDRESS_KIND]: relayWriteHandler(
      {
        kind: MAIL_IN_ADDRESS_KIND,
        schema: mailInAddressIntent,
        needsPerson: true,
        run: async (ctx, p, person, request) => {
          const key = { tenantId: ctx.tenantId, scopeId: ctx.scopeId };
          let active: boolean;
          // A rotation's repeat (its first settle lost): an address no older than the request was
          // made since the scope asked, so the scope already has what it asked for.
          const current = p.action === 'rotate' ? await deps.currentMailIn(key) : null;
          if (current && current.createdAt >= request.requestedAt) {
            active = true;
          } else {
            const address = await deps.mailIn({
              ...key,
              action: p.action,
              createdBy: person!,
              ...(p.allowlist ? { allowlist: p.allowlist } : {}),
            });
            // Read for whether there is one, and dropped: the address never reaches the journal.
            active = address !== null;
          }
          return {
            result: { action: p.action, active },
            event: {
              type: MAIL_IN_ADDRESS_APPLIED,
              entity: entityOf(request),
              payload: { request: request.id, attempts: request.attempts + 1, ...applied, action: p.action, active },
            },
          };
        },
        refused: (request, p, why) => ({
          type: MAIL_IN_ADDRESS_REFUSED,
          entity: entityOf(request),
          payload: { request: request.id, ...why, action: p.action, active: null },
        }),
      },
      deps,
    ),
  };
}
