import { z } from 'zod';

/**
 * What a connection waits for a person to do, as the app's own connector answers a sweep: a closed list, so
 * nothing a provider said travels with it.
 *
 * - `sign-in-ended`: the provider takes a new sign-in (a second factor included) before it answers again;
 * - `approval-needed`: somebody has to approve the access at the provider;
 * - `account-action`: something has to be done on the account itself (terms accepted, a plan, a locked account).
 */
export const connectorPersonWait = z.enum(['sign-in-ended', 'approval-needed', 'account-action']);
export type ConnectorPersonWait = z.infer<typeof connectorPersonWait>;

/** The platform's words for each, the connection's error line and its sweep row. */
const SENTENCE: Record<ConnectorPersonWait, string> = {
  'sign-in-ended': 'waits for a person to sign in again at the provider',
  'approval-needed': 'waits for a person to approve the access at the provider',
  'account-action': 'waits for a person to act on the account at the provider',
};

/** The line for a wait that began at `since` (an ISO instant). {@link connectionPersonWaitOf} reads it back. */
export const connectionPersonWaitLine = (code: ConnectorPersonWait, since: string): string => `${SENTENCE[code]}, since ${since}`;

const LINES = connectorPersonWait.options.map((code) => ({ code, opening: `${SENTENCE[code]}, since ` }));

/**
 * What a connection waits for a person to do, and since when; null when it does not. Read from its error
 * line, which a stored credential or a successful use clears, so nothing else has to end it.
 */
export function connectionPersonWaitOf(row: { status: string; lastError: string | null }): { code: ConnectorPersonWait; since: string } | null {
  if (row.status !== 'error' || row.lastError === null) return null;
  for (const { code, opening } of LINES) {
    const since = row.lastError.startsWith(opening) ? row.lastError.slice(opening.length) : '';
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(since)) return { code, since };
  }
  return null;
}
