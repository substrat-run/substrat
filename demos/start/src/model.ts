import { emitModel } from '@substrat-run/contracts';
import { startEntities } from './entities.js';
import { startOperations } from './operations.js';

/**
 * The artifact of record, emitted from the declaration: what `model.json` is
 * (`substrat surface` re-emits it, and the platform's build refuses a release
 * whose committed `model.json` is not what this export gives).
 */
export const startModel = emitModel(startEntities, { operations: startOperations });
