import type { DevPersona } from '@substrat-run/dev-issuer';

/**
 * The local dev cast — the ONE place the issuer and this vertical agree on who exists.
 *
 * `pnpm dev` starts `@substrat-run/dev-issuer` pointed at this file, so the picker shows
 * exactly these people; `linkDevPersonas` reads the same array and binds each `sub` to a
 * principal in the identity directory. Neither side holds a copy of the other's list.
 *
 * Nothing here is a bypass. The issuer asserts a subject and the directory maps it to a
 * principal — the same two steps a hosted storefront performs against a real issuer. Only
 * the issuer differs, and it differs by configuration.
 *
 * The `sub` values are stable strings rather than generated ids because they are written
 * into a directory that outlives the process: a link in `.data` from last week must still
 * name the same person today.
 */
export const PERSONAS: DevPersona[] = [
  { sub: 'dev|astrid', name: 'Astrid Kallkälla', email: 'astrid@kallkalla.se', note: 'shop-admin · hela butiken' },
  { sub: 'dev|gustav', name: 'Gustav (lager)', email: 'gustav@kallkalla.se', note: 'warehouse · lager och plock' },
  { sub: 'dev|elin', name: 'Elin – Café Pascal', email: 'elin@cafepascal.se', note: 'kund · ser bara sina egna ordrar' },
  { sub: 'dev|otto', name: 'Otto – Kontoret', email: 'otto@kontoret.se', note: 'kund · ser bara sina egna ordrar' },
];

// No self-service shopper persona: the generated entry's door admits a signed-in stranger only
// by the owner seat, an invite or a verified address, so a new visitor signing in would take the
// open owner seat rather than become a shopper. Open sign-up is not carried yet (#3378).

/** Which seeded principal each persona IS — the key into `ShopWorld`. */
export const PERSONA_PRINCIPALS: Record<string, 'astrid' | 'gustav' | 'elin' | 'otto'> = {
  'dev|astrid': 'astrid',
  'dev|gustav': 'gustav',
  'dev|elin': 'elin',
  'dev|otto': 'otto',
};
