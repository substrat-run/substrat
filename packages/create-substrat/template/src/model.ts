import { emitModel } from '@substrat-run/contracts';
import { bikeShopEntities } from './entities.js';
import { bikeShopOperations } from './operations.js';

/**
 * The artifact of record, emitted from the declaration.
 *
 * A file of its own, because it renders who writes each handler (`derive` or `authored`), so it
 * reads the operations, and the operations import the entities. Nothing imports it back.
 *
 * It is what `model.json` is emitted from: `substrat surface` re-emits it, and the platform's
 * build refuses a release whose committed `model.json` is not what this export gives (D-76). It
 * is also what it is in the reference verticals: one object downstream reads, so the authoring
 * notation stays swappable.
 */
export const bikeShopModel = emitModel(bikeShopEntities, { operations: bikeShopOperations });
