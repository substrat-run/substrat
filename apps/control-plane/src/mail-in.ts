import {
  MAIL_IN_PROVIDER,
  instant,
  platformActorId,
  tenantId as tenantIdSchema,
  type Connection,
  type ConnectionProbe,
  type ConnectorScriptCallRequest,
  type TenantId,
} from '@substrat-run/contracts';
import {
  acceptInboundMail,
  deliverInboundMail,
  mailInStandingOf,
  r2MailInStore,
  requestMailInAddress,
  revokeMailInAddress,
  rotateMailInAddress,
  runMailInCall,
  type MailInAddressDeps,
  type MailInCallIo,
  type MailInInboundDeps,
  type MailInLandingOf,
  type MailInStore,
} from '@substrat-run/connector-mail-in';
import { backgroundPauseReader, runningVersionOf, type HostAdmin, type ScopeHost } from '@substrat-run/kernel';
import type { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { mintedConnectionBook, mintedConnectionDoor, mintedConnectionsByAccount, type MailInTenantDoor, type MintedConnection } from '@substrat-run/control-plane-api';

/**
 * Inbound mail's control-plane half (#2611): the `email()` handler Email Routing calls, and the
 * deps the connector, the relay and the API share.
 *
 * Email Routing is enabled on the receiving subdomain only (`MAIL_IN_DOMAIN`, `in.substrat.run` in
 * production). A subdomain cannot carry a catch-all rule, so it carries one literal rule,
 * `mail@<domain>` → this worker, with subaddressing on; every address is a `mail+<tag>@`
 * subaddress of it. The apex keeps its own MX: nothing here, and nothing a routing rule on the
 * subdomain does, touches it.
 */

/** The actor mail-in effects as — the address mint, its grant, its revoke. The admin log reads it as mail-in's. */
export const MAIL_IN_ACTOR = platformActorId.parse('01JZ00000000000000000000MN');

/** The env slice inbound mail reads. Both, or no mail is received. */
export interface MailInEnv {
  /** The receiving domain (`in.substrat.run`). Unset ⇒ every message is refused, and no address is minted. */
  MAIL_IN_DOMAIN?: string;
  /** Where accepted messages wait until delivered. */
  MAIL_IN_BUCKET?: R2Bucket;
}

/** A store that refuses, for a deployment with no bucket: nothing is accepted that could not be kept. */
const NO_STORE: MailInStore = {
  put: () => Promise.reject(new Error('MAIL_IN_BUCKET is not bound — inbound mail cannot be stored')),
  get: () => Promise.resolve(null),
  delete: () => Promise.resolve(),
};

/** The domain this deployment receives on, or undefined when it cannot: a domain with no bucket receives nothing. */
export const mailInDomainOf = (env: MailInEnv): string | undefined =>
  env.MAIL_IN_DOMAIN && env.MAIL_IN_BUCKET ? env.MAIL_IN_DOMAIN.trim().toLowerCase() : undefined;

export function mailInInboundDeps(env: MailInEnv): MailInInboundDeps {
  return {
    store: env.MAIL_IN_BUCKET ? r2MailInStore(env.MAIL_IN_BUCKET) : NO_STORE,
    domain: mailInDomainOf(env),
  };
}

/**
 * The landing a scope's RUNNING version declares — the serving script's version when the scope is
 * on one, its bound version otherwise (`runningVersionOf`), read off the stored manifest.
 *
 * K-65 (#3539): a listed app's earlier major is served from a script of its own, and a release into
 * it moves that major's entry of `earlier_majors` without rebinding its installs. So the pointer
 * carries the earlier majors, and an install on one reads the landing of the version its script
 * runs, never the version it was bound to before that release.
 */
export function landingOfFor(
  host: { admin: Pick<HostAdmin, 'listVerticals'> } & Pick<CloudflareScopeHost, 'versionConnectionLandings'>,
): MailInLandingOf {
  return async (scope) => {
    // The vertical's serving pointer is read only when the scope is on a serving script: nothing
    // else can differ from its binding.
    const v = scope.servingRef ? (await host.admin.listVerticals(MAIL_IN_ACTOR)).find((x) => x.slug === scope.vertical) : undefined;
    const versionId = runningVersionOf(
      { verticalVersionId: scope.verticalVersionId as never, servingRef: scope.servingRef as never },
      v?.servingRef && v.servingVersionId
        ? {
            ref: v.servingRef,
            versionId: v.servingVersionId,
            ...(v.earlierMajors?.length ? { earlier: v.earlierMajors.map((m) => ({ ref: m.ref, versionId: m.versionId })) } : {}),
          }
        : null,
    );
    if (!versionId) return null;
    const fact = await host.versionConnectionLandings(scope.vertical, versionId);
    if (fact.kind === 'none') return null;
    if (fact.kind === 'unreadable') throw new Error(`the running version's connection landings cannot be read: ${fact.reason}`);
    const row = fact.rows.find((r) => r.provider === MAIL_IN_PROVIDER);
    return row ? { operation: row.operation, permission: row.permission } : null;
  };
}

export function mailInAddressDeps(env: MailInEnv, host: CloudflareScopeHost): MailInAddressDeps {
  const inbound = mailInInboundDeps(env);
  return { domain: inbound.domain, store: inbound.store, landingOf: landingOfFor(host) };
}

/**
 * One tenant's addresses, as the connector's address lifecycle is handed them (#3377): bound to the
 * tenant the caller was proven to act for, acting as {@link MAIL_IN_ACTOR}, on the caller's host, so
 * a person's API call still names that person in the admin log.
 */
export const mailInAddressBook = (host: ScopeHost, tenantId: TenantId) => mintedConnectionBook(host, MAIL_IN_ACTOR, tenantId, MAIL_IN_PROVIDER);

/**
 * The tenant door (#2611) the control-plane API mounts at `…/scopes/:s/mail-in`: the dashboard's
 * way to the same lifecycle the relay serves a vertical's worker.
 *
 * The lifecycle runs on the host the API hands in: for a tenant credential minted for a person it is
 * the attributed view (#977), so the admin log names that person — and any impersonation — beside the
 * mail-in actor on the address's create, grant and revoke. A fresh Cloudflare host is built only for
 * the landing lookup, a read of the stored manifests that names nobody.
 */
export function mailInTenantDoor(env: MailInEnv, hostOf: () => CloudflareScopeHost): MailInTenantDoor {
  const depsOn = () => mailInAddressDeps(env, hostOf());
  return {
    standing: async (host, { tenantId, scopeId }) => mailInStandingOf(mailInAddressBook(host, tenantId), depsOn(), scopeId),
    act: async (host, { tenantId, scopeId }, { action, createdBy, allowlist }) => {
      const deps = depsOn();
      const book = mailInAddressBook(host, tenantId);
      if (action === 'revoke') {
        await revokeMailInAddress(book, deps, { scopeId });
        return null;
      }
      const act = action === 'request' ? requestMailInAddress : rotateMailInAddress;
      return act(book, deps, { scopeId, createdBy, ...(allowlist ? { allowlist } : {}) });
    },
  };
}

/** What the handler reads off Email Routing's message — `ForwardableEmailMessage`, structurally. */
export interface RoutedEmail {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
}

/** The raw message, whole. Bounded by the size check `acceptInboundMail` makes before it asks. */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The `email()` handler: refuse at SMTP time, or accept and try the delivery straight away. A
 * delivery that fails here is not an SMTP failure — the message is already durable, and the
 * connector sweep retries it. Logs carry ids and reasons, never an address.
 */
export async function handleInboundEmail(
  message: RoutedEmail,
  env: MailInEnv,
  ctx: { waitUntil(p: Promise<unknown>): void },
  host: ScopeHost,
): Promise<void> {
  const deps = mailInInboundDeps(env);
  const addressOf = mintedConnectionsByAccount(host, MAIL_IN_ACTOR, MAIL_IN_PROVIDER);
  // The address the lookup found, kept: its door names the connection's tenant (K-68), which the outcome does not.
  const found: { address?: MintedConnection } = {};
  let outcome;
  try {
    // The platform answers which address a recipient names; the connector is handed that one.
    outcome = await acceptInboundMail(async (tag) => {
      const address = await addressOf(tag);
      if (address) found.address = address;
      return address;
    }, deps, {
      to: message.to,
      envelopeFrom: message.from,
      rawSize: message.rawSize,
      raw: () => readAll(message.raw),
    });
  } catch (err) {
    // Nothing was promised to the sender yet, so a failure to make the message durable is a
    // temporary refusal: throwing makes Email Routing answer 4xx and the sender retry.
    console.error('mail-in: accept failed', { error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
  if (!outcome.accepted) {
    console.log('mail-in: rejected', { reason: outcome.reason, ...(outcome.connectionId ? { connectionId: outcome.connectionId } : {}) });
    message.setReject(outcome.smtp);
    return;
  }
  console.log('mail-in: received', { connectionId: outcome.connectionId, messageId: outcome.messageId, duplicate: outcome.duplicate, ...(outcome.held ? { held: outcome.held } : {}) });
  // A held message (Gmail's forwarding confirmation, #3563) is kept on the address and has nothing to deliver.
  if (outcome.duplicate || outcome.held) return;
  const { connectionId, messageId } = outcome;
  // An accepted message was resolved through `addressOf` once, so its address is found: its door names the
  // connection's tenant (K-68), and no door that names none is opened here.
  const address = found.address;
  if (!address) throw new Error(`mail-in: accepted message ${messageId} has no address`);
  // D-88: a tenant whose background work is paused at its allowance gets its mail all the same: the
  // message is already durable and the sender was told so. Only the delivery into its app waits. It
  // is not tried now, and the connector sweep, which skips the tenant's connections while the pause
  // lasts, delivers it on its first pass after the pause ends. Untried, it spends none of its
  // delivery attempts, so the wait never dead-letters it. Refusing at SMTP time instead would hand a
  // month-long pause to the sender's retry schedule, which gives up after days.
  const tenantId = address.tenantId;
  if (tenantId && (await backgroundPauseReader(host.admin, MAIL_IN_ACTOR, 'mail-in')(tenantId))) return;
  ctx.waitUntil(
    deliverInboundMail(address, deps, messageId).then(
      (d) => {
        if (d.status === 'dead-lettered') console.error('mail-in: dead-lettered', { connectionId, messageId, error: d.error });
        else console.log(`mail-in: ${d.status}`, { connectionId, messageId });
      },
      (err) => console.error('mail-in: delivery threw', { connectionId, messageId, error: err instanceof Error ? err.message : String(err) }),
    ),
  );
}

/**
 * Mail-in's probes over the one call contract (D-73, #3377), served in this process. An address is
 * one of many connections in its tenant and vertical, so a stored address's probe opens the row it is
 * handed, by its minted tag, and refuses any other; the connector is handed that address's state
 * beside the call. A candidate is refused by the connector, whatever it holds.
 */
export function mailInProbes(): {
  probe(host: ScopeHost, row: Connection): Promise<ConnectionProbe>;
  probeCandidate(secret: Record<string, string>): Promise<ConnectionProbe>;
} {
  return {
    probe: async (host, row) => {
      const tag = row.externalAccountRef;
      if (!tag) throw new Error(`mail-in connection ${row.id} carries no minted tag`);
      const open = await host.admin.openConnection(tenantIdSchema.parse(row.tenantId), row.vertical, MAIL_IN_PROVIDER, tag);
      if (!open || open.id !== row.id) throw new Error(`mail-in connection ${row.id} is not the live address for its tag`);
      const secret: Record<string, string> = {};
      for (const [key, value] of Object.entries(open.secret as Record<string, unknown>)) {
        if (typeof value !== 'string') throw new Error(`mail-in connection ${row.id} holds a non-string value under '${key}'`);
        secret[key] = value;
      }
      const request: ConnectorScriptCallRequest = {
        role: 'probe',
        provider: MAIL_IN_PROVIDER,
        connection: {
          id: open.id,
          tenantId: row.tenantId,
          vertical: row.vertical,
          provider: MAIL_IN_PROVIDER,
          externalAccountRef: tag,
          expiresAt: open.expiresAt === null ? null : instant.parse(open.expiresAt),
          secret,
        },
        state: [],
        config: {},
      };
      return servedMailInProbe(request, { state: mintedConnectionDoor(host, open.id, { tenantId: row.tenantId }).state });
    },
    probeCandidate: async (secret) => servedMailInProbe({ role: 'probe-candidate', provider: MAIL_IN_PROVIDER, secret, config: {} }),
  };
}

/** One probe served in this process: a call the connector refuses, or an answer that is not a probe's, throws as the platform's fault. */
async function servedMailInProbe(request: ConnectorScriptCallRequest, io: MailInCallIo = {}): Promise<ConnectionProbe> {
  const answer = await runMailInCall(request, io);
  if (answer.status !== 200) throw new Error(`the mail-in connector refused the call: ${answer.body.error}`);
  const response = answer.body;
  if (!response.ok) throw new Error(`the mail-in connector failed the call: ${response.error}`);
  if (response.state.length > 0) throw new Error('the mail-in connector wrote connector state, which a probe never does');
  // Handed on unparsed, as an in-process probe always was: the routes parse it.
  return response.result as ConnectionProbe;
}
