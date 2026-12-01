import type { AttachmentRecord } from '@substrat-run/contracts';
import { settleConnectionUse, type ConnectionContext, type ConnectorUploadInput, type FetchLike, type OpenedAttachmentStream } from '@substrat-run/kernel';
import { acquireToken, microsoft365Secret, type Microsoft365Secret } from './credential.js';
import type { GraphClient } from './graph.js';

export const MICROSOFT365_PROVIDER = 'microsoft365';

/**
 * What the Microsoft 365 connector is handed: one connection's worth of the platform per call, and
 * nothing that reaches past it (#3377). No `ScopeHost`, no `HostAdmin`, no tenant to choose. The
 * platform builds these (`@substrat-run/control-plane-api`'s first-party connection doors); the
 * connector only names their shape, from types that exist at its peer floor.
 */

/** A connection's use, as the platform records it (`settleConnectionUse`). */
export type Microsoft365Use = ReturnType<typeof settleConnectionUse>;

/**
 * An opened connection, top-level (a bind, a sweep, a send): the credential, a `fetch` bounded and
 * recorded as this connection's uses as it is made, this connection's state, and doors into its
 * scopes as the connection.
 *
 * Beside the recorded `fetch`, the same egress bounded and NOT recorded, and the recorder: a sign-in
 * may take two requests mid-rotation (the current certificate, then its successor), and only the
 * attempt that decided the answer is one use of the connection.
 */
export interface Microsoft365Opened extends ConnectionContext {
  readonly unrecordedFetch: FetchLike;
  recordUse(use: Microsoft365Use): Promise<void>;
  scope(scopeId: string): Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;
  attachments(scopeId: string): Promise<{ upload(input: ConnectorUploadInput): Promise<AttachmentRecord> }>;
}

/**
 * A call that starts from a connection id (a sweep): its state, which reads without opening anything,
 * and an opener that takes where a binding says the connection lives. The platform opens it there only
 * if it IS `connectionId`, so a connection revoked and replaced under the same key is refused.
 */
export interface Microsoft365ConnectionDoor {
  readonly connectionId: string;
  readonly state: ConnectionContext['state'];
  /**
   * `scopeId`: the scope the binding is for, so a platform that lets a named environment's scope own
   * its connection (#3530 step 6) can open that scope's own. The tenant's opens as before.
   */
  open(at: { tenantId: string; vertical: string; scopeId?: string }): Promise<Microsoft365Opened>;
}

/**
 * A bind: this connection's state, whether it holds a key in one of its scopes (read off the tuples
 * the landing invoke is gated on), and the folder lookup in Graph. The lookup is the call contract's
 * `bind` role (#3377): the platform opens the connection and calls `runMicrosoft365Call`, which
 * answers the folder resolved (`resolveMicrosoft365Folder`), so the bind is never handed the
 * opened connection.
 */
export interface Microsoft365BindDoor {
  readonly state: ConnectionContext['state'];
  holds(target: { tenantId: string; scopeId: string; permission: string }): Promise<boolean>;
  /** The folder at this drive path in the connection's site, resolved: a `bind` call. */
  folder(path: string): Promise<{ folder: string; driveId: string; folderItemId: string }>;
}

/**
 * A files delivery (`microsoft365.files-requested`): the connection the drain opened, its `fetch`
 * (bounded by the delivery's timeout and recorded), this connection's state, the scope the event
 * came from, and that event's attachments as streams.
 */
export interface Microsoft365Delivery extends ConnectionContext {
  readonly scopeId: string;
  openAttachmentStream(attachmentId: string): Promise<OpenedAttachmentStream | null>;
}


export interface Microsoft365Options {
  /**
   * The egress for a call no connection is recorded against: a credential not stored yet, and a
   * certificate successor's check, whose expected "not uploaded yet" is no failure of the connection.
   * An opened connection's calls go through its own `fetch` instead.
   */
  fetch: FetchLike;
  /** Overrides for a test deployment pointed at a stub. Unset = the real hosts. */
  loginBase?: string;
  graphBase?: string;
  now?: () => Date;
}

export const nowOf = (o: Pick<Microsoft365Options, 'now'>) => (o.now ? o.now() : new Date());
export const loginOf = (o: Microsoft365Options) => (o.loginBase ? { loginBase: o.loginBase } : {});

export function graph(fetchImpl: FetchLike, accessToken: string, options: Microsoft365Options): GraphClient {
  return { fetch: fetchImpl, accessToken, ...(options.graphBase ? { graphBase: options.graphBase } : {}) };
}

/**
 * The opened connection's parsed secret and its egress, recorded: every call of `fetch` as it is
 * made, and a sign-in's only once, by the attempt that decided it (`signInFetch`).
 */
export function recordedMicrosoft365(conn: Pick<Microsoft365Opened, 'connection' | 'secret' | 'fetch' | 'unrecordedFetch' | 'recordUse'>) {
  const secret = microsoft365Secret.parse(conn.secret);
  type Settled = Parameters<typeof settleConnectionUse>[2];
  /** A fetch for one sign-in: every attempt is held, and `record` writes only the last. */
  const signInFetch = () => {
    let last: [number, Settled] | undefined;
    const fetch: FetchLike = async (input, init) => {
      const started = Date.now();
      try {
        const res = await conn.unrecordedFetch(input, init);
        last = [Date.now() - started, { response: res }];
        return res;
      } catch (err) {
        last = [Date.now() - started, { error: err }];
        throw err;
      }
    };
    return {
      fetch,
      record: async () => {
        if (last) await conn.recordUse(settleConnectionUse(MICROSOFT365_PROVIDER, ...last));
      },
    };
  };
  return { id: conn.connection.id, secret, fetch: conn.fetch, signInFetch };
}

export type OpenedMicrosoft365 = ReturnType<typeof recordedMicrosoft365>;

/**
 * Sign in as the connection and hand back a Graph client on its recorded egress. One sign-in is
 * one use: mid-rotation it may take two requests (the current certificate, then its successor),
 * and only the attempt that decided the answer is recorded.
 */
export async function signedInGraph(conn: OpenedMicrosoft365, options: Microsoft365Options): Promise<GraphClient> {
  const signIn = conn.signInFetch();
  const token = await acquireToken(signIn.fetch, conn.secret, { now: nowOf(options), ...loginOf(options) }).finally(
    signIn.record,
  );
  if (!token.ok) throw new Error(`Microsoft 365 sign-in failed: ${token.error}`);
  return graph(conn.fetch, token.accessToken, options);
}

/** Sign in with a fetch the caller already bound to a connection (a dispatch's `conn.fetch`). */
export async function signedInGraphWith(
  fetchImpl: FetchLike,
  secret: Microsoft365Secret,
  options: Microsoft365Options,
): Promise<GraphClient> {
  const token = await acquireToken(fetchImpl, secret, { now: nowOf(options), ...loginOf(options) });
  if (!token.ok) throw new Error(`Microsoft 365 sign-in failed: ${token.error}`);
  return graph(fetchImpl, token.accessToken, options);
}
