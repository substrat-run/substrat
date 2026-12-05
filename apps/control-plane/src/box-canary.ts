/**
 * #3464: whether the control plane's host proves its SecretBox holds the directory's key before every
 * seal (`BOX_CANARY`, kernel `secret-box-canary.ts`), and how a directory with no canary is seeded.
 *
 * Unset or `off` is off, so a deploy changes nothing until the switch is set. `fresh-only` and
 * `adopt-oldest` are the two seeding modes; which one a directory that already holds sealed secrets
 * takes is the owner's choice, so there is no shorthand for "on". Any other value is logged and read
 * as `off`: a typo must not start refusing every seal, which would stop every connection being
 * stored and every lake batch with personal data being shipped.
 */
import { SECRET_BOX_CANARY_MODES, type SecretBoxCanaryMode } from '@substrat-run/kernel';

export function boxCanaryOf(raw: string | undefined, warn: (message: string) => void = console.warn): SecretBoxCanaryMode {
  const value = raw?.trim().toLowerCase();
  if (value === undefined || value === '') return 'off';
  if ((SECRET_BOX_CANARY_MODES as readonly string[]).includes(value)) return value as SecretBoxCanaryMode;
  warn(`BOX_CANARY '${raw}' is not off, fresh-only or adopt-oldest; read as off, so no seal is refused for it`);
  return 'off';
}
