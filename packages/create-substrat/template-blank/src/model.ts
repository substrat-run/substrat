import { emitModel } from '@substrat-run/contracts';
import { blankAppEntities } from './entities.js';
import { blankAppOperations } from './operations.js';

/**
 * The artifact of record, emitted from the declaration: `model.json` is what `substrat surface`
 * writes from it, and the platform's build refuses a release whose committed `model.json` is not
 * what this export gives (D-76).
 */
export const blankAppModel = emitModel(blankAppEntities, { operations: blankAppOperations });
