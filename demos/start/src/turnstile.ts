/**
 * Turnstile's bot check, asked once per dialog: when the visitor sends their first message and the
 * dialog is created. Harness code, called from the entry's routes; never module code.
 *
 * The check passes only when Cloudflare says the token is good AND it was issued for this page's
 * action AND on a hostname this deployment serves. Anything else fails it, including a siteverify
 * that cannot be reached or answers something unreadable: a bot check that fails open is no check.
 *
 * With no secret configured the check is skipped, which is how a local run without Turnstile
 * works. A secret with no expected hostnames is a configuration mistake, and it fails closed.
 */
import { globalFetch, type FetchLike } from '@substrat-run/kernel';

/** Cloudflare's Turnstile check, which `substrat.outbound` allows. */
export const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** The action the homepage's widget renders with. A token minted for another action is refused. */
export const TURNSTILE_ACTION = 'start';

const MAX_TOKEN = 2048;
const TIMEOUT_MS = 10_000;

export interface TurnstileConfig {
  /** The widget's secret. Unset: the check is skipped. */
  readonly secret?: string;
  /** Comma-separated hostnames this deployment serves, e.g. `www.substrat.net`. Never `localhost` in production. */
  readonly hostnames?: string;
}

export async function turnstileGodkand(
  config: TurnstileConfig,
  token: unknown,
  ip: string | undefined,
  fetcher: FetchLike = globalFetch,
): Promise<boolean> {
  if (!config.secret) return true;
  const hostnames = new Set(
    (config.hostnames ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean),
  );
  if (hostnames.size === 0) return false;
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN) return false;
  try {
    const res = await fetcher(SITEVERIFY, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: config.secret, response: token, ...(ip ? { remoteip: ip } : {}) }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return false;
    const svar = (await res.json()) as { success?: unknown; action?: unknown; hostname?: unknown };
    return (
      svar.success === true &&
      svar.action === TURNSTILE_ACTION &&
      typeof svar.hostname === 'string' &&
      hostnames.has(svar.hostname)
    );
  } catch {
    return false;
  }
}
