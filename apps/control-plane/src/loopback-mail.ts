import { ulid, type MailSender, type MailSendResult, type ScopeHost } from '@substrat-run/kernel';
import type { Connection, ConnectionProbe } from '@substrat-run/contracts';

/**
 * Loopback mail (#3530 step 6, D-83): a mail connection whose sends go nowhere but this worker's own
 * log. It exists so a test deployment can prove the environment-owned paths with no external mail
 * account: a named environment given connections of its own stores one as its OWN connection (the
 * provider is `environmentOwned`), which reconciles that scope, and the environment's queued and
 * relayed mail is delivered through it, to a sink the platform controls.
 *
 * Test-only by construction. A deployment that does not set `LOOPBACK_MAIL` to `on` refuses every
 * candidate, so no connection of this provider can be stored there, and a sender of one that somehow
 * exists answers no address and refuses every send. TEST sets it in `wrangler.jsonc`; production never.
 *
 * The credential is one field, `addresses`: the comma-separated sender addresses the connection may
 * send as (at most {@link LOOPBACK_MAIL_MAX_ADDRESSES}). It is no secret and is sent to no host.
 *
 * A delivery is one `loopback-mail` log line naming the connection, its owner scope, the sender and
 * the recipients, and the message id the relay and the drain hand back. The subject and the body are
 * never logged.
 */

export const LOOPBACK_MAIL_PROVIDER = 'loopback-mail';

/** The most sender addresses one loopback connection may claim. */
export const LOOPBACK_MAIL_MAX_ADDRESSES = 10;

export interface LoopbackMailEnv {
  /** `on` on a test deployment that offers the loopback mail connector; anything else, or unset, refuses it. */
  LOOPBACK_MAIL?: string;
}

/** Whether this deployment offers loopback mail at all. */
export const loopbackMailEnabled = (env: LoopbackMailEnv): boolean => env.LOOPBACK_MAIL === 'on';

const DISABLED = 'loopback mail is a test-only connector, and this deployment does not offer it';

/** The sender addresses a loopback credential claims, or why it is refused. */
export function loopbackAddressesOf(secret: Readonly<Record<string, unknown>>): { addresses: string[] } | { refused: string } {
  const raw = secret.addresses;
  if (typeof raw !== 'string' || raw.trim() === '') return { refused: 'a loopback mail connection names its sender addresses in `addresses`, comma-separated' };
  const addresses = raw
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter((a) => a !== '');
  if (addresses.length > LOOPBACK_MAIL_MAX_ADDRESSES) return { refused: `a loopback mail connection claims at most ${LOOPBACK_MAIL_MAX_ADDRESSES} addresses` };
  const bad = addresses.find((a) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a));
  if (bad !== undefined) return { refused: `'${bad}' is not an email address` };
  return { addresses: [...new Set(addresses)] };
}

/** The probe of a loopback credential, stored or not: it names the addresses it claims as its account. */
export function loopbackProbe(env: LoopbackMailEnv, secret: Readonly<Record<string, unknown>>): ConnectionProbe {
  const refuse = (error: string): ConnectionProbe => ({ ok: false, refused: true, accountRef: null, accountLabel: null, facts: [], error });
  if (!loopbackMailEnabled(env)) return refuse(DISABLED);
  const read = loopbackAddressesOf(secret);
  if ('refused' in read) return refuse(read.refused);
  return {
    ok: true,
    refused: false,
    accountRef: null,
    accountLabel: `loopback sink for ${read.addresses.join(', ')}`.slice(0, 200),
    facts: [],
    error: null,
  };
}

/** A refusal the relay classifies by its status, as a provider's would be (`MailSender.send`). */
class LoopbackRefusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'LoopbackRefusal';
  }
}

/**
 * The loopback sender. `open` reads the connection's stored secret, opened as its owner (a scope's
 * own connection as that scope's), so the addresses answered are that connection's alone.
 */
export function loopbackMailSender(
  env: LoopbackMailEnv,
  open: (host: ScopeHost, connection: Connection) => Promise<Readonly<Record<string, unknown>>>,
  log: (line: string) => void = (line) => console.log(line),
): MailSender {
  return {
    senders: async (host, connection) => {
      if (!loopbackMailEnabled(env)) return [];
      const read = loopbackAddressesOf(await open(host, connection));
      return 'addresses' in read ? read.addresses : [];
    },
    send: async (_host, connection, mail): Promise<MailSendResult> => {
      // Final, as a provider's 403 is: the next attempt would meet the same deployment.
      if (!loopbackMailEnabled(env)) throw new LoopbackRefusal(DISABLED, 403);
      const messageId = `loopback-${ulid()}`;
      const to = mail.to.map((a) => a.email);
      log(
        JSON.stringify({
          cp: 'loopback-mail',
          outcome: 'delivered',
          tenantId: connection.tenantId,
          vertical: connection.vertical,
          connectionId: connection.id,
          ownerScopeId: connection.ownerScopeId ?? null,
          from: mail.from.email,
          to,
          messageId,
        }),
      );
      return { delivered: to, queued: [], bounced: [], messageId };
    },
  };
}
