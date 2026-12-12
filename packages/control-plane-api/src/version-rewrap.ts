/**
 * The staff re-wrap (#3374 decision (c), Q2 = A; K-58 rollout step 7): what it would do to one of a
 * vertical's serving scripts, judged from the script's capability record and what this control plane
 * gives an upload now.
 *
 * A version never rebuilt makes its up-calls with the shared credential, and so holds the credential's
 * retirement back. The re-wrap re-serves the version onto its own serving script, in place, with the
 * current platform entry and two values minted for that script alone where the shared ones were. The
 * entry hands the version's own legacy checks those values on every request an envelope proves, and the
 * control plane accepts the platform one only for the scopes that script serves
 * (`platformCallRefusalFor` in the control plane). A script holding values of its own refuses every
 * request no envelope proves, so nothing is re-wrapped that would not verify one.
 *
 * The vertical's serving scripts are re-wrapped (the current one and each earlier major's), and since row
 * 11 step 1b every version's own script a live scope runs on (a preview, or an install never moved onto
 * the serving script), as the fleet walk finds them: that one is uploaded again onto itself, in place, as
 * its push uploaded it, and nothing about its version, scopes or serving moves. A named environment's
 * script is not reached here: its next serve gives it values of its own where the withdrawal names the app.
 */
import type { WireAuthRecord } from '@substrat-run/contracts';
import { WIRE_ENVELOPE_VERSION } from '@substrat-run/contracts/wire-signing';
import { wireUploadGiven, type WireUploadSettings } from './wire-upload.js';

/**
 * - `would-rewrap`: a dry run's answer for a script the re-wrap is for.
 * - `already`: its record holds values of its own.
 * - `not-needed`: its record says its bundle makes no up-call with the shared credential (rebuilt).
 * - `no-record`: what it carries is unknown; walk the fleet first.
 * - `no-lists`: this control plane would give it no key lists, so it could verify no envelope.
 * - `no-nonce-store`: its record says its bundle keeps no nonces, so a call that changes state would
 *   reach its own check with the shared value and be refused: it is pushed again instead.
 */
export type RewrapPlan = 'would-rewrap' | 'already' | 'not-needed' | 'no-record' | 'no-lists' | 'no-nonce-store';

/** One serving script, as the re-wrap answers for it. */
export interface RewrapScript {
  readonly deploymentRef: string;
  readonly versionId: string;
  /** The earlier major it serves, for an earlier major's script. */
  readonly earlierMajor?: number;
  /** Set on a version's own script, which a scope runs on without a serving script (row 11 step 1b). */
  readonly versionScript?: true;
  readonly action: RewrapPlan | 'rewrapped' | 'failed';
  /** Why it failed, when it did. Never a value. */
  readonly reason?: string;
}

/** What applying the re-wrap assumes, stated on every answer: nothing here can check it. */
export const REWRAP_PRECONDITION =
  'a re-wrapped script refuses every request no envelope proves: apply only once the router and the control plane sign every call they make to it';

export async function rewrapPlanOf(
  settings: WireUploadSettings | undefined,
  script: { readonly vertical: string; readonly deploymentRef: string },
  record: WireAuthRecord | undefined,
): Promise<RewrapPlan> {
  if (!record) return 'no-record';
  if (record.perDeployment) return 'already';
  if (record.upCalls !== undefined && record.upCalls.length === 0) return 'not-needed';
  if (record.nonceStore !== 1) return 'no-nonce-store';
  // The upload carries the current entry, so the lists are what decides; the upload judges again.
  const given = await wireUploadGiven(settings, { ...script, entry: { envelope: WIRE_ENVELOPE_VERSION, entrySkipped: null } });
  return given.record.withheld === null ? 'would-rewrap' : 'no-lists';
}
