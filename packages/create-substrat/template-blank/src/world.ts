/**
 * The app's sample world: who is in it (`src/personas.ts`), and what they start with. Node-free,
 * because it is not only the dev server's: `seatWorld` runs it there, and a seeded preview of the
 * deployed app runs it in the worker. The platform seats a principal per persona, its `role` and
 * the identity link its `sub` signs in by. Records are made through the operations, never raw
 * SQL, so a seed runs the same checks and emits the same events the app does. None yet: the app starts empty.
 */
import type { SeedWorld } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';

export const WORLD: SeedWorld = {
  personas: PERSONAS,
  async build() {},
};
