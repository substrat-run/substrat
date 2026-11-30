import type { DevPersona } from '@substrat-run/dev-issuer';

/**
 * The local dev cast — the ONE place the issuer and this vertical agree on who exists.
 *
 * `pnpm dev` starts `@substrat-run/dev-issuer` pointed at this file, and the kernel's
 * `seatWorld` reads the same array (through `./world.ts`) to give each persona a principal,
 * its `role` and the identity link its `sub` signs in by. Cleo lives in a second tenant
 * (`elsewhere`), which is the whole point of her: signing in as Cleo lands somewhere else
 * entirely, and no amount of guessing a list id reaches back.
 *
 * Locally, `substrat serve` runs Todo's generated entry and seats this same world in its one
 * scope, so only the home cast is seated: Cleo signs in, joins as anyone new does, and sees none
 * of their lists. The node harness (`seed.ts`, the Notes pair) builds her second tenant.
 * The login is the hosted round-trip either way, worth getting right rather than faking.
 */
export const PERSONAS: DevPersona[] = [
  { sub: 'dev|ada', name: 'Ada', email: 'ada@example.com', note: 'admin · decides who may use plugins', role: 'admin' },
  { sub: 'dev|bjorn', name: 'Björn', email: 'bjorn@example.com', note: 'member · same tenant as Ada', role: 'member' },
  {
    sub: 'dev|cleo',
    name: 'Cleo',
    email: 'cleo@example.com',
    note: 'member · a different tenant',
    role: 'member',
    elsewhere: true,
  },
];

/** The identity pool these logins belong to (K-23). Central: one issuer, both demo tenants. */
export const DEV_PROVIDER = 'oidc:dev-issuer';
