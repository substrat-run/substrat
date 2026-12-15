import type { DevPersona } from '@substrat-run/dev-issuer';

/**
 * The local dev cast: the one place the dev issuer and this vertical agree on who exists.
 *
 * Visitors are not here. They are nobody: they act as the `besokare` service account the door
 * mints, with a dialog key in a cookie. These are the people who sign IN: staff, and the visitor
 * after they log in to save their draft.
 */
export const PERSONAS: DevPersona[] = [
  { sub: 'dev|stina', name: 'Stina', email: 'stina@substrat.test', note: 'Substrat staff: counters only', role: 'start-personal' },
  { sub: 'dev|ada', name: 'Ada', email: 'ada@verkstad.test', note: 'a visitor who signs in to claim her draft', role: 'utkastagare' },
  { sub: 'dev|bo', name: 'Bo', email: 'bo@annat.test', note: 'another signed-in person: must not claim Ada’s draft', role: 'utkastagare' },
  // The other install, so the cross-tenant denial has someone to be turned away as.
  { sub: 'dev|rut', name: 'Rut', email: 'rut@acme.test', note: 'staff at a DIFFERENT install (acme)', role: 'start-personal', elsewhere: true },
];

/** The identity pool these logins belong to: one issuer serves both installs. */
export const DEV_PROVIDER = 'oidc:dev-issuer';
