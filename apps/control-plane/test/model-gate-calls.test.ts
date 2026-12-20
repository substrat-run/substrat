/**
 * D-101, D-88, K-84: the control plane's door for the exit's model gate (`ModelGateCalls`). It says
 * whether a claimed scope is on record as the app's, with its jurisdiction and its payer's hold;
 * records one parsed line per call and checks the ceiling after a new one; and answers a
 * `(tenant, app)`'s daily figure, a raise only until its end.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Instant, ModelBudgetView, ModelUsageLine, Scope, Tenant } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { directoryFigure, gateBudgetFigure, gateRecord, gateScope, type ModelGateCallsDeps } from '../src/model-gate-calls.js';
import { modelGateUploadOptions } from '../src/worker.js';

const [t, s, other] = [ulid(), ulid(), ulid()];
const app = 'todo';
const NOW = new Date('2026-12-12T12:00:00.000Z');
const claim = { tenantId: t, scopeId: s, app };

const scopeRecord = (over: Partial<Scope> = {}): Scope =>
  ({ id: s, tenantId: t, vertical: app, status: 'active', jurisdiction: 'global', ...over }) as Scope;

const line = (over: Partial<ModelUsageLine> = {}): ModelUsageLine => ({
  attribution: { tenant: t as never, scope: s as never, vertical: app, version: 'store:graph', operation: 'store:graph/embed' },
  model: 'cloudflare:@cf/baai/bge-m3',
  provider: 'cloudflare',
  modelId: '@cf/baai/bge-m3',
  reported: true,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  unit: 'text-byte',
  quantity: 2_000,
  listUsd: '0.000006',
  at: NOW.toISOString() as never,
  elapsedMs: 40,
  ...over,
});

/** A ledger that writes each request id once, as the hosts do. */
function deps(over: Partial<ModelGateCallsDeps> = {}) {
  const written = new Map<string, ModelUsageLine>();
  const d = {
    record: vi.fn<ModelGateCallsDeps['record']>(async () => scopeRecord()),
    tenant: vi.fn<ModelGateCallsDeps['tenant']>(async () => ({ id: t, status: 'active' }) as Tenant),
    holdUntil: vi.fn<ModelGateCallsDeps['holdUntil']>(async () => null),
    recordUsage: vi.fn<ModelGateCallsDeps['recordUsage']>(async ({ requestId, line: l }) => {
      if (written.has(requestId)) return { recorded: false };
      written.set(requestId, l);
      return { recorded: true };
    }),
    afterUsage: vi.fn<ModelGateCallsDeps['afterUsage']>(async () => undefined),
    figure: vi.fn<ModelGateCallsDeps['figure']>(async () => ({ standingBytes: null, raise: null })),
    now: () => NOW,
    ...over,
  } satisfies ModelGateCallsDeps;
  return { d, written };
}

describe('scope(claim)', () => {
  it('answers the jurisdiction from the record, and no hold for a team that is not held', async () => {
    const { d } = deps({ record: async () => scopeRecord({ jurisdiction: 'eu' }) });
    expect(await gateScope(d, claim)).toEqual({ ok: true, jurisdiction: 'eu', heldUntil: null });
  });

  it("answers the payer's serving hold while it lasts, and none once it has passed (D-88)", async () => {
    const held = deps({ holdUntil: vi.fn(async () => '2027-01-01T00:00:00.000Z') });
    expect(await gateScope(held.d, claim)).toEqual({ ok: true, jurisdiction: 'global', heldUntil: '2027-01-01T00:00:00.000Z' });
    const lapsed = deps({ holdUntil: async () => '2026-12-01T00:00:00.000Z' });
    expect(await gateScope(lapsed.d, claim)).toMatchObject({ heldUntil: null });
    expect(held.d.holdUntil).toHaveBeenCalledWith(t);
  });

  it.each([
    ['a scope of another app', scopeRecord({ vertical: 'notes' })],
    ['a scope of another tenant', scopeRecord({ tenantId: other as never })],
    ['another scope than the one named', scopeRecord({ id: other as never })],
    ['an archived scope', scopeRecord({ status: 'archived' })],
    ['a suspended scope', scopeRecord({ status: 'suspended' })],
    ['a scope with no record', undefined],
  ])('refuses %s, and reads no hold', async (_why, rec) => {
    const { d } = deps({ record: async () => rec });
    expect(await gateScope(d, claim)).toMatchObject({ ok: false });
    expect(d.holdUntil).not.toHaveBeenCalled();
  });

  it.each(['suspended', 'deleting'] as const)('refuses an active scope of a %s tenant, and reads no hold', async (status) => {
    const { d } = deps({ tenant: vi.fn(async () => ({ id: t, status }) as Tenant) });
    expect(await gateScope(d, claim)).toMatchObject({ ok: false });
    expect(d.tenant).toHaveBeenCalledWith(t);
    expect(d.holdUntil).not.toHaveBeenCalled();
  });

  it('refuses an active scope whose tenant has no record', async () => {
    const { d } = deps({ tenant: async () => undefined });
    expect(await gateScope(d, claim)).toMatchObject({ ok: false });
  });

  it('refuses a claim that is not one, reading nothing', async () => {
    const { d } = deps();
    for (const bad of [{ ...claim, tenantId: 'acme' }, { ...claim, driver: 'graph' }, null]) {
      expect(await gateScope(d, bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
    expect(d.record).not.toHaveBeenCalled();
    expect(d.tenant).not.toHaveBeenCalled();
  });

  it('throws when the directory cannot be read, so the gate can tell a failure from a refusal', async () => {
    const { d } = deps({ record: async () => Promise.reject(new Error('directory down')) });
    await expect(gateScope(d, claim)).rejects.toThrow(/directory down/);
    const tenantDown = deps({ tenant: async () => Promise.reject(new Error('tenant row down')) });
    await expect(gateScope(tenantDown.d, claim)).rejects.toThrow(/tenant row down/);
  });
});

describe('record(line, requestId)', () => {
  it("records one line under the gate's request id, checks the ceiling once, and a replay writes nothing twice", async () => {
    const { d, written } = deps();
    expect(await gateRecord(d, line(), 'req-1')).toEqual({ ok: true, recorded: true });
    expect(await gateRecord(d, line(), 'req-1')).toEqual({ ok: true, recorded: false });
    expect(written.size).toBe(1);
    expect(d.afterUsage).toHaveBeenCalledTimes(1);
    expect(d.afterUsage).toHaveBeenCalledWith(t);
  });

  it('parses the line before recording it: a bad line is refused and never stored, since every read parses', async () => {
    const { d, written } = deps();
    for (const [why, bad] of [
      ['tokens beside text bytes', line({ inputTokens: 500 })],
      ['an unreported unit line', line({ reported: false, listUsd: null, quantity: 0 })],
      ['not a price', line({ listUsd: 'free' })],
      ['a sixth attribution key', { ...line(), attribution: { ...line().attribution, install: 'x' } }],
      ['not a line', { hello: 'world' }],
    ] as const) {
      expect(await gateRecord(d, bad, 'req-bad'), why).toMatchObject({ ok: false });
    }
    expect(await gateRecord(d, line(), '')).toMatchObject({ ok: false });
    expect(written.size).toBe(0);
    expect(d.afterUsage).not.toHaveBeenCalled();
  });

  it.each([
    ['a scope of another app', scopeRecord({ vertical: 'notes' })],
    ['a scope of another tenant', scopeRecord({ tenantId: other as never })],
    ['a scope with no record', undefined],
  ])('refuses a line attributed to %s', async (_why, rec) => {
    const { d, written } = deps({ record: async () => rec });
    expect(await gateRecord(d, line(), 'req-2')).toMatchObject({ ok: false });
    expect(written.size).toBe(0);
  });

  it('records a call for a scope archived after it was admitted: the call happened', async () => {
    const { d, written } = deps({ record: async () => scopeRecord({ status: 'archived' }) });
    expect(await gateRecord(d, line(), 'req-3')).toEqual({ ok: true, recorded: true });
    expect(written.get('req-3')?.attribution.vertical).toBe(app);
  });

  it('throws when the ledger write fails, so the gate retries under the same request id', async () => {
    const { d } = deps({ recordUsage: async () => Promise.reject(new Error('ledger down')) });
    await expect(gateRecord(d, line(), 'req-4')).rejects.toThrow(/ledger down/);
    expect(d.afterUsage).not.toHaveBeenCalled();
  });
});

describe('budget(tenantId, app)', () => {
  const raise = { bytesPerDay: 8_000_000_000, until: '2026-12-15T00:00:00.000Z' as Instant };

  it('answers the standing figure beside the raise while it lasts, and drops the raise at its end', async () => {
    const at = (iso: string) => () => new Date(iso);
    const both = { standingBytes: 1_000_000, raise };
    expect(await gateBudgetFigure(deps({ figure: async () => both }).d, t, app)).toEqual(both);
    expect(await gateBudgetFigure(deps({ figure: async () => both, now: at('2026-12-15T00:00:00.000Z') }).d, t, app)).toEqual({
      standingBytes: 1_000_000,
      raise: null,
    });
    expect(await gateBudgetFigure(deps({ figure: async () => ({ standingBytes: null, raise }) }).d, t, app)).toEqual({ standingBytes: null, raise });
    expect(await gateBudgetFigure(deps({ figure: async () => ({ standingBytes: null, raise }), now: at('2026-12-16T00:00:00.000Z') }).d, t, app)).toEqual({
      standingBytes: null,
      raise: null,
    });
  });

  it("reads the directory's budget: the raise, the standing figure once the raise ends or is ended, then null once that is cleared", async () => {
    const held = new Map<string, ModelBudgetView>([[`${t}/${app}`, { bytesPerDay: raise.bytesPerDay, standing: 1_000_000, raise }]]);
    const none: ModelBudgetView = { bytesPerDay: null, standing: null, raise: null };
    const modelBudget = vi.fn(async (_actor: unknown, tenantId: string, a: string) => held.get(`${tenantId}/${a}`) ?? none);
    const figure = directoryFigure({ modelBudget } as never, 'gate' as never);
    expect(await gateBudgetFigure(deps({ figure }).d, t, app)).toEqual({ standingBytes: 1_000_000, raise });
    // A raise past its end (cleared as the directory reads it) or ended by the team: the standing figure is what is left.
    held.set(`${t}/${app}`, { bytesPerDay: 1_000_000, standing: 1_000_000, raise: null });
    expect(await gateBudgetFigure(deps({ figure }).d, t, app)).toEqual({ standingBytes: 1_000_000, raise: null });
    // Staff cleared the standing figure: the directory holds no row, and the exit applies the default.
    held.delete(`${t}/${app}`);
    expect(await gateBudgetFigure(deps({ figure }).d, t, app)).toEqual({ standingBytes: null, raise: null });
    expect(modelBudget).toHaveBeenLastCalledWith('gate', t, app);
  });

  it('refuses an ask that names no tenant or app, and throws when the figure cannot be read', async () => {
    await expect(gateBudgetFigure(deps().d, 'acme', app)).rejects.toThrow();
    await expect(gateBudgetFigure(deps().d, t, 'Not An App')).rejects.toThrow();
    await expect(gateBudgetFigure(deps({ figure: async () => Promise.reject(new Error('down')) }).d, t, app)).rejects.toThrow(/down/);
  });
});

describe('the model gate a store script is bound to (D-99)', () => {
  it('names the gate to the store ensurer only where the setting names a Worker service', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(modelGateUploadOptions({ MODEL_GATE_SERVICE: ' substrat-vertical-egress-test ' })).toEqual({ models: { service: 'substrat-vertical-egress-test' } });
    for (const value of [undefined, ' ', 'https://exit']) expect(modelGateUploadOptions({ MODEL_GATE_SERVICE: value })).toEqual({});
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
  });
});
