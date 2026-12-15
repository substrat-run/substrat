/**
 * Start's sample world: the cast in `src/personas.ts`, and nothing else. A dialog is started by
 * a visitor, not seeded, so a seeded preview opens on empty counters, as production does.
 * Node-free: the worker runs it for a seeded preview (`workerDoor({ world: WORLD })`).
 */
import type { SeedWorld } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';

export const WORLD: SeedWorld = {
  personas: PERSONAS,
  async build() {},
};
