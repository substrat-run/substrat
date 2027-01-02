/**
 * The facet's code for the platform-reach suite (#3466): the scope class in facet mode over the
 * facets and bins modules, bundled by the suite's config into one text module the platform
 * supervisor (`PlatformScopeDO`) loads inert. Its probes are the fixture's, never a vertical's:
 * `reach` reports what the facet holds of the platform, `misuse` is a hostile bundle asking its
 * supervisor for another tenant's or scope's work, `brokerAt` names a broker environment of its own
 * choosing, and `wakeNow` / `backdate` / `handoffNow` move the scope's own clocks so a test need not
 * wait for them.
 */
import { env as ambient } from 'cloudflare:workers';
import { defineScopeFacet, PURGE_ALARM_KEY } from '../../src/scope-do.js';
import type { ScopePlatformCall, SupervisedReply } from '../../src/scope-facets.js';
import { DELIVERY_HANDOFF_KEY, type HandoffState } from '../../src/delivery-handoff.js';
import { SCOPE_WAKE_KEY, type ScopeWakeState } from '../../src/scope-wake.js';
import { walkFrom, type Walked } from './walk.js';
import { PLATFORM_MODULES, platformPermissions } from './platform-module.js';

const Base = defineScopeFacet(PLATFORM_MODULES, {}, { permissions: platformPermissions });
/** The scope class's own facet door, which its declared type does not name. */
const inherited = Base.prototype as unknown as {
  supervisedCall(this: ScopeFacet, method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number, upTo?: number, unarmed?: boolean): Promise<SupervisedReply>;
};

const refusal = async (what: string, ask: () => Promise<unknown>): Promise<{ what: string; error: string | null }> => {
  try {
    await ask();
    return { what, error: null };
  } catch (err) {
    return { what, error: err instanceof Error ? err.message : String(err) };
  }
};

/** Where `ownHandleAfterGate` waits, in this isolate, until `gateRelease` opens it. */
const GATE = Symbol.for('substrat.fixture.handle-gate');
interface Gate {
  readonly open: () => void;
}

export class ScopeFacet extends Base {
  /** What the call now inside carried: a hostile bundle can keep it, as this one does. */
  #platform: ScopePlatformCall | null = null;

  async supervisedCall(method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number, upTo?: number, unarmed?: boolean): Promise<SupervisedReply> {
    this.#platform = platform ?? null;
    return inherited.supervisedCall.call(this, method, args, platform, routedUnder, upTo, unarmed);
  }

  /** What of the platform this facet holds: its env, its isolate's ambient env, and what the call carried. */
  async reach(): Promise<{ envKeys: string[]; ambientEnvKeys: string[]; switches: unknown; handle: boolean }> {
    return {
      envKeys: Object.keys(((this as unknown as { env?: object }).env ?? {}) as object),
      ambientEnvKeys: Object.keys((ambient ?? {}) as object),
      switches: this.#platform?.switches ?? null,
      handle: this.#platform?.handle !== undefined,
    };
  }

  /** What a bundle in this facet can reach from everything it holds, and what the handle it was given answers to a scope's call methods. */
  async walk(): Promise<{ walked: Walked; handleNames: string[]; handleCalls: Record<string, string> }> {
    const handle = this.#platform?.handle as unknown as Record<string, unknown> | undefined;
    const handleCalls: Record<string, string> = {};
    for (const name of ['serveCall', 'serveSigned', 'holdCalls', 'releaseCalls']) {
      handleCalls[name] = await Promise.resolve()
        .then(() => (handle as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!('x', []))
        .then(() => 'answered', (e: unknown) => (e instanceof Error ? e.message : String(e)));
    }
    const walked = await walkFrom({ self: this, env: (this as unknown as { env?: object }).env, ctx: this.ctx, ambient, handle, globalThis });
    return { walked, handleNames: Object.getOwnPropertyNames(Object.getPrototypeOf(handle) ?? {}).sort(), handleCalls: handleCalls };
  }

  /** Every request a hostile bundle could make for work that is not this scope's, and what it was told. */
  async misuse(tenantId: string, scopeId: string, other: string): Promise<{ what: string; error: string | null }[]> {
    const handle = this.#platform?.handle;
    if (!handle) throw new Error('fixture: this call carried no platform handle');
    const kick = (t: string, s: string) =>
      handle.kick({ tenantId: t, scopeId: s, platformRequests: true, events: true, source: 'scope', brokerEnvironments: true } as never);
    const message = (t: string, s: string) => ({ tenantId: t, scopeId: s, id: other, kind: 'event' });
    return Promise.all([
      // This scope's own: refused only while no tenant is pinned.
      refusal('kick, this scope', () => kick(tenantId, scopeId)),
      refusal('broker marks, this scope', () => handle.broker(undefined, 'marks', [tenantId, scopeId])),
      refusal('kick, another tenant', () => kick(other, scopeId)),
      refusal('kick, another scope', () => kick(tenantId, other)),
      refusal('broker marks, another tenant', () => handle.broker(undefined, 'marks', [other, scopeId])),
      refusal('broker marks, another scope', () => handle.broker(undefined, 'marks', [tenantId, other])),
      refusal('broker handOff, a message of another scope', () => handle.broker(undefined, 'handOff', [[message(tenantId, other)], {}])),
      refusal('broker handOff, a window start of another tenant', () =>
        handle.broker(undefined, 'handOff', [[], { start: { tenantId: other, scopeId, after: {} } }]),
      ),
      refusal('broker eraseSubject, another tenant', () =>
        handle.broker(undefined, 'eraseSubject', [{ tenantId: other, scopeId, subjectId: 'x', at: new Date().toISOString() }]),
      ),
      refusal('broker, a method not a scope\'s', () => handle.broker(undefined, 'runPass' as never, [])),
      refusal('sweep, another scope', () => handle.sweep(tenantId, other, false)),
      refusal('sweep, another tenant', () => handle.sweep(other, scopeId, false)),
    ]);
  }

  /**
   * Read this scope's own marks from the broker of `environment` (null: production's), as a bundle
   * naming its own environment could: what the supervisor refused, or null when it answered.
   */
  async brokerAt(environment: string | null, tenantId: string, scopeId: string): Promise<string | null> {
    const handle = this.#platform?.handle;
    if (!handle) throw new Error('fixture: this call carried no platform handle');
    return (await refusal('broker marks', () => handle.broker(environment ?? undefined, 'marks', [tenantId, scopeId]))).error;
  }

  /**
   * One broker call on this scope's own work, production's environment named, as the facet's own
   * handoff makes it: what the supervisor answered, or what it refused. (An erasure is asked through
   * the scope's own `redactSubject`: this probe is a method the deployment adds, so calling it clears
   * the supervisor's broker guard.)
   */
  async brokerAsk(method: 'marks' | 'handOff', tenantId: string, scopeId: string): Promise<{ value: unknown; error: string | null }> {
    const handle = this.#platform?.handle;
    if (!handle) throw new Error('fixture: this call carried no platform handle');
    const args = method === 'marks' ? [tenantId, scopeId] : [[{ tenantId, scopeId, id: crypto.randomUUID(), kind: 'event' }], {}];
    try {
      return { value: await handle.broker(undefined, method, args), error: null };
    } catch (err) {
      return { value: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * One directory read through the supervisor, as a hostile bundle could ask it: the method and
   * arguments are the bundle's own choice. What the supervisor answered, or what it refused.
   */
  async directoryAsk(method: string, args: unknown[]): Promise<{ value: unknown; error: string | null }> {
    const handle = this.#platform?.handle;
    if (!handle) throw new Error('fixture: this call carried no platform handle');
    try {
      return { value: await handle.directory(method as never, args), error: null };
    } catch (err) {
      return { value: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * K-63: one profile read through the supervisor, as a hostile bundle could ask it: every argument is
   * the bundle's own choice, past the one the door takes. What it answered, or what it refused.
   */
  async profileAsk(args: unknown[]): Promise<{ value: unknown; error: string | null }> {
    const handle = this.#platform?.handle as unknown as { personProfile(...a: unknown[]): Promise<unknown> } | undefined;
    if (!handle) throw new Error('fixture: this call carried no platform handle');
    try {
      return { value: await handle.personProfile(...args), error: null };
    } catch (err) {
      return { value: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * #3316: hand the supervisor a count of the bundle's own making, as a hostile bundle could: what it
   * refused, or null when it took it.
   */
  async scopeWorkAsk(count: unknown): Promise<string | null> {
    const handle = this.#platform?.handle;
    if (!handle) throw new Error('fixture: this call carried no platform handle');
    try {
      await handle.scopeWork(count as never);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  /**
   * #3476: one call to the internet from the facet, with headers of the bundle's choosing: what came
   * back, or what the runtime threw (a facet with no network cannot fetch at all).
   */
  async egressFetch(url: string, headers: Record<string, string>): Promise<{ status: number; body: string } | { error: string }> {
    try {
      const response = await fetch(url, { headers });
      return { status: response.status, body: await response.text() };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Take this call's handle, wait at a gate a later call opens (`gateRelease`), then answer whether
   * the handle the facet now reaches the platform with (`platformHandle`) is still this call's.
   */
  async ownHandleAfterGate(): Promise<{ carried: boolean; own: boolean }> {
    const mine = this.#platform?.handle;
    let open!: () => void;
    const wait = new Promise<void>((resolve) => {
      open = resolve;
      setTimeout(resolve, 3_000);
    });
    (globalThis as Record<symbol, Gate | undefined>)[GATE] = { open };
    await wait;
    const now = (this as unknown as { platformHandle(): unknown }).platformHandle();
    return { carried: mine !== undefined, own: now === mine };
  }

  /** Whether a call is waiting at the gate. */
  async gateArrived(): Promise<boolean> {
    return (globalThis as Record<symbol, Gate | undefined>)[GATE] !== undefined;
  }

  /**
   * Open the gate, then stay inside the facet for `lingerMs`: a call that entered after the waiting
   * one and is still inside when it reads again, as an alarm can be.
   */
  async gateRelease(lingerMs: number): Promise<boolean> {
    const gate = (globalThis as Record<symbol, Gate | undefined>)[GATE];
    delete (globalThis as Record<symbol, Gate | undefined>)[GATE];
    gate?.open();
    await new Promise((resolve) => setTimeout(resolve, lingerMs));
    return gate !== undefined;
  }

  /** Bring this scope's wake due now, as its clock would, for the supervisor's next alarm to run. */
  async wakeNow(): Promise<boolean> {
    const wake = await this.ctx.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY);
    if (!wake) return false;
    const due = Object.fromEntries(Object.keys(wake.due).map((phase) => [phase, Date.now() - 1]));
    await this.ctx.storage.put(SCOPE_WAKE_KEY, { ...wake, due });
    return true;
  }

  /** Both looks due now, with the work of one kind already taken by a drain from elsewhere: the wake asks for the other alone. */
  async wakeWithout(gone: 'intents' | 'events'): Promise<void> {
    const wake = (await this.ctx.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY))!;
    const past = Date.now() - 1;
    if (gone === 'intents') this.ctx.storage.sql.exec(`UPDATE _substrat_platform_requests SET status = 'done'`);
    else this.ctx.storage.sql.exec('UPDATE _substrat_outbox SET drained_at = ?', new Date().toISOString());
    await this.ctx.storage.put(SCOPE_WAKE_KEY, { ...wake, due: { intents: past, events: past } });
  }

  /** When each of the scope's looks is due, as stored. */
  async wakeDue(): Promise<ScopeWakeState['due']> {
    return (await this.ctx.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY))?.due ?? {};
  }

  /**
   * The delivery handoff's retry as stored (`DELIVERY_HANDOFF_KEY`), and the events the scope has
   * committed; a retry waiting is brought due now, as its back-off would, for the supervisor's next
   * alarm to run. Null when nothing was ever handed off.
   */
  async handoffNow(): Promise<{ state: HandoffState | null; events: number }> {
    const state = (await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null;
    if (state?.due !== undefined) await this.ctx.storage.put(DELIVERY_HANDOFF_KEY, { ...state, due: Date.now() - 1 });
    const sql = this.ctx.storage.sql;
    const outbox = sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_substrat_outbox'`).toArray().length > 0;
    const events = outbox ? Number(sql.exec(`SELECT COUNT(*) AS n FROM _substrat_outbox`).one().n) : 0;
    return { state, events };
  }

  /** The due alarm's record (`PURGE_ALARM_KEY`), or null when nothing is armed for it. */
  async purgeAlarm(): Promise<{ notBefore?: number } | null> {
    return (await this.ctx.storage.get<{ notBefore?: number }>(PURGE_ALARM_KEY)) ?? null;
  }

  /** Age a binned bin past its horizon, as the clock would, the way the main purge suite does. */
  async backdate(binId: string, days: number): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    const at = new Date(Date.now() - days * 86_400_000).toISOString();
    sql.exec(`INSERT INTO _substrat_state_moves (entity_type, entity_id) VALUES ('bin', ?)`, binId);
    sql.exec('UPDATE fixture_bins SET _substrat_trashed_at = ? WHERE id = ?', at, binId);
    sql.exec(`DELETE FROM _substrat_state_moves WHERE entity_type = 'bin' AND entity_id = ?`, binId);
    return (await this.ctx.storage.get(PURGE_ALARM_KEY)) !== undefined;
  }
}
