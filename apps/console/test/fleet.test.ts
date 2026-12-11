import { describe, expect, it } from 'vitest';
import { AUTO_ADMISSION_NOTE } from '@substrat-run/contracts';
import type { VerticalVersion } from '@substrat-run/contracts';
import {
  admissionLabel,
  admissionTone,
  awaitingStaffVouch,
  canReprovision,
  pauseAction,
  reprovisionedDetail,
  effectiveAdmission,
  type EffectiveStatus,
} from '../src/lib/fleet';

const ALL_STATUSES: EffectiveStatus[] = [
  'provisioning',
  'active',
  'suspended',
  'archiving',
  'archived',
  'reaped',
  'suspended-via-tenant',
];

/**
 * Re-running a provision is a REPAIR, not a transition — the lever for a scope that is
 * stuck rather than in the wrong state. Two shapes of stuck: the #332 lockout (roles
 * projected, zero tuples, every login denied) and an install that predates something its
 * vertical now mints for itself at provision, which no other path can deliver because
 * provision runs at install and never again.
 */
describe('canReprovision', () => {
  const withVertical = { vertical: 'ticket0' };

  it('is offered wherever there is live storage to provision into', () => {
    for (const status of ['provisioning', 'active', 'suspended', 'suspended-via-tenant'] as const) {
      expect(canReprovision(withVertical, status)).toBe(true);
    }
  });

  /**
   * An archived scope's DO is dormant and a reaped one's is gone; `archiving` is
   * mid-flight. Repairing any of them means restoring first, so offering the button
   * there would be offering a failure.
   */
  it('is not offered where there is nothing to provision into', () => {
    for (const status of ['archived', 'reaped', 'archiving'] as const) {
      expect(canReprovision(withVertical, status)).toBe(false);
    }
  });

  it('is never offered for a scope with no vertical — there is no hook to re-run', () => {
    for (const status of ALL_STATUSES) {
      expect(canReprovision({ vertical: null }, status)).toBe(false);
    }
  });
});

describe('pauseAction', () => {
  it('offers only the transition the server takes, and none for a cascade: its lever is the tenant', () => {
    expect(ALL_STATUSES.map((s) => [s, pauseAction(s)]).filter(([, a]) => a)).toEqual([
      ['active', 'suspend'],
      ['suspended', 'unsuspend'],
    ]);
  });
});

/**
 * The publish seam's console half (marketplace-publish.md §5). A private vertical's push
 * self-admits, so `admission` alone reports every such version as `admitted` — while
 * `setVerticalListed` refuses exactly those, because the note records that no human ever
 * read the code that listing would expose to every tenant.
 *
 * Both halves of that gap are pinned here: the badge must not claim a vouch that does not
 * exist, and the action that creates one must be offered precisely when it would work.
 * The live case this was filed for: substrat-9yjbbn/auth-server sat admitted + promoted +
 * unlistable, and the console rendered a green badge, no button, and — on List — a bare
 * `internal error`.
 */
describe('admission — admitted is not the same as vouched for', () => {
  const version = (
    admission: VerticalVersion['admission'],
    admissionNote: string | null = null,
  ): Pick<VerticalVersion, 'admission' | 'admissionNote'> => ({ admission, admissionNote });

  it('separates an auto-admission from a staff one', () => {
    expect(effectiveAdmission(version('admitted', AUTO_ADMISSION_NOTE))).toBe('auto-admitted');
    // A staff admit CLEARS the note — that cleared note is the whole record of the vouch.
    expect(effectiveAdmission(version('admitted', null))).toBe('admitted');
  });

  it('leaves pending and rejected alone, note or no note', () => {
    // Only `admitted` is ambiguous. A rejected version carries its reason in the same
    // field, and must never be read as an auto-admission.
    expect(effectiveAdmission(version('pending'))).toBe('pending');
    expect(effectiveAdmission(version('rejected', 'digest looked wrong'))).toBe('rejected');
    expect(effectiveAdmission(version('rejected', AUTO_ADMISSION_NOTE))).toBe('rejected');
  });

  it('offers the vouch exactly when a staff admit would change something', () => {
    // The console's rule for rendering the button. `admitVersion` is a no-op on an
    // already-vouched version and refuses a rejected one, so offering it there would be a
    // button whose only outcome is nothing or a 409.
    expect(awaitingStaffVouch(version('admitted', AUTO_ADMISSION_NOTE))).toBe(true);
    expect(awaitingStaffVouch(version('admitted', null))).toBe(false);
    expect(awaitingStaffVouch(version('pending'))).toBe(false);
    expect(awaitingStaffVouch(version('rejected', 'no'))).toBe(false);
  });

  it('reads as a state, not a problem', () => {
    // An auto-admitted version serves its own tenant fine; only publication is withheld.
    // Warning tone would put it beside `pending`, which IS blocking someone.
    expect(admissionTone('auto-admitted')).toBe('info');
    expect(admissionTone('pending')).toBe('warning');
    expect(admissionTone('admitted')).toBe('success');
    expect(admissionTone('rejected')).toBe('danger');
  });

  it('never labels an auto-admission plain "Admitted"', () => {
    // The regression that started this: the operator read "admitted" and had no reason to
    // expect List to fail.
    expect(admissionLabel('auto-admitted')).toBe('Auto-admitted');
    expect(admissionLabel('admitted')).toBe('Admitted');
    expect(admissionLabel('pending')).toBe('Pending');
  });
});

describe('reprovisionedDetail (#2263)', () => {
  it('an ownerless answer never claims the owner, entitlements or links were re-delivered', () => {
    const line = reprovisionedDetail('acme', { owner: null });
    expect(line).toMatch(/declared grants seated; owner, entitlements and identity links NOT re-sourced/);
    expect(line).not.toMatch(/re-delivered/);
  });

  it('twin: an answer with an owner says what the full reconcile re-delivered', () => {
    expect(reprovisionedDetail('acme', { owner: 'p-1' })).toMatch(/entitlements, identity links and the app's own provision hook re-delivered/);
  });
});
