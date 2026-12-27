import {
  SOURCE_LINK_DEFAULT_TTL_SECONDS,
  SOURCE_READ_REASON,
  fileSourceRoot,
  isVerticalConnectorProvider,
  judgeSourceReadLink,
  resolvedInsideRoot,
  sourceItemIdRefusal,
  sourceItemPresignRequest,
  sourceReadPresignReason,
  sourceReadRespondFor,
  substratError,
  type Connection,
  type PlatformActorId,
  type ScopeId,
  type SourceItemPresignResult,
  type SourceReadReason,
  type SourceReadRedeemBody,
  type SourceReadRedeemed,
  type SourceReadSettleBody,
  type TenantId,
} from '@substrat-run/contracts';
import { connectionUsableBy, type ScopeHost } from '@substrat-run/kernel';
import { sourceConnectionLive } from './source-connection-live.js';
import { effectScope } from './connection-binding-relay.js';
import type { SourcePresignPrepared } from './vertical-connectors.js';

/**
 * `/internal/connections/presign` (#4315, `docs/rfc/source-item-presign.md` §4.3, §4.13): a short-lived
 * read link for one item at the customer's own storage, for the person whose operation minted the
 * proof. The app's worker asks it right after that operation; nothing the caller names is trusted:
 *
 * 1. **The caller** is proven to be the scope it names, and the scope is not a preview or a fork
 *    (the binding relays' gate, `effectScope`).
 * 2. **The proof** is redeemed in that scope, once, matching the provider, the connection and the item,
 *    and its minter's key is checked again there. Every failure is one refusal, `source_read_refused`,
 *    and so is a proof minted for `process`, which is never a browser's link. Before it, the install's
 *    hourly cap (§4.14) answers `rate_limited` and spends nothing; after it, the person's share does, and
 *    only a call it admits is counted against the install (`SourceInstallCap`).
 * 3. **The connection** is live, usable by the scope, and bound to it.
 * 4. **The connector** declares `presign`, and the connection's server passed the header check (§4.9).
 * 5. **The item id** is in the grammar, checked here before the provider is asked.
 * 6. **The connector signs**, after it resolved the item. Its refusal is mapped to a reason; its text is
 *    never kept.
 * 7. **The resolved item** lies under the binding's root, which is read from the stored binding, never
 *    the request (§4.5). Missing, a folder and outside the folder are one answer.
 * 8. **The link** is judged by its scheme (§4.6) against the typed host, the root's bucket, the resolved
 *    key and the headers the platform chose. A link that fails is dropped unseen.
 *
 * Each outcome after the redemption settles the read's audit row. No refusal names the item, a path
 * or a link, and the link is returned to the worker only.
 */
export interface SourceItemPresignRelayOptions extends SourceReadRelayOptions {
  /** The binding, declaration and typed host of a vertical-defined connection, and its signer (`verticalConnectorPresigner`). */
  presigner(connection: Connection, scopeId: ScopeId): Promise<SourcePresignPrepared>;
  /**
   * Whether the connection's server honours the bound response headers (§4.9), for a browser link:
   * `sourceReadHeadersAdmit`, which reads the stored check and runs one when it is due.
   */
  headersVerified(connection: Connection, prepared: Extract<SourcePresignPrepared, { ok: true }>): Promise<boolean>;
  /** K-54's active types (`isActiveContentType`), never bound into a link. */
  isActive(type: string): boolean;
  /** The platform's clock, in milliseconds. */
  now(): number;
  /** A link the connector answered and the platform refused: the connector-fault counter (§4.6). Never handed the link. */
  linkRefused?(connection: Connection, why: string): void;
}

const CODE_OF: Record<SourceReadReason, 'forbidden' | 'conflict' | 'not_found' | 'unavailable'> = {
  source_open_cross_site: 'forbidden',
  source_link_delegation: 'forbidden',
  source_read_refused: 'forbidden',
  source_disconnected: 'forbidden',
  source_presign_unsupported: 'conflict',
  source_item_gone: 'not_found',
  source_unreachable: 'unavailable',
  source_credential_refused: 'unavailable',
};

const SAID: Record<SourceReadReason, string> = {
  source_open_cross_site: 'the file was not opened from the app',
  source_link_delegation: 'only a person in a browser reads a file at its source',
  source_read_refused: 'source read refused: the proof is not a live one this scope minted for this item',
  source_disconnected: 'the storage connection is not live or not bound to this scope',
  source_presign_unsupported: "the storage's connector cannot sign read links for a browser",
  source_item_gone: 'the file is not there',
  source_unreachable: 'the storage did not answer',
  source_credential_refused: "the storage refused the connection's credential; reconnect it",
};

/** The one refusal a reason is answered with: its code, its reason, a sentence naming nothing. */
export function sourceReadRefusal(reason: SourceReadReason) {
  return substratError(CODE_OF[reason], SAID[reason], { reason });
}

/**
 * §4.14: the install's hourly cap on one path, asked in two halves around the redemption. `hasRoom`
 * looks without counting, before the proof is redeemed, so a call refused for the install spends no
 * proof. `count` adds the call once its person's share has admitted it, and refuses nothing, so a call
 * refused for a person is not counted against the install. Calls in flight together may each find room
 * before any of them is counted: the install's hour can pass its line by as many calls as are in flight
 * at once, each of them counted against its person's share.
 */
export interface SourceInstallCap {
  hasRoom(install: { tenantId: TenantId; vertical: string }): Promise<boolean>;
  count(install: { tenantId: TenantId; vertical: string }): Promise<void>;
}

/** What both read relays share: the proven caller, the redemption and its audit row (§4.3, §4.13). */
export interface SourceReadRelayOptions {
  /** Whether the caller was established as the scope it names. */
  proven: boolean;
  /** Redeem the proof in the scope's deployment: the redemption, or null when the scope refused it. */
  redeem(scope: { tenantId: TenantId; scopeId: ScopeId }, body: SourceReadRedeemBody): Promise<SourceReadRedeemed | null>;
  /** Settle the read's audit row in the scope's deployment. */
  settle(scope: { tenantId: TenantId; scopeId: ScopeId }, body: SourceReadSettleBody): Promise<void>;
  /** §4.14: the install's (tenant, app) hourly cap for this path (`SourceInstallCap`). Absent: nothing is counted. */
  installCap?: SourceInstallCap;
  /**
   * §4.14: counts one call against the person's hourly share of the install, across all its scopes;
   * false when the share is used. The person is known only from the redemption, so it is asked after
   * it: a refused call has spent its proof, and its row is settled refused. A call refused here is not
   * counted against the install. Absent: nothing is counted.
   */
  withinPersonCap?(install: { tenantId: TenantId; vertical: string; person: string }): Promise<boolean>;
}

/** The redeemed read, its connection and scope, and the two ways out that settle its row. */
export interface RedeemedRead {
  scope: Awaited<ReturnType<typeof effectScope>>;
  connection: Connection;
  redeemed: SourceReadRedeemed;
  settle(outcome: SourceReadSettleBody['outcome'], more?: Pick<SourceReadSettleBody, 'linkExpiresAt' | 'size'>): Promise<void>;
  refuse(reason: SourceReadReason): Promise<never>;
}

/**
 * Steps 1 and 2 of both relays, and the caps around them: the caller proven as the scope,
 * the connection the scope's app holds, then the proof redeemed once in the scope, which checks its
 * minter's key again. Every refusal after the redemption settles the row.
 */
export async function redeemedSourceRead(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: TenantId; scopeId: ScopeId; proof: string; connectionId: string; itemId: string },
  options: SourceReadRelayOptions,
): Promise<RedeemedRead> {
  const scope = await effectScope(host, actor, input, options);
  const at = { tenantId: input.tenantId, scopeId: input.scopeId };
  // The connection names the provider the proof is checked against. An unknown one cannot match a
  // row, so it is the proof's refusal, and spends nothing.
  const connection = (await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical })).find(
    (c) => c.id === input.connectionId,
  );
  if (!connection) throw sourceReadRefusal(SOURCE_READ_REASON.readRefused);
  const install = { tenantId: scope.tenantId, vertical: scope.vertical };
  if (options.installCap && !(await options.installCap.hasRoom(install))) {
    throw substratError('rate_limited', "this app's hourly count of reads at the customer's storage is reached; ask again later");
  }
  const redeemed = await options.redeem(at, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    proof: input.proof,
    provider: connection.provider,
    connectionId: connection.id,
    itemId: input.itemId,
  });
  if (!redeemed) throw sourceReadRefusal(SOURCE_READ_REASON.readRefused);
  const settle: RedeemedRead['settle'] = (outcome, more = {}) =>
    options.settle(at, { scopeId: input.scopeId, readId: redeemed.readId, outcome, ...more });
  if (
    options.withinPersonCap &&
    !(await options.withinPersonCap({ ...install, person: redeemed.mintedBy }))
  ) {
    // The row's outcome stays within the reasons a deployment already reads; the caller is told why.
    await settle(SOURCE_READ_REASON.readRefused);
    throw substratError('rate_limited', "one person's hourly share of reads at the customer's storage for this app is used; ask again later");
  }
  if (options.installCap) {
    try {
      await options.installCap.count(install);
    } catch (e) {
      await settle(SOURCE_READ_REASON.readRefused);
      throw e;
    }
  }
  return {
    scope,
    connection,
    redeemed,
    settle,
    refuse: async (reason) => {
      await settle(reason);
      throw sourceReadRefusal(reason);
    },
  };
}

export async function relaySourceItemPresign(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: SourceItemPresignRelayOptions,
): Promise<SourceItemPresignResult> {
  const parsed = sourceItemPresignRequest.safeParse(body);
  if (!parsed.success) throw substratError('validation_failed', `invalid presign request: ${parsed.error.issues[0]?.path.join('.') || '(root)'}`);
  const input = parsed.data;
  const { scope, connection, redeemed, settle, refuse } = await redeemedSourceRead(host, actor, input, options);
  // A proof minted for the app's server is never a link for a browser, which would skip the header check.
  if (redeemed.audience !== 'browser') return refuse(SOURCE_READ_REASON.readRefused);

  if (!sourceConnectionLive(connection) || !connectionUsableBy(scope.reach, scope.id, connection)) return refuse(SOURCE_READ_REASON.disconnected);
  // v1 signs through an app-defined connector only; a first-party one declares no presign yet.
  if (!isVerticalConnectorProvider(connection.provider)) return refuse(SOURCE_READ_REASON.presignUnsupported);
  const prepared = await options.presigner(connection, scope.id);
  if (!prepared.ok) return refuse(prepared.why === 'disconnected' ? SOURCE_READ_REASON.disconnected : SOURCE_READ_REASON.presignUnsupported);
  if (!(await options.headersVerified(connection, prepared).catch(() => false))) {
    return refuse(SOURCE_READ_REASON.presignUnsupported);
  }
  if (sourceItemIdRefusal(input.itemId) !== null) return refuse(SOURCE_READ_REASON.itemGone);
  // The root is the stored binding's, never the request's.
  const root = fileSourceRoot.safeParse(prepared.binding.options.fileSourceRoot);
  if (!root.success) return refuse(SOURCE_READ_REASON.presignUnsupported);

  const respond = sourceReadRespondFor(input.itemId, redeemed.inline, options.isActive);
  const expiresInSeconds = SOURCE_LINK_DEFAULT_TTL_SECONDS;
  const signed = await prepared.sign({ itemId: input.itemId, method: 'GET', expiresInSeconds, respond });
  if (!signed.ok) return refuse(SOURCE_READ_REASON.unreachable);
  const answer = signed.answer;
  if (!answer.ok) return refuse(sourceReadPresignReason(answer.refused));
  if (!resolvedInsideRoot(root.data, answer.resolved, input.itemId)) return refuse(SOURCE_READ_REASON.itemGone);
  const judged = judgeSourceReadLink(answer.url, {
    typedHost: prepared.typedHost,
    urlStyle: prepared.presign.urlStyle,
    bucket: root.data.bucket,
    key: answer.resolved.path,
    respond,
    now: options.now(),
    expiresInSeconds,
    answeredExpiresAt: answer.expiresAt,
  });
  if (!judged.ok) {
    options.linkRefused?.(connection, judged.why);
    return refuse(SOURCE_READ_REASON.unreachable);
  }
  await settle('issued', { linkExpiresAt: judged.expiresAt, ...(answer.resolved.size !== null ? { size: answer.resolved.size } : {}) });
  return { url: answer.url, expiresAt: judged.expiresAt };
}
