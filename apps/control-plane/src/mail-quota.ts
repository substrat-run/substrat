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

/**
 * #4374, step D: how much of the quota is used when staff are told, once a day. At the app's line, so
 * the alert comes when apps start waiting and before sign-in mail could.
 */
export const MAIL_QUOTA_ALERT_SHARE = APP_MAIL_SHARE;

const HOUR_MS = 60 * 60_000;
const HOURS_KEY = 'hours';
const ALERTED_KEY = 'alerted';

/** One object for the deployment: mails taken per hour, a day back and no further. */
export class MailQuotaDO extends DurableObject {
  /** Takes a place unless `line` are taken already, and answers the hour it was taken in, or null. */
  async take(line: number | null, now: number = Date.now()): Promise<number | null> {
    const hour = Math.floor(now / HOUR_MS);
    const hours = await this.#day(hour);
    if (line !== null && sum(hours) >= line) return null;
    await this.ctx.storage.put(HOURS_KEY, { ...hours, [hour]: (hours[hour] ?? 0) + 1 });
    return hour;
  }

  /**
   * #4374, step D: the mails taken over the same day `take` counts. With `alertAt`, also whether that
   * many are taken and no alert was said in the last 24 hours, in which case this is that alert.
   */
  async seen(alertAt: number | null, now: number = Date.now()): Promise<{ used: number; alert: boolean }> {
    const hour = Math.floor(now / HOUR_MS);
    const used = sum(await this.#day(hour));
    if (alertAt === null || used < alertAt) return { used, alert: false };
    const said = await this.ctx.storage.get<number>(ALERTED_KEY);
    if (said !== undefined && said > hour - 24) return { used, alert: false };
    await this.ctx.storage.put(ALERTED_KEY, hour);
    return { used, alert: true };
  }

  /** Gives back a place whose mail was not sent. */
  async release(hour: number): Promise<void> {
    const hours = await this.#hours();
    if (hours[hour]) await this.ctx.storage.put(HOURS_KEY, { ...hours, [hour]: hours[hour] - 1 });
  }

  async #hours(): Promise<Record<string, number>> {
    return (await this.ctx.storage.get<Record<string, number>>(HOURS_KEY)) ?? {};
  }

  async #day(hour: number): Promise<Record<string, number>> {
    return Object.fromEntries(Object.entries(await this.#hours()).filter(([h]) => Number(h) > hour - 25));
  }
}

const sum = (hours: Record<string, number>): number => Object.values(hours).reduce((a, n) => a + n, 0);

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

/** The quota the setting names, or 0 when it names none: nothing is counted then. */
function quotaOf(env: MailQuotaEnv): number {
  const text = env.PLATFORM_MAIL_DAILY_QUOTA?.trim() ?? '';
  return /^\d+$/.test(text) ? Number(text) : 0;
}

/** The same transport, counted. Without the setting or the object it is `transport` itself. */
export function countedTransport(env: MailQuotaEnv, transport: EmailTransport, mailClass: () => Promise<MailClass>): EmailTransport {
  const quota = quotaOf(env);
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

/** #4374, step D: the platform's mail over the last 24 hours against the quota. Counts only. */
export interface MailQuotaReading {
  /** The account's mails a day, as `PLATFORM_MAIL_DAILY_QUOTA` names it. */
  quota: number;
  /** Mails this control plane sent as the platform over the last 24 hours, every app's and sign-in mail. */
  used: number;
  /** Where an app's mail stops and waits; the rest is kept for sign-in mail. */
  appLine: number;
  /** Where staff are told, once a day. */
  alertAt: number;
}

/**
 * Reads the count, or answers `null` when nothing is counted (no quota set, or no object). With
 * `alert`, the answer says whether this read is the day's alert, which it is at most once in 24 hours.
 * A count that cannot be read throws; the caller says so and goes on.
 */
export async function readMailQuota(env: MailQuotaEnv, alert = false): Promise<(MailQuotaReading & { alert: boolean }) | null> {
  const quota = quotaOf(env);
  const ns = env.MAIL_QUOTA;
  if (!quota || !ns) return null;
  const alertAt = Math.floor(quota * MAIL_QUOTA_ALERT_SHARE);
  const seen = await ns.get(ns.idFromName('platform')).seen(alert ? alertAt : null);
  return { quota, used: seen.used, appLine: Math.floor(quota * APP_MAIL_SHARE), alertAt, alert: seen.alert };
}

/** The alert's text: what is used, of what, and what happens next. Counts only. */
export function mailQuotaAlertOf(r: MailQuotaReading): string {
  return (
    `the platform sent ${r.used} mails over the last 24 hours, ${Math.round((r.used / r.quota) * 100)}% of its daily quota of ${r.quota}. ` +
    `An app's mail waits from ${r.appLine}; sign-in mail goes on until the service refuses. ` +
    'The quota is set by the mail service and can be raised on request.'
  );
}
