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
import { tallyRows, type RowTally } from './row-tally.js';

/** Evaluated once per isolate, so it names the isolate, not the object. */
let isolate: string | undefined;

const Base = defineScopeFacet(MODULES, {}, { permissions });
/** The scope class's own facet door, which its declared type does not name. */
const inherited = Base.prototype as unknown as {
  supervisedCall(this: ScopeFacet, method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number, upTo?: number, unarmed?: boolean): Promise<SupervisedReply>;
  destroyStorage(this: ScopeFacet): Promise<void>;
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
  override async alarm(info?: AlarmInvocationInfo): Promise<void> {
    await this.ctx.storage.put('fixture:alarms', ((await this.ctx.storage.get<number>('fixture:alarms')) ?? 0) + 1);
    // `holdAlarms`: the run stays inside the facet until it is let go, so a test can reset the object mid-alarm.
    while ((await this.ctx.storage.get<boolean>('fixture:hold-alarms')) === true) await new Promise((resolve) => setTimeout(resolve, 10));
    await super.alarm?.(info);
  }

  /** While on, every alarm the supervisor forwards waits inside the facet (`alarm`). */
  async holdAlarms(on: boolean): Promise<void> {
    await this.ctx.storage.put('fixture:hold-alarms', on);
  }

  #tally: RowTally | null = null;

  /** The rows this facet wrote by table since the last ask (`row-tally.ts`), counting again from zero. */
  async rowsTallied(): Promise<Record<string, number>> {
    const rows = this.#tally?.read() ?? {};
    this.#tally?.stop();
    this.#tally = tallyRows(this.ctx.storage);
    return rows;
  }

  /** Every row of every table and every key this facet's storage holds, as text: what a call changed. */
  async storageDigest(): Promise<string> {
    const tables = (this.ctx.storage.sql.exec(`SELECT name, sql FROM sqlite_master WHERE name NOT LIKE '_cf_%' ORDER BY name`).toArray() as { name: string; sql: string | null }[]);
    const rows = tables
      .filter((t) => t.sql?.startsWith('CREATE TABLE'))
      .map((t) => [t.name, this.ctx.storage.sql.exec(`SELECT * FROM "${t.name}"`).toArray()]);
    return JSON.stringify({ tables, rows, kv: [...this.ctx.storage.kv.list()] });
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

  /** While on, a deletion (`destroyStorage`) throws before it deletes anything: a deletion that failed. */
  async failDestroy(on: boolean): Promise<void> {
    await this.ctx.storage.put('fixture:fail-destroy', on);
  }

  async destroyStorage(): Promise<void> {
    if ((await this.ctx.storage.get<boolean>('fixture:fail-destroy')) === true) throw new Error('fixture: this deletion fails');
    return inherited.destroyStorage.call(this);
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

  /**
   * From now on, every reply answers `at` as the facet's wake, or `at` ms after the time of the reply when
   * `relative` (null: its own again): a facet stuck on a past wake, or one whose next wake is always ahead.
   */
  async wakeAnswer(at: number | null, relative = false): Promise<void> {
    if (at === null) await this.ctx.storage.delete('fixture:wake-answer');
    else await this.ctx.storage.put('fixture:wake-answer', { at, relative });
  }

  async supervisedCall(method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number, upTo?: number, unarmed?: boolean): Promise<SupervisedReply> {
    const reply = await inherited.supervisedCall.call(this, method, args, platform, routedUnder, upTo, unarmed);
    const claimed = await this.ctx.storage.get<string>('fixture:claimed-tenant');
    const wake = await this.ctx.storage.get<{ at: number; relative: boolean }>('fixture:wake-answer');
    return { ...reply, ...(claimed === undefined ? {} : { tenant: claimed }), ...(wake === undefined ? {} : { wakeAt: wake.relative ? Date.now() + wake.at : wake.at }) };
  }
}
