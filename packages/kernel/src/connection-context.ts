/**
 * The capability a vertical-defined connector is handed (docs/architecture/vertical-connectors.md
 * §5.2): one connection's worth of the platform, and nothing that reaches past it. There is no
 * tenant argument, no scope host and no admin. `vertical-host` implements it; the kernel only
 * names the shape, so a connector package depends on the kernel and not on the host.
 */
import { connectorPersonWait } from '@substrat-run/contracts';
import type {
  AttachmentRecord,
  ConnectionId,
  ConnectorPersonWait,
  ConnectionUseOutcomeWire,
  ScopeId,
  TenantId,
} from '@substrat-run/contracts';
import type { ConnectionUseOutcome } from './connector-calls.js';
import type { OpenedAttachment } from './attachment-bytes.js';
import type { FetchLike } from './connector-transport.js';
import type { AttachmentUploadInput } from './scope-host.js';

/** What a connector's `attachments.upload` takes: the scope's own upload input. */
export type ConnectorUploadInput = AttachmentUploadInput;

export interface ConnectionContext {
  readonly connection: {
    id: ConnectionId;
    provider: string;
    tenantId: TenantId;
    vertical: string;
    externalAccountRef: string | null;
    expiresAt: string | null;
  };
  /** The credential the tenant connected. This connection's, nothing else. */
  readonly secret: Readonly<Record<string, string>>;
  /**
   * Base64url of 32 random bytes, kept by the platform for this connection: what the connector seals a
   * session of its own with before it stores it. Present when the connector declares `sessionKey`. It is
   * the same in every call until a person replaces the credential, and then another.
   */
  readonly sessionKey?: string;
  /** Deadline-bound; every call is recorded as a use of this connection (health, §3.7). */
  readonly fetch: FetchLike;
  /** Key/value state kept for this connection (and, on a scoped call, this scope). */
  readonly state: {
    get(key: string): Promise<unknown | undefined>;
    /** `null` deletes. */
    put(key: string, value: unknown | null): Promise<void>;
    list(prefix?: string): Promise<{ key: string; value: unknown }[]>;
  };
}

export interface ScopedConnectionContext extends ConnectionContext {
  readonly scope: {
    tenantId: TenantId;
    scopeId: ScopeId;
    operation: string | null;
    options: Record<string, unknown>;
  };
  /** Invoke the binding's landing operation as the connection principal. */
  land<O = unknown>(input: unknown): Promise<O>;
  /** Invoke any operation as the connection principal; its grants decide. */
  invoke<O = unknown>(operation: string, input?: unknown): Promise<O>;
  readonly attachments: {
    upload(input: ConnectorUploadInput): Promise<AttachmentRecord>;
    open(attachmentId: string): Promise<OpenedAttachment | null>;
  };
}

/** One binding as a connection-level sweep sees it (#3376): where it lands, and its options. */
export interface ConnectionSweepBinding {
  readonly scopeId: ScopeId;
  /** The binding's landing operation; the platform invokes it with what the sweep answers for this scope. */
  readonly operation: string;
  readonly options: Record<string, unknown>;
}

/**
 * What a connector's connection-level sweep is handed (#3376): the connection, its state, and every
 * binding the platform sweeps in this call. No scope door: the connector answers what each scope
 * should land ({@link ConnectionSweepOutput}), and the platform lands it in that scope's own
 * deployment, as the connection principal, through the binding's operation.
 */
export interface ConnectionSweepContext extends ConnectionContext {
  readonly bindings: readonly ConnectionSweepBinding[];
}

/** What a connection-level sweep answers for one bound scope. */
export interface ConnectionSweepScopeOutput {
  scopeId: string;
  /** Inputs for the binding's operation, landed in order. A landing must be safe to repeat: a scope that failed is read again. */
  land: unknown[];
  /** Connection-state writes (`null` deletes) applied only once every one of this scope's inputs landed: its cursor. */
  state?: Record<string, unknown>;
}

/** A connection-level sweep's answer. `ctx.state.put` writes apply whenever the sweep resolves. */
export interface ConnectionSweepOutput {
  scopes: ConnectionSweepScopeOutput[];
  /** More is waiting at the provider; the next tick reads it. */
  more?: boolean;
}

/**
 * Thrown by a connector to fail terminally: an intent settles `failed`, a probe answers
 * `refused: true`. Any other throw is retried by whoever called it.
 */
export class ConnectorRefusal extends Error {
  readonly refused = true;
  constructor(message: string) {
    super(message);
    this.name = 'ConnectorRefusal';
  }
}

/**
 * Thrown by a connector's sweep when only a person can make it work again: a sign-in that ended, an
 * approval, something on the account. The platform stops the scheduled sweep of the connection and says on
 * it what is waited for and since when, until a new credential is stored, a connection test or a sync works,
 * or its own look once a day finds it working. It takes a code and no text: nothing the provider said is kept.
 *
 * Throw it again on every sweep while it lasts. A sweep that returns normally says the connection works.
 */
export class ConnectorWaitsForPerson extends Error {
  readonly waitsForPerson: ConnectorPersonWait;
  constructor(code: ConnectorPersonWait) {
    super(`the connection waits for a person (${connectorPersonWait.parse(code)})`);
    this.name = 'ConnectorWaitsForPerson';
    this.waitsForPerson = code;
  }
}

/** The code a throw waits for a person with, whichever copy of the kernel threw it; undefined for any other throw. */
export function connectorPersonWaitOf(e: unknown): ConnectorPersonWait | undefined {
  return connectorPersonWait.safeParse((e as { waitsForPerson?: unknown } | null)?.waitsForPerson).data;
}

/**
 * A `ConnectorRefusal`, or a plain object marked `refused: true` — a refusal thrown in another
 * realm (a connector package bundled with its own copy of the kernel) fails `instanceof`.
 */
export function isConnectorRefusal(e: unknown): e is { refused: true; message?: string } {
  return e instanceof ConnectorRefusal || (typeof e === 'object' && e !== null && (e as { refused?: unknown }).refused === true);
}

// The wire schema in contracts and the kernel's own type describe one value: a recorded use read
// off a connector's answer is handed to `recordConnectionUse` as is. Fails to compile on drift.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
type _ConnectionUseOutcomeAgrees = Assert<Same<ConnectionUseOutcome, ConnectionUseOutcomeWire>>;
