import { verticalSlug } from './ids.js';

/**
 * A per-app rollout setting, read one way by every worker that takes one: the router's
 * `STORE_PROOF_ATTESTED` (K-64). K-58's own settings had this form and are gone.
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
