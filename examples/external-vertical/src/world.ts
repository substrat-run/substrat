/**
 * The sample world: who is in it, as `src/personas.ts` lists them. `substrat serve` seats it in
 * the one scope it provisions, and a seeded preview of the deployed app seats the same people.
 * The platform does the seating itself — a principal per persona, its `role`, and the identity
 * link its `sub` signs in by — so there is nothing for this vertical to build: nobody starts with
 * a note.
 */
import type { SeedWorld } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';

export const WORLD: SeedWorld = { personas: PERSONAS };
