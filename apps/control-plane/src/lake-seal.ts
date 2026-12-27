import { secretBoxFor } from './secret-box.js';

/**
 * #3464 (K-37 limit 6): whether the drain seals each event's personal data under its subject's
 * key on the way to the lake (`LAKE_PAYLOAD_SEAL`). Read by the pass and by a scope's kicked
 * drain alike, so the two paths that ship to the stream cannot disagree.
 *
 * Unset seals (K-74: sealing is the switch's default since production ran with it on, and its
 * census after the instant counted no clear copy). `off` is the one escape, and ships payloads in
 * the clear as before. Any other value is logged and read as sealed: this switch guards personal
 * data, and sealing costs no reader anything (the lake gateway returns no payload), so a typo errs
 * toward the erasure reaching the lake rather than toward plaintext.
 *
 * The answer does not depend on whether the control plane holds the wrapping key, and must not:
 * a deployment with no key reads sealed here, and its host's unconfigured box then refuses every
 * seal, so a batch carrying personal data ships and stamps nothing and the scope's lake waits
 * (an `event-drain` error each pass) until the key is set or the switch is `off`. Never clear for
 * want of a key.
 */
export function lakePayloadSealOf(raw: string | undefined, warn: (message: string) => void = console.warn): boolean {
  const value = raw?.trim().toLowerCase();
  if (value === 'off') return false;
  if (value !== undefined && value !== '' && value !== 'on') {
    warn(`LAKE_PAYLOAD_SEAL '${raw}' is not on or off; read as on, so the lake's payloads are sealed`);
  }
  return true;
}

/**
 * What this control plane does with lake payloads, for staff, since the setting itself cannot be read
 * back: whether it seals (`lakePayloadSealOf`), whether it holds a wrapping key of the right size, with
 * neither its id nor the canary checked (whether it is the directory's key is the canary preflight's
 * answer), and whether the setting's value was one it knows (an unknown one reads as sealed). Never the
 * value, never the key or its id. Sealing with no key ships nothing and the lake waits, so `sealing` without `wrappingKey` is a
 * lake that is not being written.
 */
export interface LakeSealState {
  readonly sealing: boolean;
  readonly wrappingKey: boolean;
  readonly valueKnown: boolean;
}

export function lakeSealStateOf(env: { LAKE_PAYLOAD_SEAL?: string; SECRET_BOX_KEY?: string; SECRET_BOX_KEY_ID?: string }): LakeSealState {
  const value = env.LAKE_PAYLOAD_SEAL?.trim().toLowerCase();
  let wrappingKey: boolean;
  try {
    wrappingKey = secretBoxFor(env) !== undefined;
  } catch {
    // A key that does not decode to 32 bytes seals nothing either. A key of the right size reads true
    // whatever its id, and whether or not it is the directory's key.
    wrappingKey = false;
  }
  return {
    sealing: lakePayloadSealOf(env.LAKE_PAYLOAD_SEAL, () => {}),
    wrappingKey,
    valueKnown: value === undefined || value === '' || value === 'on' || value === 'off',
  };
}
