/**
 * Tock's sample world (#3108, #3378): Fjord Audio's cast. Node-free, because it is not only the
 * local run's: the kernel's `seatWorld` runs it under `substrat serve` and in a hosted seeded
 * preview alike, and does the platform's half itself (a principal per persona, its role, the
 * identity link its `sub` signs in by).
 *
 * Roles are the whole of the permission story here, as in `seed.ts`: every permission is held
 * workspace-wide or not at all, so there is no record to build and no shape to grant. A run
 * starts from a file somebody uploads (`sample/` holds some).
 *
 * Petra admins another publisher (`elsewhere`), so a one-scope run does not seat her, and signing
 * in she is a stranger to Fjord: the first stranger takes its unclaimed owner seat, as on a new
 * install, and anyone after is turned away. The node harness seats her workspace as a tenant of
 * its own, for the isolation scenario.
 */
import type { SeedWorld, WorldPersona } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';

/** Each persona's role, as `seed.ts` assigns it. */
const SEATING: Record<string, Pick<WorldPersona, 'role' | 'elsewhere'>> = {
  'dev|ines': { role: 'admin' },
  'dev|tomas': { role: 'analyst' },
  'dev|wren': { role: 'viewer' },
  'dev|petra': { role: 'admin', elsewhere: true },
};

export const WORLD: SeedWorld = {
  personas: PERSONAS.map((p): WorldPersona => ({ ...p, ...SEATING[p.sub] })),
};
