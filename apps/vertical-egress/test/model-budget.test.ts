/**
 * D-101, D-88, K-84: the model gate's budget object, one per `(tenant, app)`. Before a call reaches
 * the provider it checks, in order, the scope on record, its jurisdiction, its payer's hold and the
 * day's bytes, and reserves and prices the call's bytes; a settle turns the reserve into what was spent, and
 * keeps a line the gate could not record until an admit or its alarm records it. Time is the object's
 * own clock, never the caller's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDecimal, type ModelUsageLine } from '@substrat-run/contracts';
import { listCostOfUnits, MODEL_CATALOG, UNIT_RATE_CARD, type EmbeddingCatalogEntry, type TextUnitRate } from '@substrat-run/model-providers';
import {
  admitEmbed,
  ALARM_FIRST_MS,
  ALARM_MAX_MS,
  FIGURE_RECHECK_MS,
  FLUSH_BATCH,
  HOLD_TTL_MS,
  OUTBOX_MAX,
  RECORD_TIMEOUT_MS,
  REFUSAL_RECHECK_MS,
  SCOPE_RECHECK_MS,
  SCOPE_STALE_MS,
  settleEmbed,
  type AdmitAsk,
  type UnrecordedLine,
} from '../src/model-budget.js';
import { APP, SCOPE, TENANT, world } from './model-gate-world.js';

const bge = MODEL_CATALOG.find((entry) => entry.id === 'cloudflare:@cf/baai/bge-m3') as EmbeddingCatalogEntry;
const bgeRate = UNIT_RATE_CARD.find((rate) => `${rate.provider}:${rate.modelId}` === bge.id) as TextUnitRate;
const NOW = Date.UTC(2026, 11, 12, 12);
const ask = (over: Partial<AdmitAsk> = {}): AdmitAsk => ({ tenantId: TENANT, app: APP, scopeId: SCOPE, model: bge, rate: bgeRate, reserve: 3, ...over });
const day = (w: ReturnType<typeof world>) => w.cell('day') as { day: string; spent: number; reserved: number } | undefined;
const at = (ms: number) => vi.setSystemTime(ms);

/** A gate call's line, as the gate sends it beside a settle when it could not record it. */
const unrecorded = (requestId: string): UnrecordedLine => ({ requestId, line: { attribution: { tenant: TENANT }, quantity: 3, unit: 'text-byte' } as unknown as ModelUsageLine });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the day’s bytes', () => {
  it('admits calls while their bytes fit and refuses the one that would pass the last byte, with when it opens', async () => {
    const w = world({ dailyBytes: '10' });
    expect(await admitEmbed(w.ns, ask({ reserve: 6 }))).toMatchObject({ ok: true, day: '2026-12-12' });
    expect(await admitEmbed(w.ns, ask({ reserve: 5 }))).toEqual({
      ok: false,
      status: 429,
      code: 'budget',
      detail: expect.stringMatching(/6 of 10 bytes/),
      retryAfter: 12 * 3600,
    });
    expect(await admitEmbed(w.ns, ask({ reserve: 4 }))).toMatchObject({ ok: true });
    expect(day(w)).toEqual({ day: '2026-12-12', spent: 0, reserved: 10 });
  });

  it('never lets parallel calls overspend: of ten 3-byte calls against 10 bytes, exactly three pass', async () => {
    const w = world({ dailyBytes: '10' });
    const verdicts = await Promise.all(Array.from({ length: 10 }, () => admitEmbed(w.ns, ask())));
    expect(verdicts.filter((v) => v.ok)).toHaveLength(3);
    expect(verdicts.filter((v) => !v.ok && v.code === 'budget')).toHaveLength(7);
    expect(day(w)).toMatchObject({ reserved: 9 });
  });

  it('gives back what a call did not spend, once: a second settle, or one naming no hold, gives back nothing', async () => {
    const w = world({ dailyBytes: '10' });
    const admitted = await admitEmbed(w.ns, ask({ reserve: 8 }));
    if (!admitted.ok) throw new Error('admitted');
    await settleEmbed(w.ns, TENANT, APP, admitted.hold, 0);
    expect(day(w)).toMatchObject({ spent: 0, reserved: 0 });
    await settleEmbed(w.ns, TENANT, APP, admitted.hold, 0);
    await settleEmbed(w.ns, TENANT, APP, 'never-handed-out', 0);
    expect(day(w)).toMatchObject({ spent: 0, reserved: 0 });
    const spent = await admitEmbed(w.ns, ask({ reserve: 8 }));
    if (!spent.ok) throw new Error('admitted');
    // A settle never counts more than the call reserved.
    await settleEmbed(w.ns, TENANT, APP, spent.hold, 50);
    expect(day(w)).toMatchObject({ spent: 8, reserved: 0 });
    await settleEmbed(w.ns, TENANT, APP, spent.hold, 8);
    expect(day(w)).toMatchObject({ spent: 8, reserved: 0 });
    expect(await admitEmbed(w.ns, ask({ reserve: 3 }))).toMatchObject({ ok: false, code: 'budget' });
  });

  it("returns an expired hold's reserve at the next admit, and its late settle then counts nothing", async () => {
    const w = world({ dailyBytes: '10' });
    const lost = await admitEmbed(w.ns, ask({ reserve: 9 }));
    if (!lost.ok) throw new Error('admitted');
    at(NOW + HOLD_TTL_MS - 1);
    expect(await admitEmbed(w.ns, ask({ reserve: 3 }))).toMatchObject({ ok: false, code: 'budget' });
    at(NOW + HOLD_TTL_MS);
    expect(await admitEmbed(w.ns, ask({ reserve: 3 }))).toMatchObject({ ok: true });
    expect(day(w)).toMatchObject({ reserved: 3 });
    await settleEmbed(w.ns, TENANT, APP, lost.hold, 9);
    expect(day(w)).toMatchObject({ spent: 0, reserved: 3 });
  });

  it('starts a new UTC day from zero, and a hold from the day before settles nothing on it', async () => {
    const w = world({ dailyBytes: '10' });
    at(Date.UTC(2026, 11, 12, 23, 59, 59));
    const late = await admitEmbed(w.ns, ask({ reserve: 9 }));
    if (!late.ok) throw new Error('admitted');
    at(Date.UTC(2026, 11, 13, 0, 0, 1));
    expect(await admitEmbed(w.ns, ask({ reserve: 9 }))).toMatchObject({ ok: true, day: '2026-12-13' });
    await settleEmbed(w.ns, TENANT, APP, late.hold, 9);
    expect(day(w)).toEqual({ day: '2026-12-13', spent: 0, reserved: 9 });
  });

  it('counts each (tenant, app) in its own object', async () => {
    const w = world({ dailyBytes: '10' });
    expect(await admitEmbed(w.ns, ask({ reserve: 10 }))).toMatchObject({ ok: true });
    expect(await admitEmbed(w.ns, ask({ reserve: 10, app: 'notes' }))).toMatchObject({ ok: true });
    expect(w.calls.map((c) => c.name)).toEqual([`${TENANT}/${APP}`, `${TENANT}/notes`]);
  });

  it('writes a reserve, the holds it drops and a settle each in one turn, so no crash leaves half of one', async () => {
    const w = world({ dailyBytes: '10' });
    const first = await admitEmbed(w.ns, ask({ reserve: 4 }));
    if (!first.ok) throw new Error('admitted');
    at(NOW + HOLD_TTL_MS);
    const before = w.writes().length;
    // This admit drops the expired hold and reserves its own, and the settle removes a hold and counts it.
    const second = await admitEmbed(w.ns, ask({ reserve: 4 }));
    if (!second.ok) throw new Error('admitted');
    // The scope and figure caches are written apart: they are re-read answers, not counts.
    const counts = (x: { keys: readonly string[] }) => x.keys.some((k) => k === 'day' || k.startsWith('hold:'));
    const reserve = w.writes().slice(before).filter(counts);
    expect(reserve.map((x) => x.op).sort()).toEqual(['delete', 'put']);
    expect(new Set(reserve.map((x) => x.turn)).size).toBe(1);
    const mark = w.writes().length;
    await settleEmbed(w.ns, TENANT, APP, second.hold, 4, unrecorded('req-1'));
    const settle = w.writes().slice(mark);
    expect(settle.map((x) => x.op).sort()).toEqual(['delete', 'put', 'setAlarm']);
    expect(new Set(settle.map((x) => x.turn)).size).toBe(1);
    expect(settle.find((x) => x.op === 'put')?.keys).toEqual(expect.arrayContaining(['day', 'line:req-1', 'outbox']));
  });
});

describe('the price of a line (D-101, D-88)', () => {
  /** Admit `calls` calls of `bytes` each and settle each as `spent` says; answers the prices the admits gave the calls that spent. */
  const priced = async (w: ReturnType<typeof world>, calls: number, bytes: number, spent: (i: number) => boolean = () => true) => {
    const prices: string[] = [];
    for (let i = 0; i < calls; i += 1) {
      const admitted = await admitEmbed(w.ns, ask({ reserve: bytes }));
      if (!admitted.ok) throw new Error('admitted');
      await settleEmbed(w.ns, TENANT, APP, admitted.hold, spent(i) ? bytes : 0);
      if (spent(i)) prices.push(admitted.listUsd);
    }
    return prices.reduce((sum, price) => addDecimal(sum, price), '0');
  };

  it("prices a call's bytes with what the pair's earlier calls left under $0.000001, so many 50-byte calls cost what their bytes cost", async () => {
    const w = world({ dailyBytes: '1000000' });
    // 400 calls of 50 bytes are 20 000 bytes, 5 000 tokens at $0.0118 per 1M: $0.000059. Each alone is 0.
    expect(listCostOfUnits(bge.id, 'text-byte', 50)).toBe('0');
    expect(await priced(w, 400, 50)).toBe(listCostOfUnits(bge.id, 'text-byte', 20_000));
    expect(await priced(w, 400, 50)).toBe('0.000059');
  });

  it('gives back the price of a call that spent nothing, so the calls that did are charged their own bytes only', async () => {
    const w = world({ dailyBytes: '1000000' });
    // Every other call fails: 200 calls of 50 bytes are spent, $0.0000295, and the carry holds the half.
    expect(await priced(w, 400, 50, (i) => i % 2 === 0)).toBe('0.000029');
    expect(await priced(w, 4, 50)).toBe('0.000001');
  });
});

describe('the object’s own clock', () => {
  it('never takes the caller’s clock: an ask that says tomorrow neither starts a new day nor ends a hold', async () => {
    const w = world({ dailyBytes: '10' });
    expect(await admitEmbed(w.ns, ask({ reserve: 9 }))).toMatchObject({ ok: true });
    const skewed = { ...ask({ reserve: 9 }), now: Date.UTC(2026, 11, 13, 1) } as AdmitAsk;
    expect(await admitEmbed(w.ns, skewed)).toMatchObject({ ok: false, code: 'budget' });
    expect(day(w)).toEqual({ day: '2026-12-12', spent: 0, reserved: 9 });
  });

  it('never moves the day backwards when its clock does: the later day keeps its counts', async () => {
    const w = world({ dailyBytes: '10' });
    at(Date.UTC(2026, 11, 13, 0, 0, 1));
    const admitted = await admitEmbed(w.ns, ask({ reserve: 9 }));
    if (!admitted.ok) throw new Error('admitted');
    await settleEmbed(w.ns, TENANT, APP, admitted.hold, 9);
    at(Date.UTC(2026, 11, 12, 23, 59, 59));
    expect(await admitEmbed(w.ns, ask({ reserve: 3 }))).toMatchObject({ ok: false, code: 'budget' });
    expect(day(w)).toEqual({ day: '2026-12-13', spent: 9, reserved: 0 });
  });
});

describe('the checks before the bytes, in order', () => {
  it('refuses a scope not on record, reserving nothing', async () => {
    const w = world({ scope: async () => ({ ok: false, detail: "not an active scope of 'todo' in an active tenant" }) });
    expect(await admitEmbed(w.ns, ask())).toEqual({ ok: false, status: 403, code: 'not-on-record', detail: "not an active scope of 'todo' in an active tenant" });
    expect(day(w)).toBeUndefined();
    expect(w.plane.scope).toHaveBeenCalledWith({ tenantId: TENANT, scopeId: SCOPE, app: APP });
  });

  it.each(['eu', 'us'] as const)('refuses a scope in %s, which no model serves yet, and says so (K-84)', async (jurisdiction) => {
    const w = world({ scope: async () => ({ ok: true, jurisdiction, heldUntil: '2027-01-01T00:00:00.000Z' }) });
    // The jurisdiction is answered before the hold.
    expect(await admitEmbed(w.ns, ask())).toEqual({
      ok: false,
      status: 403,
      code: 'jurisdiction',
      detail: `no embedding model the platform offers serves a scope in ${jurisdiction}`,
    });
    expect(day(w)).toBeUndefined();
  });

  it("refuses while the payer's serving hold lasts, before the budget is read (D-88)", async () => {
    const w = world({ scope: async () => ({ ok: true, jurisdiction: 'global', heldUntil: '2027-01-01T00:00:00.000Z' }) });
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: false, status: 403, code: 'held', detail: expect.stringMatching(/2027-01-01/) });
    expect(w.plane.budget).not.toHaveBeenCalled();
    at(Date.UTC(2027, 0, 1));
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: true });
  });

  it('keeps the scope’s answer five minutes (D-77), then asks again and sees a new hold', async () => {
    let heldUntil: string | null = null;
    const w = world({ scope: async () => ({ ok: true, jurisdiction: 'global', heldUntil }) });
    expect(SCOPE_RECHECK_MS).toBe(5 * 60_000);
    await admitEmbed(w.ns, ask());
    heldUntil = '2027-01-01T00:00:00.000Z';
    at(NOW + SCOPE_RECHECK_MS - 1);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: true });
    expect(w.plane.scope).toHaveBeenCalledTimes(1);
    at(NOW + SCOPE_RECHECK_MS);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: false, code: 'held' });
    expect(w.plane.scope).toHaveBeenCalledTimes(2);
  });

  it('keeps a refusal one minute, then asks again', async () => {
    let onRecord = false;
    const w = world({ scope: async () => (onRecord ? { ok: true, jurisdiction: 'global', heldUntil: null } : { ok: false, detail: 'not on record' }) });
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: false, code: 'not-on-record' });
    onRecord = true;
    at(NOW + REFUSAL_RECHECK_MS - 1);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: false, code: 'not-on-record' });
    expect(w.plane.scope).toHaveBeenCalledTimes(1);
    at(NOW + REFUSAL_RECHECK_MS);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: true });
    expect(w.plane.scope).toHaveBeenCalledTimes(2);
  });

  it('answers unavailable when the scope was never read and cannot be', async () => {
    const w = world({ scope: async () => Promise.reject(new Error('control plane down')) });
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
  });

  it('keeps a stale answer while the scope cannot be read again, up to twice its time, then is unavailable', async () => {
    let up = true;
    const w = world({
      scope: async () => {
        if (!up) throw new Error('control plane down');
        return { ok: true, jurisdiction: 'global', heldUntil: null };
      },
    });
    expect(SCOPE_STALE_MS).toBe(2 * SCOPE_RECHECK_MS);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: true });
    up = false;
    at(NOW + SCOPE_RECHECK_MS);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: true });
    at(NOW + SCOPE_STALE_MS - 1);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: true });
    at(NOW + SCOPE_STALE_MS);
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
    up = true;
    expect(await admitEmbed(w.ns, ask())).toMatchObject({ ok: true });
  });
});

describe('the daily figure (D-101)', () => {
  const raise = { bytesPerDay: 20, until: new Date(NOW + 60_000).toISOString() };

  it('admits under a raise a call the default refuses, and refuses it again at the raise’s end with the figure still warm', async () => {
    const w = world({ dailyBytes: '10', figure: async () => ({ standingBytes: null, raise }) });
    expect(await admitEmbed(w.ns, ask({ reserve: 15 }))).toMatchObject({ ok: true });
    // The raise has ended; the control plane now says the default, and is asked again at once.
    w.plane.budget.mockImplementation(async () => ({ standingBytes: null, raise: null }));
    at(NOW + 60_000);
    expect(await admitEmbed(w.ns, ask({ reserve: 1 }))).toMatchObject({ ok: false, code: 'budget' });
    expect(w.plane.budget).toHaveBeenCalledTimes(2);
  });

  it('falls back to the standing figure read beside the raise when the figures cannot be read again at its end', async () => {
    const w = world({ dailyBytes: '10', figure: async () => ({ standingBytes: 18, raise }) });
    expect(await admitEmbed(w.ns, ask({ reserve: 15 }))).toMatchObject({ ok: true });
    w.plane.budget.mockImplementation(async () => Promise.reject(new Error('down')));
    at(NOW + 60_000);
    // 17 of 18: the standing figure, which the default of 10 would have refused.
    expect(await admitEmbed(w.ns, ask({ reserve: 2 }))).toMatchObject({ ok: true });
    expect(await admitEmbed(w.ns, ask({ reserve: 2 }))).toMatchObject({ ok: false, code: 'budget' });
  });

  it('stops applying a raise at its end even when the figures cannot be read again', async () => {
    const w = world({ dailyBytes: '10', figure: async () => ({ standingBytes: null, raise }) });
    expect(await admitEmbed(w.ns, ask({ reserve: 15 }))).toMatchObject({ ok: true });
    w.plane.budget.mockImplementation(async () => Promise.reject(new Error('down')));
    at(NOW + 60_000);
    expect(await admitEmbed(w.ns, ask({ reserve: 1 }))).toMatchObject({ ok: false, code: 'budget' });
  });

  it('keeps the figure five minutes, and a failed read never yields more than the last figure it read', async () => {
    const w = world({ dailyBytes: '100', figure: async () => ({ standingBytes: 10, raise: null }) });
    const first = await admitEmbed(w.ns, ask({ reserve: 6 }));
    if (!first.ok) throw new Error('admitted');
    await settleEmbed(w.ns, TENANT, APP, first.hold, 6);
    at(NOW + FIGURE_RECHECK_MS - 1);
    expect(await admitEmbed(w.ns, ask({ reserve: 6 }))).toMatchObject({ ok: false, code: 'budget' });
    expect(w.plane.budget).toHaveBeenCalledTimes(1);
    w.plane.budget.mockImplementation(async () => Promise.reject(new Error('down')));
    at(NOW + FIGURE_RECHECK_MS);
    expect(await admitEmbed(w.ns, ask({ reserve: 6 }))).toMatchObject({ ok: false, code: 'budget' });
    expect(w.plane.budget).toHaveBeenCalledTimes(2);
  });

  it('uses the exit default, never no limit, when no figure was ever read', async () => {
    const w = world({ dailyBytes: '10', figure: async () => Promise.reject(new Error('down')) });
    expect(await admitEmbed(w.ns, ask({ reserve: 10 }))).toMatchObject({ ok: true });
    expect(await admitEmbed(w.ns, ask({ reserve: 1 }))).toMatchObject({ ok: false, code: 'budget' });
  });

  it('defaults to 4 GB a day when the deployment sets nothing it can read', async () => {
    for (const dailyBytes of [undefined, '', 'lots', '-5', '1.5']) {
      const w = world({ ...(dailyBytes === undefined ? {} : { dailyBytes }) });
      expect(await admitEmbed(w.ns, ask({ reserve: 4_000_000_000 })), String(dailyBytes)).toMatchObject({ ok: true });
      expect(await admitEmbed(w.ns, ask({ reserve: 1 })), String(dailyBytes)).toMatchObject({ ok: false, code: 'budget' });
    }
  });
});

describe('the lines the gate could not record', () => {
  it('keeps a line sent with a settle and records it at the next admit, once', async () => {
    const w = world();
    const admitted = await admitEmbed(w.ns, ask());
    if (!admitted.ok) throw new Error('admitted');
    await settleEmbed(w.ns, TENANT, APP, admitted.hold, 3, unrecorded('req-1'));
    expect(w.keys('line:')).toEqual(['line:req-1']);
    expect(w.plane.record).not.toHaveBeenCalled();
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.plane.record).toHaveBeenCalledTimes(1);
    expect(w.plane.record).toHaveBeenCalledWith(unrecorded('req-1').line, 'req-1');
    expect(w.keys('line:')).toEqual([]);
    expect(w.cell('outbox')).toBe(0);
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.plane.record).toHaveBeenCalledTimes(1);
  });

  it('keeps a line while the control plane is down, and records it at the first admit after it is back', async () => {
    let up = false;
    const w = world({
      record: async () => {
        if (!up) throw new Error('control plane down');
        return { ok: true, recorded: true };
      },
    });
    await settleEmbed(w.ns, TENANT, APP, 'no-hold', 0, unrecorded('req-1'));
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.keys('line:')).toEqual(['line:req-1']);
    up = true;
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.plane.record).toHaveBeenCalledTimes(2);
    expect(w.keys('line:')).toEqual([]);
  });

  it('keeps one line per request id, however often it is sent', async () => {
    const w = world();
    await settleEmbed(w.ns, TENANT, APP, 'h1', 0, unrecorded('req-1'));
    await settleEmbed(w.ns, TENANT, APP, 'h2', 0, unrecorded('req-1'));
    expect(w.keys('line:')).toEqual(['line:req-1']);
    expect(w.cell('outbox')).toBe(1);
  });

  it('logs a line it has no room for, whole, and keeps no more than its bound', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const w = world();
    w.setCell('outbox', OUTBOX_MAX);
    await settleEmbed(w.ns, TENANT, APP, 'h1', 0, unrecorded('req-full'));
    expect(w.keys('line:')).toEqual([]);
    expect(w.cell('outbox')).toBe(OUTBOX_MAX);
    const logged = errors.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
    expect(logged).toContainEqual(expect.objectContaining({ event: 'model-budget.outbox-full', requestId: 'req-full', line: unrecorded('req-full').line }));
  });

  it('logs and drops a line the control plane refuses: no retry changes a refusal', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const w = world({ record: async () => ({ ok: false, detail: 'not a usage line' }) });
    await settleEmbed(w.ns, TENANT, APP, 'h1', 0, unrecorded('req-1'));
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.keys('line:')).toEqual([]);
    const logged = errors.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
    expect(logged).toContainEqual(expect.objectContaining({ event: 'model-budget.record-refused', requestId: 'req-1', detail: 'not a usage line' }));
  });

  it('records at most a batch an admit, so a long outbox drains over several', async () => {
    const w = world();
    for (let i = 0; i < FLUSH_BATCH + 2; i++) await settleEmbed(w.ns, TENANT, APP, `h${i}`, 0, unrecorded(`req-${String(i).padStart(3, '0')}`));
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.plane.record).toHaveBeenCalledTimes(FLUSH_BATCH);
    expect(w.keys('line:')).toHaveLength(2);
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.keys('line:')).toHaveLength(0);
    expect(w.cell('outbox')).toBe(0);
  });
});

describe('the alarm for kept lines (D-79)', () => {
  /** A control plane whose record fails until `up` is set. */
  const flaky = () => {
    const state = { up: false };
    const w = world({
      record: async (line, requestId) => {
        if (!state.up) throw new Error('control plane down');
        w.ledger.set(String(requestId), line);
        return { ok: true, recorded: true };
      },
    });
    return { w, state };
  };

  it('sets one alarm when a line is kept, records it at the alarm with no admit, and leaves no alarm once empty', async () => {
    const { w, state } = flaky();
    await settleEmbed(w.ns, TENANT, APP, 'h1', 0, unrecorded('req-1'));
    await settleEmbed(w.ns, TENANT, APP, 'h2', 0, unrecorded('req-2'));
    expect(w.alarmAt()).toBe(NOW + ALARM_FIRST_MS);
    expect(w.writes().filter((x) => x.op === 'setAlarm')).toHaveLength(1);
    state.up = true;
    at(NOW + ALARM_FIRST_MS);
    await w.fireAlarm();
    expect([...w.ledger.keys()]).toEqual(['req-1', 'req-2']);
    expect(w.keys('line:')).toEqual([]);
    expect(w.cell('outbox')).toBe(0);
    expect(w.cell('retry')).toBeUndefined();
    expect(w.alarmAt()).toBeNull();
  });

  it('waits twice as long after each alarm that records nothing, up to an hour', async () => {
    const { w } = flaky();
    await settleEmbed(w.ns, TENANT, APP, 'h1', 0, unrecorded('req-1'));
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      at(w.alarmAt()!);
      await w.fireAlarm();
      waits.push((w.alarmAt() ?? 0) - Date.now());
    }
    expect(waits).toEqual([2, 4, 8, 16, 32, 60, 60].map((m) => m * 60_000));
    expect(ALARM_MAX_MS).toBe(60 * 60_000);
    expect(w.keys('line:')).toEqual(['line:req-1']);
  });

  it('clears the alarm when an admit empties the outbox, and a pair that keeps no line never sets one', async () => {
    const { w, state } = flaky();
    await settleEmbed(w.ns, TENANT, APP, 'h1', 0, unrecorded('req-1'));
    state.up = true;
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.alarmAt()).toBeNull();
    expect(w.cell('retry')).toBeUndefined();
    const quiet = world();
    const admitted = await admitEmbed(quiet.ns, ask());
    if (!admitted.ok) throw new Error('admitted');
    await settleEmbed(quiet.ns, TENANT, APP, admitted.hold, 3);
    expect(quiet.alarmAt()).toBeNull();
    expect(quiet.writes().some((x) => x.op === 'setAlarm')).toBe(false);
  });

  it('counts a record that hangs as failed after RECORD_TIMEOUT_MS, so the next flush still runs', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    at(NOW);
    let hang = true;
    const w = world({ record: async () => (hang ? new Promise(() => undefined) : { ok: true, recorded: true }) });
    await settleEmbed(w.ns, TENANT, APP, 'h1', 0, unrecorded('req-1'));
    await admitEmbed(w.ns, ask());
    await vi.advanceTimersByTimeAsync(RECORD_TIMEOUT_MS);
    await w.drain();
    expect(w.keys('line:')).toEqual(['line:req-1']);
    hang = false;
    await admitEmbed(w.ns, ask());
    await w.drain();
    expect(w.keys('line:')).toEqual([]);
    expect(w.alarmAt()).toBeNull();
  });
});

describe('a budget that cannot be reached', () => {
  it('is unavailable, never a spent budget and never an admission; a settle says it was not taken', async () => {
    const ns = { idFromName: (n: string) => n, get: () => ({ fetch: async () => Promise.reject(new Error('gone')) }) } as unknown as DurableObjectNamespace;
    expect(await admitEmbed(ns, ask())).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
    await expect(settleEmbed(ns, TENANT, APP, 'h', 1)).resolves.toBe(false);
  });
});
