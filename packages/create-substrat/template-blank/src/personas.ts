import type { DevPersona } from '@substrat-run/dev-issuer';

/**
 * The local dev cast — the ONE place the issuer and this app agree on who exists. `pnpm dev`
 * starts `@substrat-run/dev-issuer` pointed at this file: a real OpenID Connect provider whose
 * only shortcut is that `/authorize` lists names instead of asking for a password. Nothing here
 * is a bypass: the issuer asserts a subject and the identity directory maps it to a principal,
 * the same two steps a deployed instance performs against a real issuer.
 *
 * `role` is the role key each person holds. Add or rename people freely, and keep the `sub`
 * values stable: they end up in an identity directory that outlives a restart.
 */
export const PERSONAS: DevPersona[] = [
  { sub: 'dev|ada', name: 'Ada', email: 'ada@example.test', note: 'owner', role: 'owner' },
  // Signed in, but holds no role: the person every denial is proved against.
  { sub: 'dev|bo', name: 'Bo', email: 'bo@example.test', note: 'no role' },
];

/** The identity pool these logins belong to (K-23). */
export const DEV_PROVIDER = 'oidc:dev-issuer';
