import { DurableObject } from 'cloudflare:workers';
import type { EmailTransport } from '@substrat-run/adapter-email';

/**
 * The part of the platform's daily mail quota kept for sign-in mail (#4374, step B).
 *
 * The mail service gives the account one quota a day, which every app's mail without an address of its
 * own shares. So one app's batch could spend it and leave people unable to sign in. With
 * `PLATFORM_MAIL_DAILY_QUOTA` set, an app's mail stops at {@link APP_MAIL_SHARE} of it; an issuer's mail
 * and the platform's own go on until the service itself refuses.
 *
 * **What is counted** is what this control plane sends as the platform, over the last 24 hours: the
 * service has opened again about a day after the first mail of the day before, not at midnight. It does
 * not see mail another worker sends from the same account, which is one thing the kept part is for.
 *
 * **It is never why a mail is lost.** A count that cannot be read lets the mail go, as without it.
 */

/** How much of the quota an app's mail may use. The rest is kept for an issuer's and the platform's own. */
export const APP_MAIL_SHARE = 0.8;

const HOUR_MS = 60 * 60_000;
const HOURS_KEY = 'hours';

/** One object for the deployment: mails taken per hour, a day back and no further. */
export class MailQuotaDO extends DurableObject {
  /** Takes a place unless `line` are taken already, and answers the hour it was taken in, or null. */
  async take(line: number | null, now: number = Date.now()): Promise<number | null> {
    const hour = Math.floor(now / HOUR_MS);
    const hours = Object.fromEntries(Object.entries(await this.#hours()).filter(([h]) => Number(h) > hour - 25));
    if (line !== null && Object.values(hours).reduce((a, n) => a + n, 0) >= line) return null;
    await this.ctx.storage.put(HOURS_KEY, { ...hours, [hour]: (hours[hour] ?? 0) + 1 });
    return hour;
  }

  /** Gives back a place whose mail was not sent. */
  async release(hour: number): Promise<void> {
    const hours = await this.#hours();
    if (hours[hour]) await this.ctx.storage.put(HOURS_KEY, { ...hours, [hour]: hours[hour] - 1 });
  }

  async #hours(): Promise<Record<string, number>> {
    return (await this.ctx.storage.get<Record<string, number>>(HOURS_KEY)) ?? {};
  }
}

export interface MailQuotaEnv {
  MAIL_QUOTA?: DurableObjectNamespace<MailQuotaDO>;
  /** The account's mails a day, as a whole number. Unset, 0 or anything else: nothing is counted or kept. */
  PLATFORM_MAIL_DAILY_QUOTA?: string;
}

/**
 * An app's mail the kept part was refused to. It carries the mail service's own code for a spent quota, so
 * whoever waits for that (`sendEmailHandler`) waits for this in the same way.
 */
export class MailQuotaHeld extends Error {
  readonly code = 'E_DAILY_LIMIT_EXCEEDED';
  constructor() {
    super("what is left of the platform's daily mail quota is kept for sign-in mail");
    this.name = 'MailQuotaHeld';
  }
}

/** Whose mail this is: `app` stops at its share; `kept` (an issuer's, the platform's own) does not. */
export type MailClass = 'app' | 'kept';

/** The same transport, counted. Without the setting or the object it is `transport` itself. */
export function countedTransport(env: MailQuotaEnv, transport: EmailTransport, mailClass: () => Promise<MailClass>): EmailTransport {
  const text = env.PLATFORM_MAIL_DAILY_QUOTA?.trim() ?? '';
  const quota = /^\d+$/.test(text) ? Number(text) : 0;
  const ns = env.MAIL_QUOTA;
  if (!quota || !ns) return transport;
  const stub = () => ns.get(ns.idFromName('platform'));
  return {
    send: async (message) => {
      const line = (await mailClass()) === 'app' ? Math.floor(quota * APP_MAIL_SHARE) : null;
      const taken = await stub()
        .take(line)
        .catch((e: unknown) => (console.error('mail quota: not counted', e), undefined));
      if (taken === null) throw new MailQuotaHeld();
      try {
        return await transport.send(message);
      } catch (e) {
        if (taken !== undefined) await stub().release(taken).catch(() => undefined);
        throw e;
      }
    },
  };
}

/** An issuer's mail is sign-in mail. The same rule `brokerRetirementVerdict` knows one by. */
export function mailClassOf(app: { slug: string; provides?: readonly string[] | undefined } | null | undefined): MailClass {
  return app && (app.provides?.includes('oidc-issuer') || app.slug.split('/').at(-1) === 'auth-server') ? 'kept' : 'app';
}
