import { SECRET_SETTING_PRESENT, signInSetupOf, type SignInSetup } from '@substrat-run/contracts';
import { issuerRefusal } from '@substrat-run/oidc-rp/discovery';
import type { AppAuthView, AppEnvView } from './api';

/**
 * One app's sign-in setup from the two reads its Settings page already makes (#3462): the
 * Environment view (declared settings and stored values) and the Identity choice. The rule is
 * the one the Apps table's verdict is judged by on the server, `signInSetupOf`, with the same
 * issuer rule the running app applies (`issuerRefusal`), so the card and the row cannot
 * disagree about the same app.
 */
export function signInSetupFromViews(env: Pick<AppEnvView, 'spec' | 'values'>, auth: AppAuthView['auth']): SignInSetup {
  // A secret setting comes back without its value; that it is set is what counts.
  const delivered = Object.fromEntries(
    env.values.flatMap((v) => (v.value ? [[v.key, v.value]] : v.hasValue ? [[v.key, SECRET_SETTING_PRESENT]] : [])),
  );
  return signInSetupOf({ envSpec: env.spec, delivered, identity: auth, issuerRefusal });
}

/**
 * What the Identity card's status line says, from the Identity choice and the judged setup
 * (null when the Environment read has not answered: loading, or failed).
 *
 * - `issuer`: an issuer is wired here and the app accepts it.
 * - `environment`: none is wired here, and the issuer set under Environment signs people in.
 * - `builtin`: none is wired, and the vertical's sign-in is its own.
 * - `unknown`: none is wired, and whether the app has a sign-in of its own was not read. Never
 *   `builtin`: an app with no sign-in of its own, read as having one, is the healthy-looking
 *   state #3462 is about.
 * - `unconfigured`: nobody can sign in; the card shows the reason and the remedy instead.
 */
export type IdentitySummary = 'issuer' | 'environment' | 'builtin' | 'unknown' | 'unconfigured';

export function identitySummary(auth: AppAuthView['auth'], setup: SignInSetup | null): IdentitySummary {
  if (setup?.state === 'unconfigured') return 'unconfigured';
  if (auth) return 'issuer';
  if (!setup) return 'unknown';
  return setup.state === 'configured' ? 'environment' : 'builtin';
}
