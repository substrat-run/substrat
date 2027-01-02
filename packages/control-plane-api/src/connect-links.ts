import { isPrimaryScope, type ScopeHost } from '@substrat-run/kernel';
import { connectStateKeyProblem, signConnectState } from './connect-state.js';
import {
  CONNECT_LINK_DEFAULT_TTL_SECONDS,
  connectLinkListRelayRequest,
  connectLinkRelayRequest,
  connectLinkRevokeRelayRequest,
  type ConnectLink,
  type ConnectLinkId,
  type ConnectLinkListRelayResult,
  type ConnectLinkRelayResult,
  type ConnectLinkRevokeRelayResult,
  type ConnectLinkView,
  type PlatformActorId,
  type ScopeId,
  type TenantId,
  type z,
} from '@substrat-run/contracts';
import { PREVIEW_CONNECTIONS_REFUSAL } from './connection-relay.js';
import { assertReturnUrlBelongsToScope, ConnectUrlRelayError, type ConnectUrlRelayOptions } from './connect-url.js';

/**
 * The connect-LINK relays (connections.md §3.5.4) — `/internal/connections/connect-links`,
 * `…/list` and `…/revoke`, kept out of the worker so they run against a real adapter.
 *
 * §3.5.3's connect URL serves the bureau's own staff, who click it within minutes. It does
 * not serve the other half of the same job: the person who must APPROVE at Fortnox is the
 * client company's administrator, not the bureau, and the bureau mails them a link they open
 * days later. A week-long signature nobody can withdraw or spend would be a replayable
 * consent round sitting in an inbox — so the mailed link is a directory row
 * (`_substrat_connect_links`), and the signed state names it. The callback consumes the row
 * before it stores anything, so the link is single-use, and revoking the row kills the URL.
 *
 * Trust posture is the connect URL's, unchanged: PLATFORM_SECRET proves only that a platform
 * script is calling, the VERTICAL is re-derived from this directory's record, previews and
 * forks are refused (#2005), and the return URL must be a hostname bound to the scope. The
 * list and the revoke are confined to the named scope by the store's own key — a link of
 * another scope reads as absent — and both take the link ids the caller names, never a
 * browse of the scope: reading or withdrawing a link takes the id its mint answered.
 * Errors are `ConnectUrlRelayError`: the same statuses, the same worker mapping.
 */

/** A link as its vertical may see it — never the tenant, scope or return URL echoed back. */
export const connectLinkViewOf = (link: ConnectLink): ConnectLinkView => ({
  id: link.id,
  provider: link.provider,
  status: link.status,
  createdBy: link.createdBy,
  subjectRef: link.subjectRef,
  createdAt: link.createdAt,
  expiresAt: link.expiresAt,
  usedAt: link.usedAt,
  accountRef: link.accountRef,
  accountLabel: link.accountLabel,
});

function parseOr400<S extends z.ZodTypeAny>(schema: S, body: unknown, what: string): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ConnectUrlRelayError(
      `invalid ${what} request: ${first ? `${first.path.join('.') || '(root)'} — ${first.message}` : 'malformed body'}`,
      400,
    );
  }
  return parsed.data;
}

/** The scope's vertical, from THIS directory — and a refusal for a scope that is not a primary. */
async function verticalOfPrimaryScope(
  host: ScopeHost,
  actor: PlatformActorId,
  tenantId: TenantId,
  scopeId: ScopeId,
): Promise<string> {
  const rec = await host.admin.getScopeRecord(actor, tenantId, scopeId);
  if (!rec?.vertical) throw new ConnectUrlRelayError('scope has no app bound', 404);
  // #2005: a preview or a fork has no connections of its own to start a round for, and
  // nothing it minted could land anywhere — the store refuses its writes too.
  if (!isPrimaryScope(rec)) throw new ConnectUrlRelayError(PREVIEW_CONNECTIONS_REFUSAL, 403);
  return rec.vertical;
}

export async function relayConnectLinkMint(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectUrlRelayOptions,
): Promise<ConnectLinkRelayResult> {
  const input = parseOr400(connectLinkRelayRequest, body, 'connect-link');
  return mintConnectLinkUrl(host, actor, input, options);
}

/** What a link is minted for: the relay's body, or a `connect-link-send` intent read out of its scope. */
export interface ConnectLinkMintInput {
  tenantId: TenantId;
  scopeId: ScopeId;
  provider: string;
  /** The principal whose checked act authorized the link: the caller's word on the relay, the kernel's stamp on an intent. */
  createdBy: string;
  returnUrl?: string;
  subjectRef?: string;
  ttlSeconds?: number;
}

/**
 * The mint both doors run: the relay (whose caller names the scope and the principal) and the
 * `connect-link-send` drain handler (which reads both from the scope's own journal). Refuses with
 * `ConnectUrlRelayError`: 503 for a deployment that cannot run a round, 404 for a provider with none or
 * a scope with no vertical, 403 for a preview or a fork, 400 for a return URL this scope does not answer on.
 */
export async function mintConnectLinkUrl(
  host: ScopeHost,
  actor: PlatformActorId,
  input: ConnectLinkMintInput,
  options: ConnectUrlRelayOptions,
): Promise<ConnectLinkRelayResult> {
  // Knowable at boot, so answered before the directory is read — a deployment that cannot
  // run a round says so, rather than writing a row whose URL dead-ends (#603).
  const flow = roundFlowOf(input.provider, options);

  const vertical = await verticalOfPrimaryScope(host, actor, input.tenantId, input.scopeId);
  if (input.returnUrl) {
    await assertReturnUrlBelongsToScope(host, actor, {
      tenantId: input.tenantId,
      scopeId: input.scopeId,
      returnUrl: input.returnUrl,
    });
  }

  const link = await host.admin.mintConnectLink(actor, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    vertical,
    provider: input.provider,
    createdBy: input.createdBy,
    ...(input.subjectRef ? { subjectRef: input.subjectRef } : {}),
    ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}),
    expiresAt: new Date(Date.now() + (input.ttlSeconds ?? CONNECT_LINK_DEFAULT_TTL_SECONDS) * 1000).toISOString(),
  });
  return { url: await signedLinkUrl(link, flow, options), link: connectLinkViewOf(link), vertical };
}

/**
 * The URL of a link minted earlier, signed again: for a mail whose first send failed after the mint,
 * so a retry mails the same link rather than minting another. `null` for a link that cannot be opened
 * any more (unknown in this scope, used, revoked or expired). The row stays what makes the link single-use.
 */
export async function connectLinkUrlOf(
  host: ScopeHost,
  actor: PlatformActorId,
  key: { tenantId: TenantId; scopeId: ScopeId; linkId: ConnectLinkId },
  options: ConnectUrlRelayOptions,
): Promise<{ url: string; link: ConnectLinkView } | null> {
  const link = await host.admin.getConnectLink(actor, { tenantId: key.tenantId, scopeId: key.scopeId, id: key.linkId });
  if (!link || link.status !== 'outstanding' || Date.parse(link.expiresAt) <= Date.now()) return null;
  const flow = roundFlowOf(link.provider, options);
  return { url: await signedLinkUrl(link, flow, options), link: connectLinkViewOf(link) };
}

/** The provider's round on this deployment, or the refusal that says why there is none. */
function roundFlowOf(provider: string, options: ConnectUrlRelayOptions): { startPath: string } {
  if (!options.connectOrigin) {
    throw new ConnectUrlRelayError(
      'provider consent rounds are not configured on this deployment: no connect origin ' +
        '(PLATFORM_CONNECT_URL unset on the control plane)',
      503,
    );
  }
  const keyProblem = connectStateKeyProblem(options.connectState);
  if (keyProblem) {
    throw new ConnectUrlRelayError(
      `provider consent rounds are not configured on this deployment: ${keyProblem}, so no state can be signed`,
      503,
    );
  }
  const flow = options.flows[provider];
  if (!flow) {
    throw new ConnectUrlRelayError(
      `provider '${provider}' has no platform-hosted consent round — its credential is ` +
        'typed into the form a `connect-credential` request opens, or into the dashboard',
      404,
    );
  }
  return flow;
}

/** The link's URL: the provider's start path on the connect origin, carrying state that names the row. */
async function signedLinkUrl(link: ConnectLink, flow: { startPath: string }, options: ConnectUrlRelayOptions): Promise<string> {
  // The signature's life is the row's: past it the token is dead on its own, and before it
  // the row is what can still say no.
  const token = await signConnectState(options.connectState!, {
    tenantId: link.tenantId,
    scopeId: link.scopeId,
    vertical: link.vertical,
    provider: link.provider,
    principal: link.createdBy,
    ...(link.returnUrl ? { returnUrl: link.returnUrl } : {}),
    ...(link.subjectRef ? { subjectRef: link.subjectRef } : {}),
    linkId: link.id,
    exp: Date.parse(link.expiresAt),
  });
  const url = new URL(flow.startPath, options.connectOrigin!.replace(/\/+$/, '') + '/');
  url.searchParams.set('token', token);
  return url.toString();
}

export async function relayConnectLinkList(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
): Promise<ConnectLinkListRelayResult> {
  const input = parseOr400(connectLinkListRelayRequest, body, 'connect-link list');
  await verticalOfPrimaryScope(host, actor, input.tenantId, input.scopeId);
  // A capability read: only the links the caller names, by the ids its own mints answered.
  // Every pushed vertical holds the same shared platform-call credential, so nothing binds
  // the caller to the (tenant, scope) it names — a platform-wide gap, not this relay's to
  // close. A browse would hand any vertical that learned another tenant's two ids that
  // tenant's whole list (company names, subject refs, principals); a link id is a ULID only
  // the mint's answer carries, so reading a link takes holding its id.
  const links = await host.admin.listConnectLinks(actor, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    ids: input.linkIds,
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.outstanding ? { outstandingOnly: true } : {}),
  });
  return { links: links.map(connectLinkViewOf) };
}

export async function relayConnectLinkRevoke(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
): Promise<ConnectLinkRevokeRelayResult> {
  const input = parseOr400(connectLinkRevokeRelayRequest, body, 'connect-link revoke');
  await verticalOfPrimaryScope(host, actor, input.tenantId, input.scopeId);
  const link = await host.admin.revokeConnectLink(actor, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    id: input.linkId,
  });
  if (!link) throw new ConnectUrlRelayError('unknown connect link', 404);
  return { link: connectLinkViewOf(link) };
}
