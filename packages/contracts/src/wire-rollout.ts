import { verticalSlug } from './ids.js';

/**
 * K-58's per-app rollout setting, read one way by every worker that takes one: the signers'
 * withholding of the legacy headers (`WIRE_LEGACY_WITHHOLD`). The uploader's key lists and the
 * credential withdrawal had one too (`WIRE_KEYS_ROLLOUT`, `WIRE_CREDENTIAL_WITHDRAW`); every upload is
 * given the lists now, and values of its own wherever its script can hold them. Here, rather than in the control plane's
 * package, because the router reads it too.
 */
export type WireRollout =
  | { readonly kind: 'off' }
  | { readonly kind: 'canary'; readonly vertical: string }
  | { readonly kind: 'fleet' };

const CANARY = 'canary:';

/**
 * The rollout setting's one reading. Unset, empty or `off` is off; `fleet` is every deployment;
 * `canary:<vertical>` is one vertical, named as the registry names it. Anything else is refused
 * with the reason, a second vertical in a canary included: the RFC's canary is one, before the rest.
 */
export function wireRolloutOf(value: unknown): WireRollout | { readonly refused: string } {
  if (value === undefined || value === null) return { kind: 'off' };
  if (typeof value !== 'string') return { refused: 'the rollout setting is not text' };
  const text = value.trim();
  if (text === '' || text === 'off') return { kind: 'off' };
  if (text === 'fleet') return { kind: 'fleet' };
  if (!text.startsWith(CANARY)) return { refused: 'the rollout setting is `off`, `canary:<vertical>` or `fleet`' };
  const vertical = text.slice(CANARY.length).trim();
  if (/[,\s]/.test(vertical)) return { refused: 'a canary names one app' };
  if (!verticalSlug.safeParse(vertical).success) return { refused: 'a canary names an app by its registry slug' };
  return { kind: 'canary', vertical };
}

/**
 * K-58 step 7, the signers' `legacy` flag (RFC wire-signing §3.3, §9), per app: whether a signer
 * sends a deployment of `vertical` its calls and routes on the envelope alone, with no shared legacy
 * credential beside it (`WIRE_LEGACY_WITHHOLD`: `off`, `canary:<app>` or `fleet`; off by default).
 *
 * A request the signer cannot sign is then refused and never sent, so withholding never turns into an
 * unsigned request. A refused value withholds nothing and says why, so a typo keeps every deployment
 * on the legacy headers rather than cutting off one it did not name; the caller warns that it did. A
 * call site passes the app's registry slug (`acme/crm`), never a script or deployment name, since that
 * is what the setting names. Naming an app is a person's step, once the wire readiness report shows
 * every script of it verifies with values of its own.
 */
export function wireLegacyWithheldFor(value: unknown, vertical: string | null | undefined): { readonly withhold: boolean; readonly refused?: string } {
  const setting = wireRolloutOf(value);
  if ('refused' in setting) return { withhold: false, refused: setting.refused };
  if (!vertical) return { withhold: false };
  return { withhold: setting.kind === 'fleet' || (setting.kind === 'canary' && setting.vertical === vertical) };
}
