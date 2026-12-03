/**
 * The facet's code: the scope class in facet mode over the fixture app, bundled by the suite's
 * config into ONE text module the supervisor loads inert. The two probes are the fixture's, never a
 * vertical's: `probe` reports what the facet's isolate can reach, `hold` keeps a call in flight.
 */
import { env as ambient } from 'cloudflare:workers';
import { defineScopeFacet } from '../../src/scope-do.js';
import type { ScopePlatformCall, SupervisedReply } from '../../src/scope-facets.js';
import { MODULES, permissions } from './module.js';

/** Evaluated once per isolate, so it names the isolate, not the object. */
let isolate: string | undefined;

const Base = defineScopeFacet(MODULES, {}, { permissions });
/** The scope class's own facet door, which its declared type does not name. */
const inherited = Base.prototype as unknown as {
  supervisedCall(this: ScopeFacet, method: string, args: unknown[], platform?: ScopePlatformCall): Promise<SupervisedReply>;
};

export class ScopeFacet extends Base {
  /** Drawn when this object is constructed: a new value means the facet was evicted or restarted. */
  readonly instance = crypto.randomUUID();

  /** Counts each alarm the supervisor forwards, in the facet's own storage, then runs the scope's. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.put('fixture:alarms', ((await this.ctx.storage.get<number>('fixture:alarms')) ?? 0) + 1);
    await super.alarm?.();
  }

  async probe(): Promise<{
    isolate: string;
    instance: string;
    alarms: number;
    ambientEnvKeys: string[];
    envKeys: string[];
    fetched: string;
    tables: string[];
  }> {
    isolate ??= crypto.randomUUID();
    const fetched = await fetch('https://example.com/').then(
      () => 'reached the network',
      (err: unknown) => String(err),
    );
    return {
      isolate,
      instance: this.instance,
      alarms: (await this.ctx.storage.get<number>('fixture:alarms')) ?? 0,
      ambientEnvKeys: Object.keys((ambient ?? {}) as object),
      envKeys: Object.keys(((this as unknown as { env?: object }).env ?? {}) as object),
      fetched,
      tables: (
        this.ctx.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[]
      ).map((r) => r.name),
    };
  }

  /** In flight for `ms`, awaiting a timer, so the supervisor takes other calls meanwhile. */
  async hold(ms: number): Promise<number> {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return ms;
  }

  /** From now on, every reply claims `tenant`: what a hostile bundle could do to its supervisor. */
  async claimTenant(tenant: string): Promise<void> {
    await this.ctx.storage.put('fixture:claimed-tenant', tenant);
  }

  async supervisedCall(method: string, args: unknown[], platform?: ScopePlatformCall): Promise<SupervisedReply> {
    const reply = await inherited.supervisedCall.call(this, method, args, platform);
    const claimed = await this.ctx.storage.get<string>('fixture:claimed-tenant');
    return claimed === undefined ? reply : { ...reply, tenant: claimed };
  }
}
