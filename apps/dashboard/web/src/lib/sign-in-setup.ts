import { SECRET_SETTING_PRESENT, signInSetupOf, type SignInSetup } from '@substrat-run/contracts';
import type { AppAuthView, AppEnvView } from './api';

/**
 * One app's sign-in setup from the two reads its Settings page already makes (#3462): the
 * Environment view (declared settings and stored values) and the Identity choice. The rule is
 * the one the Apps table's verdict is judged by on the server, `signInSetupOf`, so the card and
 * the row cannot disagree about the same app.
 */
export function signInSetupFromViews(env: Pick<AppEnvView, 'spec' | 'values'>, auth: AppAuthView['auth']): SignInSetup {
  // A secret setting comes back without its value; that it is set is what counts.
  const delivered = Object.fromEntries(
    env.values.flatMap((v) => (v.value ? [[v.key, v.value]] : v.hasValue ? [[v.key, SECRET_SETTING_PRESENT]] : [])),
  );
  return signInSetupOf({ envSpec: env.spec, delivered, identity: auth });
}
