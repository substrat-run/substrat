import { SUPPORT_GRANT_MAX_DAYS, SUPPORT_GRANT_REACH_BACK_DAYS } from '@substrat-run/contracts';

/**
 * D-92 Q3: a support grant, as the team that gives it sees it. The team's admin lets one app's
 * developer read the team's traces through that app, for a time it picks, over requests no older
 * than it picks. The grant ends on its own; the admin may end it sooner.
 *
 * The plane is the gate: these helpers only draw the form and the list. A window the plane would
 * refuse (longer than its ceiling, reaching back further) is not offered.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/**
 * The plane judges a grant's window against its own clock when the request arrives, which is later
 * than the browser's now and may disagree with it. A ceiling preset at exactly the limit would be
 * refused by that difference, so each one stops this far short of it; its label stays the round number.
 */
export const CEILING_SLACK_MS = 10 * 60_000;

/** How long a grant lasts from now. The longest is the plane's ceiling. */
export const LASTS: readonly { value: string; label: string; ms: number }[] = [
  { value: '1h', label: '1 hour', ms: HOUR },
  { value: '24h', label: '24 hours', ms: DAY },
  { value: '3d', label: '3 days', ms: 3 * DAY },
  { value: `${SUPPORT_GRANT_MAX_DAYS}d`, label: `${SUPPORT_GRANT_MAX_DAYS} days`, ms: SUPPORT_GRANT_MAX_DAYS * DAY - CEILING_SLACK_MS },
];

/** How far back from now the developer may read. The furthest is the plane's limit. */
export const REACHES: readonly { value: string; label: string; ms: number }[] = [
  { value: '1h', label: 'The last hour', ms: HOUR },
  { value: '24h', label: 'The last 24 hours', ms: DAY },
  { value: '3d', label: 'The last 3 days', ms: 3 * DAY },
  { value: `${SUPPORT_GRANT_REACH_BACK_DAYS}d`, label: `The last ${SUPPORT_GRANT_REACH_BACK_DAYS} days`, ms: SUPPORT_GRANT_REACH_BACK_DAYS * DAY - CEILING_SLACK_MS },
];

/** The grant's window from the two picks: `readsFrom` back from now, `expiresAt` ahead of it. */
export function grantWindow(nowMs: number, reach: string, lasts: string): { readsFrom: string; expiresAt: string } {
  const back = REACHES.find((r) => r.value === reach) ?? REACHES[1]!;
  const ahead = LASTS.find((l) => l.value === lasts) ?? LASTS[1]!;
  return { readsFrom: new Date(nowMs - back.ms).toISOString(), expiresAt: new Date(nowMs + ahead.ms).toISOString() };
}

export type GrantState = 'live' | 'revoked' | 'expired';

/** Whether a grant still lets the developer read. A revoked grant says so even after it would have expired. */
export function grantState(grant: { expiresAt: string; revokedAt: string | null }, nowMs: number): GrantState {
  if (grant.revokedAt) return 'revoked';
  return Date.parse(grant.expiresAt) > nowMs ? 'live' : 'expired';
}

/**
 * The address the developer opens. It carries the granting team's id and the grant's, and no
 * team slug: the link is opened in the developer's own team, which the dashboard puts in front.
 */
export function supportTracePath(grantorTeamId: string, grantId: string): string {
  return `/support-trace?grantor=${encodeURIComponent(grantorTeamId)}&grant=${encodeURIComponent(grantId)}`;
}

/**
 * The time the developer types, read as an instant. An ISO instant is taken as it is; a date and
 * time with no zone (`2026-12-17 09:30`) is read as UTC, because the trace is stored in UTC and a
 * time the customer reported is most often copied from a log line. Null for anything else.
 */
export function readInstant(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(t);
  const ms = Date.parse(zoned ? t : `${t.replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? ms : null;
}
