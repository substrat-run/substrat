/**
 * `substrat billing not-billable show | set | end` — staff's mark that the platform does not bill a team
 * (D-88 amendment, proposed, #3186). A marked team, and every tenant it pays for, is never refused a
 * change, held, paused, asked for a card or charged, for every month the mark touches. Only staff set
 * and end it: every rule is the plane's, and a refusal is printed as the plane worded it.
 */
import type { NotBillableInput, NotBillableReading } from '@substrat-run/contracts';
import type { ControlPlaneError } from '@substrat-run/control-plane-client';
import { bodyOrStatus, planeFor, viaPlane } from './plane.js';
import { failureMessage } from './problem.js';
import type { EntitlementTarget } from './entitlements.js';

const refusing = (verb: string) => (e: ControlPlaneError) =>
  new Error(failureMessage(`billing not-billable ${verb} refused`, e.status, bodyOrStatus(e)));

export const readNotBillable = (t: EntitlementTarget): Promise<NotBillableReading> =>
  viaPlane(() => planeFor(t.controlPlaneUrl, t.header).readNotBillable(t.tenantId), refusing('show'), t);

export const markNotBillable = (t: EntitlementTarget, input: NotBillableInput): Promise<NotBillableReading> =>
  viaPlane(() => planeFor(t.controlPlaneUrl, t.header).markNotBillable(t.tenantId, input), refusing('set'));

export const endNotBillable = (t: EntitlementTarget): Promise<NotBillableReading> =>
  viaPlane(() => planeFor(t.controlPlaneUrl, t.header).endNotBillable(t.tenantId), refusing('end'));

/** `--reason` and `--until` as the body; the reason is required here so a typo never reaches the plane. */
export function notBillableInputOf(flags: { reason?: string; until?: string }): NotBillableInput {
  if (!flags.reason?.trim()) throw new Error('--reason is required: say why this team is not billed');
  return flags.until === undefined ? { reason: flags.reason } : { reason: flags.reason, until: flags.until };
}

/** The lines the three subcommands print. */
export function formatNotBillable(reading: NotBillableReading): string {
  const m = reading.mark;
  if (!m) return `${reading.tenantId}  billed (not marked)`;
  const ends = m.until === null ? 'no end date' : m.live ? `ends ${m.until}` : `ended ${m.until}; this month stays unbilled`;
  return [
    `${reading.tenantId}  NOT BILLED  ${ends}`,
    `  reason  ${m.reason ?? '-'}`,
    `  set by  ${m.setBy ?? '-'}${m.setAt ? ` at ${m.setAt}` : ''}`,
    ...(m.endedBy ? [`  ended by  ${m.endedBy}${m.endedAt ? ` at ${m.endedAt}` : ''}`] : []),
  ].join('\n');
}
