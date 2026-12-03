/**
 * The connector driven on a host, through the platform's own adapter (#3377): every function here
 * builds what the connector is handed the way the control plane builds it
 * (`apps/control-plane/src/connectors.ts`, from `@substrat-run/control-plane-api`'s first-party
 * connection doors), so a suite exercises the connector and the wiring together, under the call
 * shapes it was written against. The connector itself is never handed the host.
 */
import { connectorSendResult, instant, platformActorId, type ConnectionId } from '@substrat-run/contracts';
import {
  connectionBindingDoor,
  connectionStateOf,
  deliveryConnectionOf,
  environmentOwnableConnectionDoor,
  openFirstPartyConnection,
  sweepFirstPartyScopeThrough,
  sweepFirstPartyScopes,
  type FirstPartyScopeSweepIo,
} from '@substrat-run/control-plane-api';
import type { ConnectionBinder, ConnectorContext, ConnectorHandler, ConnectorOptions, MailSender, ScopeHost } from '@substrat-run/kernel';
import type { DomainEvent } from '@substrat-run/contracts';
import {
  MAIL_VERIFIED_PREFIX,
  MICROSOFT365_PROVIDER,
  SYNC_TIMEOUT_MS,
  bindMicrosoft365Scope as bindOn,
  listMicrosoft365Bindings as listOn,
  microsoft365CallConfig,
  microsoft365Certificate as certificateOf,
  microsoft365CredentialSummary as summaryOf,
  microsoft365FilesConnector as filesOn,
  MICROSOFT365_FILES_EVENT,
  MICROSOFT365_FILES_RETRY,
  microsoft365FilesRequestOf,
  microsoft365Mail,
  runMicrosoft365Call,
  microsoft365BoundScopes,
  microsoft365ScopeBinding,
  unbindMicrosoft365Scope as unbindOn,
  type Microsoft365Binding,
  type Microsoft365Options,
  type Microsoft365SweepResult,
  type Microsoft365SyncResult,
} from '../src/index.js';

/** A connection as the directory row names it. */
interface Row {
  id: string;
  tenantId: string;
  vertical: string;
  /** A scope's own connection (#3530 step 6, a named environment's); absent or null is the tenant's. */
  ownerScopeId?: string | null;
}

/** The live connection a row names, opened as the control plane opens it: refused if it is not that one. */
const open = (host: ScopeHost, row: Row, options: Pick<Microsoft365Options, 'fetch'>, timeoutMs = 15_000) =>
  openFirstPartyConnection(
    host,
    { tenantId: row.tenantId, vertical: row.vertical, provider: MICROSOFT365_PROVIDER, connectionId: row.id, ownerScopeId: row.ownerScopeId ?? null },
    { fetch: options.fetch, timeoutMs },
  );

/**
 * **Test connection**, as the control plane's in-process probe makes it: a contract call carrying the
 * connection's mail-verified rows, whose uses are recorded against the connection once it answers.
 */
export async function probeMicrosoft365Connection(host: ScopeHost, row: Row, options: Microsoft365Options) {
  const opened = await open(host, row, options);
  const id = opened.connection.id;
  const state = (await host.admin.listConnectorState(id, MAIL_VERIFIED_PREFIX)).filter((r) => r.value !== null).map(({ key, value }) => ({ key, value }));
  const response = await runMicrosoft365Call(
    {
      role: 'probe',
      provider: MICROSOFT365_PROVIDER,
      connection: {
        ...opened.connection,
        // A stub host's row may carry none; a real one answers null.
        expiresAt: opened.connection.expiresAt ? instant.parse(opened.connection.expiresAt) : null,
        secret: opened.secret,
      },
      state,
      config: microsoft365CallConfig(options),
    },
    { fetch: options.fetch, options: { ...(options.now ? { now: options.now } : {}) }, rethrow: true },
  );
  for (const use of response.uses) await host.admin.recordConnectionUse(id, use);
  if (!response.ok) throw new Error(response.error);
  return response.result as Awaited<ReturnType<typeof import('../src/index.js')['probeMicrosoft365Connection']>>;
}

export async function microsoft365CredentialSummary(host: ScopeHost, row: Row) {
  const conn = await open(host, row, { fetch: async () => Promise.reject(new Error('a credential read calls nobody')) });
  return summaryOf(conn.secret, conn.state);
}

export async function microsoft365Certificate(host: ScopeHost, row: Row) {
  return certificateOf((await open(host, row, { fetch: async () => Promise.reject(new Error('a certificate read calls nobody')) })).secret);
}

/**
 * The kernel's `MailSender`, as the control plane builds it (`placedSend` in
 * `apps/control-plane/src/connector-scripts.ts`): the senders read off the opened credential, and a
 * send made as a `send` call over the contract (#3377) on the opened connection, the attachments named
 * in the call and their bytes, the connection's state and the use recorder handed beside it, its
 * egress unrecorded so each use is recorded as it settles, and what the connector threw rethrown.
 */
export function microsoft365MailSender(options: Microsoft365Options): MailSender {
  const mail = microsoft365Mail();
  return {
    senders: async (host, row) => mail.senders((await open(host, row, options)).secret),
    send: async (host, row, message) => {
      const conn = await open(host, row, options);
      const { attachments, ...rest } = message;
      const config = microsoft365CallConfig(options);
      const response = await runMicrosoft365Call(
        {
          role: 'send',
          provider: MICROSOFT365_PROVIDER,
          connection: {
            ...conn.connection,
            expiresAt: conn.connection.expiresAt ? instant.parse(conn.connection.expiresAt) : null,
            secret: conn.secret as Record<string, string>,
          },
          message: { ...rest, attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.content.byteLength })) },
          state: [],
          ...(Object.keys(config).length > 0 ? { config } : {}),
        },
        {
          fetch: conn.unrecordedFetch,
          // Only a test's clock is handed beside the call.
          options: { ...(options.now ? { now: options.now } : {}) },
          state: conn.state,
          mailAttachments: attachments.map((a) => a.content),
          recordUse: conn.recordUse,
          rethrow: true,
        },
      );
      for (const use of response.uses) await host.admin.recordConnectionUse(conn.connection.id, use);
      if (!response.ok) throw new Error(response.error);
      return connectorSendResult.parse(response.result);
    },
  };
}

/**
 * Bind as the control plane binds (`placedBind` in `apps/control-plane/src/connector-scripts.ts`): the
 * binding door's checks, then the folder resolved by a `bind` call over the contract on the opened
 * connection, its egress unrecorded and each use recorded as it settles.
 */
export function bindMicrosoft365Scope(
  host: ScopeHost,
  input: Parameters<typeof bindOn>[1] & { connectionId: ConnectionId; ownerScopeId?: string | null },
  options: Microsoft365Options,
) {
  const folder = async (path: string) => {
    const conn = await open(host, { id: input.connectionId, ...input }, options);
    const response = await runMicrosoft365Call(
      {
        role: 'bind',
        provider: MICROSOFT365_PROVIDER,
        connection: {
          id: conn.connection.id,
          tenantId: conn.connection.tenantId,
          vertical: conn.connection.vertical,
          provider: MICROSOFT365_PROVIDER,
          externalAccountRef: null,
          expiresAt: conn.connection.expiresAt === null ? null : instant.parse(conn.connection.expiresAt),
          secret: conn.secret as Record<string, string>,
        },
        scopeId: input.scopeId,
        options: { folder: path },
        // The provider hosts ride in the call (#3377), as the control plane's `placedBind` sends them.
        ...(Object.keys(microsoft365CallConfig(options)).length > 0 ? { config: microsoft365CallConfig(options) } : {}),
      },
      {
        fetch: conn.unrecordedFetch,
        // Only a test's clock is handed beside the call.
        ...(options.now ? { options: { now: options.now } } : {}),
        recordUse: conn.recordUse,
        rethrow: true,
      },
    );
    if (!response.ok) throw new Error(response.error);
    return (response.result as { options: { folder: string; driveId: string; folderItemId: string } }).options;
  };
  return bindOn({ ...connectionBindingDoor(host, input.connectionId), folder }, input, options);
}

export const listMicrosoft365Bindings = (host: ScopeHost, id: ConnectionId) => listOn(connectionBindingDoor(host, id).state);
export const unbindMicrosoft365Scope = (host: ScopeHost, id: ConnectionId, scopeId: string) => unbindOn(connectionBindingDoor(host, id).state, scopeId);

/**
 * Bind as the control plane's landing binder does (`connectionBindersFor`), which the binding relay
 * hands a scope's own connection: a scope's own (#3530 step 6, an environment's) binds that scope alone.
 */
export function microsoft365Binder(options: Microsoft365Options): ConnectionBinder {
  return {
    list: (host, row) => listOn(connectionBindingDoor(host, row.id).state) as never,
    bind: async (host, row, target) => {
      const folder = typeof target.folder === 'string' ? target.folder : undefined;
      if (!folder) throw new Error('a Microsoft 365 binding names the channel folder');
      if (row.ownerScopeId && row.ownerScopeId !== target.scopeId) {
        throw new Error(`connection ${row.id} is scope ${row.ownerScopeId}'s own, and binds that scope alone, not ${target.scopeId}`);
      }
      return bindMicrosoft365Scope(host, { ...target, folder, connectionId: row.id, ownerScopeId: row.ownerScopeId }, options) as never;
    },
    unbind: (host, row, scopeId) => unbindOn(connectionBindingDoor(host, row.id).state, scopeId),
  };
}

/** The reader of an owning scope's reach, as the control plane's sweep door reads it. */
const SWEEP_ACTOR = platformActorId.parse('01JZ00000000000000000000MS');

/**
 * The sweep's door, bounded as the control plane bounds a pass's requests: the tenant's connection as
 * before, or (#3530 step 6) the scope's own its binding names, while that scope may make effects.
 */
const sweepDoor = (host: ScopeHost, id: ConnectionId, options: Microsoft365Options) =>
  environmentOwnableConnectionDoor(host, id, MICROSOFT365_PROVIDER, { fetch: options.fetch, timeoutMs: SYNC_TIMEOUT_MS, actor: SWEEP_ACTOR });

/** A test's page and check budgets of one sync, handed beside the call as its clock is. */
type SyncOptions = Microsoft365Options & { maxPages?: number; maxVerify?: number };

/**
 * The sweeper the control plane builds (`sweepMicrosoft365` in `apps/control-plane/src/connectors.ts`):
 * one `sweep` call per bound scope, the hosts in its `config`, and the state, the scope's doors and the
 * use recorder handed beside it.
 */
const sweeper = (options: SyncOptions) => ({
  config: microsoft365CallConfig(options),
  serve: (request: Parameters<typeof runMicrosoft365Call>[0], io: FirstPartyScopeSweepIo) =>
    runMicrosoft365Call(request, {
      ...io,
      // Only a test's clock and budgets are handed beside the call.
      options: {
        ...(options.now ? { now: options.now } : {}),
        ...(options.maxPages ? { maxPages: options.maxPages } : {}),
        ...(options.maxVerify ? { maxVerify: options.maxVerify } : {}),
      },
    }),
});

/** One scope's sync, as one `sweep` call: what the call answered, or the throw it failed with. */
export async function syncMicrosoft365Scope(host: ScopeHost, id: ConnectionId, binding: Microsoft365Binding, options: SyncOptions): Promise<Microsoft365SyncResult> {
  const swept = await sweepFirstPartyScopeThrough(sweepDoor(host, id, options), MICROSOFT365_PROVIDER, binding.scopeId, {
    ...sweeper(options),
    binding: (state) => microsoft365ScopeBinding(state, binding.scopeId),
  });
  if (swept.outcome === 'not-bound') throw new Error(`scope ${binding.scopeId} is not bound`);
  if (swept.outcome === 'unopened') throw new Error(swept.error);
  if (!swept.response.ok) throw new Error(swept.response.error);
  return (swept.response.result as { sync: Microsoft365SyncResult }).sync;
}

export async function sweepMicrosoft365Files(host: ScopeHost, id: ConnectionId, options: Microsoft365Options): Promise<Microsoft365SweepResult> {
  const swept = await sweepFirstPartyScopes<{ sync: Microsoft365SyncResult }>(sweepDoor(host, id, options), MICROSOFT365_PROVIDER, {
    ...sweeper(options),
    scopes: microsoft365BoundScopes,
    binding: microsoft365ScopeBinding,
  });
  return { found: swept.found, synced: swept.results.map((r) => r.sync), failed: swept.failed };
}

/**
 * Register the write dispatch as the control plane runs it (`placedDispatch` in
 * `apps/control-plane/src/connector-scripts.ts`): the request judged before anything is opened, then a
 * `dispatch` call over the contract, handed the drain's recorded `fetch`, the connection's state live
 * and the event's attachments as streams.
 */
export function registerMicrosoft365FilesConnector(host: ScopeHost, options: Microsoft365Options & { id?: string; retry?: ConnectorOptions }): void {
  host.registerConnector(options.id ?? MICROSOFT365_PROVIDER, MICROSOFT365_FILES_EVENT, microsoft365Dispatch(options), {
    ...MICROSOFT365_FILES_RETRY,
    ...options.retry,
    provider: MICROSOFT365_PROVIDER,
  });
}

/**
 * The `connector:microsoft365` dispatch as the control plane runs it, production's or (`own`, #3530
 * step 6) a named environment's, which opens the delivering scope's own connection and never the
 * tenant's (`ctx.connection(provider, { own: true })`).
 */
export function microsoft365Dispatch(options: Microsoft365Options, opts?: { own: true }): ConnectorHandler {
  return async (ctx, event) => {
      microsoft365FilesRequestOf(event);
      const conn = opts?.own ? await ctx.connection(MICROSOFT365_PROVIDER, { own: true }) : await ctx.connection(MICROSOFT365_PROVIDER);
      const response = await runMicrosoft365Call(
        {
          role: 'dispatch',
          provider: MICROSOFT365_PROVIDER,
          connection: {
            id: conn.id,
            tenantId: ctx.tenantId,
            vertical: ctx.vertical,
            provider: MICROSOFT365_PROVIDER,
            externalAccountRef: null,
            expiresAt: conn.expiresAt === null ? null : instant.parse(conn.expiresAt),
            secret: conn.secret as Record<string, string>,
          },
          scopeId: ctx.scopeId,
          binding: null,
          event,
          state: [],
          // The deployment's host overrides ride in the call, as the control plane sends them (#3377).
          ...(Object.keys(microsoft365CallConfig(options)).length > 0 ? { config: microsoft365CallConfig(options) } : {}),
        },
        {
          fetch: conn.fetch,
          // Only a test's clock is handed beside the call.
          ...(options.now ? { options: { now: options.now } } : {}),
          state: connectionStateOf(ctx.admin, conn.id),
          delivery: { openAttachmentStream: (id) => conn.openAttachmentStream(id) },
          rethrow: true,
        },
      );
      if (!response.ok) throw new Error(response.error);
  };
}

/** The write dispatch, handed a drain's delivery as a host that runs it hands it in (`deliveryConnectionOf`). */
export const microsoft365FilesConnector =
  (options: Microsoft365Options) =>
  async (ctx: ConnectorContext, event: DomainEvent): Promise<void> =>
    filesOn(options)(await deliveryConnectionOf(ctx, MICROSOFT365_PROVIDER), event);
