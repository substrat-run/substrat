/**
 * The facet's code for the move-pin suite (`move-pins-tenant.test.ts`): the scope class in facet mode
 * over a bin the purge horizon deletes and a `due: 'event'` schedule (`pin-module.ts`), bundled by the
 * suite's config into one text module the supervisor (`PinScopeDO`) loads inert. Its probes read and write the
 * facet's own storage, which `runInDurableObject` on the supervisor does not reach.
 */
import { defineScopeFacet } from '../../src/scope-do.js';
import { PIN_MODULES } from './pin-module.js';

export class ScopeFacet extends defineScopeFacet(PIN_MODULES, {}) {
  async fixtureSql(query: string, params: unknown[]): Promise<Record<string, unknown>[]> {
    return this.ctx.storage.sql.exec(query, ...params).toArray() as Record<string, unknown>[];
  }

  async fixtureGet(key: string): Promise<unknown> {
    return (await this.ctx.storage.get(key)) ?? null;
  }

  async fixturePut(key: string, value: unknown): Promise<void> {
    await this.ctx.storage.put(key, value);
  }
}
