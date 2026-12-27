/**
 * The facet's code: the scope class in facet mode over the fixture app, bundled by the suite's
 * config into ONE text module the supervisor loads inert. The probes are the fixture's, never a
 * vertical's: `probe` reports what the facet's isolate can reach, `hold` and `holdUntilReleased`
 * keep a call in flight, `facetAdmits` asks the facet's own door what it runs.
 */
import { env as ambient } from 'cloudflare:workers';
import { READ_SIGNAL_LIMITS, type ReadSignalLimits } from '@substrat-run/kernel';
import { defineScopeFacet } from '../../src/scope-do.js';
import type { ScopePlatformCall, SupervisedReply } from '../../src/scope-facets.js';
import { MODULES, permissions } from './module.js';

/** Evaluated once per isolate, so it names the isolate, not the object. */
let isolate: string | undefined;

const Base = defineScopeFacet(MODULES, {}, { permissions });
/** The scope class's own facet door, which its declared type does not name. */
const inherited = Base.prototype as unknown as {
  supervisedCall(this: ScopeFacet, method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number, upTo?: number): Promise<SupervisedReply>;
};

export class ScopeFacet extends Base {
  /** Drawn when this object is constructed: a new value means the facet was evicted or restarted. */
  readonly instance = crypto.randomUUID();

  /** A signal pass that waits 20 ms rather than 250, as the adapter's own test worker has it, so a suite does not pay for the constant. */
  constructor(...args: ConstructorParameters<typeof Base>) {
    super(...args);
    (this as unknown as { readSignalLimits: ReadSignalLimits }).readSignalLimits = { ...READ_SIGNAL_LIMITS, passEveryMs: 20 };
  }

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

  #released = false;

  /** In flight until `release`, so the test decides when the call settles, never a timer. */
  async holdUntilReleased(): Promise<void> {
    while (!this.#released) await new Promise((resolve) => setTimeout(resolve, 10));
  }

  async release(): Promise<void> {
    this.#released = true;
  }

  /** From now on, every reply claims `tenant`: what a hostile bundle could do to its supervisor. */
  async claimTenant(tenant: string): Promise<void> {
    await this.ctx.storage.put('fixture:claimed-tenant', tenant);
  }

  /**
   * #3466: what the scope class's own facet door (not this fixture's override) admits, asked from
   * inside the facet, so a test sees the facet's check apart from the supervisor's. Each call's
   * error, or null when it ran. The inner call takes the wake it asked for with it, so a scope this
   * runs in is not one whose wake a test reads.
   */
  async facetAdmits(calls: [string, unknown[]][]): Promise<{ method: string; error: string | null }[]> {
    const out: { method: string; error: string | null }[] = [];
    for (const [method, args] of calls) {
      try {
        await inherited.supervisedCall.call(this, method, args);
        out.push({ method, error: null });
      } catch (err) {
        out.push({ method, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return out;
  }

  async supervisedCall(method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number, upTo?: number): Promise<SupervisedReply> {
    const reply = await inherited.supervisedCall.call(this, method, args, platform, routedUnder, upTo);
    const claimed = await this.ctx.storage.get<string>('fixture:claimed-tenant');
    return claimed === undefined ? reply : { ...reply, tenant: claimed };
  }
}
