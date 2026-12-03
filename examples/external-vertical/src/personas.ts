import type { DevPersona } from '@substrat-run/dev-issuer';

/**
 * The local dev cast — the ONE list the issuer and this vertical agree on.
 *
 * `npm run dev` starts `@substrat-run/dev-issuer` pointed at this file: a real OpenID
 * Connect provider whose only shortcut is that `/authorize` lists these names instead of
 * asking for a password. The sample world (`src/world.ts`) seats the same array: each `sub`
 * is linked to a principal of its own, holding the `role` it names. Neither side holds a copy
 * of the other.
 *
 * Nothing here is a bypass. The issuer asserts a subject and the identity directory maps it to
 * a principal — the two steps a deployed instance performs against a real issuer — so the
 * login you exercise locally is the one a deployment runs.
 *
 * The import above is type-only, so nothing from the issuer is bundled into the worker.
 */
export const PERSONAS: DevPersona[] = [
  { sub: 'dev|ada', name: 'Ada', email: 'ada@acme.test', note: 'member — may write notes', role: 'member' },
  { sub: 'dev|bo', name: 'Bo', email: 'bo@acme.test', note: 'signed in, holds no role — denied' },
];
