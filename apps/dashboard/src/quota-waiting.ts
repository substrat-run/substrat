import { isPlatformRequest, SEND_EMAIL_KIND, type PlatformRequestEntry } from '@substrat-run/contracts';

/**
 * #4374: how many of an app's mails wait for the platform's daily mail quota. A mail the platform's
 * sender refused because the day's quota was spent stays pending and says so once on its row
 * (`result.waitsFor`), then goes out when the quota comes back, up to 48 hours after it was asked
 * for. This counts those rows in a read of the scope's pending send-email intents.
 */
export const QUOTA_WAITING_READ_LIMIT = 200;

export function quotaWaitingOf(entries: readonly PlatformRequestEntry[]): number {
  return entries.filter(
    (e) =>
      isPlatformRequest(e) &&
      e.kind === SEND_EMAIL_KIND &&
      e.status === 'pending' &&
      typeof e.result === 'object' &&
      e.result !== null &&
      (e.result as { waitsFor?: unknown }).waitsFor === 'daily-quota',
  ).length;
}
