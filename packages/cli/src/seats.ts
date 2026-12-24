/**
 * `substrat scope seats <scopeId>` and `substrat scope unseat <scopeId> --principal <id> --role <key>`
 * (#3721): who holds which role in an app's scope, and the take-back of ONE named seat.
 *
 * The case it exists for: a release declares a role `holder: 'system'`, and an install seated that
 * role before holders were recorded (#2480), so the preview or promote is refused until the seat is
 * taken back. A host principal the app's own provision hook seats is seated again by that hook once
 * the release is admitted.
 *
 * Every rule stays the plane's (staff only, never the owner of record's last seat, audited). This
 * end adds one of its own: `unseat` reads the seats and prints them before it takes one, and takes
 * nothing when the seat it was told to take is not in what it read. There is no bulk form.
 */
import { principalId, type RoleSeat, type RoleSeatTakeBack } from '@substrat-run/contracts';
import type { ControlPlaneError } from '@substrat-run/control-plane-client';
import { bodyOrStatus, planeFor, viaPlane } from './plane.js';
import { failureMessage } from './problem.js';

export interface SeatTarget {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
}

const refusing = (verb: string) => (e: ControlPlaneError) =>
  new Error(failureMessage(`scope ${verb} refused`, e.status, bodyOrStatus(e)));

export const readSeats = async (t: SeatTarget): Promise<RoleSeat[]> =>
  (await viaPlane(() => planeFor(t.controlPlaneUrl, t.header).listRoleSeats(t.tenantId, t.scopeId), refusing('seats'), t)).seats;

const HOLDER: Record<RoleSeat['holder'], string> = {
  person: 'person',
  system: 'system',
  unrecorded: 'unrecorded (before #2480)',
  none: 'no definition',
};

/** The seats as a table, narrowed to `role` when given. */
export function formatSeats(seats: readonly RoleSeat[], role?: string): string[] {
  const shown = role === undefined ? seats : seats.filter((s) => s.roleKey === role);
  if (shown.length === 0) return [role === undefined ? 'no role seat in this scope' : `no seat in role '${role}' in this scope`];
  const rows = shown.map((s) => [s.principal, s.roleKey, HOLDER[s.holder], s.owner ? 'owner' : '']);
  const width = (i: number) => Math.max(...[['principal', 'role', 'holder', ''], ...rows].map((r) => r[i]!.length));
  const line = (r: string[]) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(width(i)))).join('  ').trimEnd();
  return [line(['principal', 'role', 'holder', '']), ...rows.map(line)];
}

/**
 * Read the seats, print the role's, and take back the one named. Refuses before any write when the
 * principal holds no seat in that role in what was read.
 */
export async function unseat(
  t: SeatTarget,
  seat: { principal: string; roleKey: string; systemHeld?: true },
  log: (line: string) => void = console.log,
): Promise<RoleSeatTakeBack & { operationId: string; auditWarning?: string }> {
  const principal = principalId.parse(seat.principal);
  const seats = await readSeats(t);
  for (const line of formatSeats(seats, seat.roleKey)) log(line);
  const read = seats.find((s) => s.principal === principal && s.roleKey === seat.roleKey);
  if (!read) {
    throw new Error(`${principal} holds no seat in role '${seat.roleKey}' in scope ${t.scopeId}: nothing was taken back`);
  }
  const taken = await viaPlane(
    () =>
      planeFor(t.controlPlaneUrl, t.header).takeBackRoleSeat(t.tenantId, t.scopeId, {
        principal,
        roleKey: seat.roleKey,
        ...(seat.systemHeld ? { systemHeld: true as const } : {}),
      }),
    refusing('unseat'),
    t,
  );
  if (read.holder === 'unrecorded') {
    // The one case the window matters: under the release the scope runs now, the app's provision
    // hook seats its host principal in this role again at the next reconcile.
    log(
      `  ⚠ '${seat.roleKey}' records no holder (before #2480): if the app's own provision hook seats this principal, the next reconcile ` +
        'seats it again under the release the scope runs now. Run the preview or promote that needed it gone next.',
    );
  }
  return taken;
}
