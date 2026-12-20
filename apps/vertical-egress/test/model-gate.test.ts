/**
 * D-101, D-102, K-84, D-88: the model gate in the exit, over fakes for Workers AI and the control plane
 * and the real budget object. A call is checked (switch, caller, model, then the budget object's
 * scope, jurisdiction, hold and bytes) before the provider is called; it answers one float32 vector
 * per text and the model that made them; its ledger line is written after the answer, or kept by the
 * budget object until the next admit records it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDecimal, modelAttribution, modelUsageLine } from '@substrat-run/contracts';
import { embeddingModel, MODEL_CATALOG, UNIT_RATE_CARD, type EmbeddingCatalogEntry, type EmbeddingModelChoice, type TextUnitRate } from '@substrat-run/model-providers';
import { RECORD_TIMEOUT_MS } from '../src/model-budget.js';
import { embedThroughGate, type GateRuntime, type ModelGateEnv } from '../src/model-gate.js';
import { APP, SCOPE, TENANT, world, type WorldOptions } from './model-gate-world.js';

const BGE = 'cloudflare:@cf/baai/bge-m3';
const NOW = Date.UTC(2026, 11, 12, 12);
const props = { app: APP, driver: 'graph' };
const claim = { tenantId: TENANT, scopeId: SCOPE, app: APP };
const bge = MODEL_CATALOG.find((entry) => entry.id === BGE) as EmbeddingCatalogEntry;
const bgeRate = UNIT_RATE_CARD.find((rate) => `${rate.provider}:${rate.modelId}` === BGE) as TextUnitRate;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

/** Workers AI's plain embedding answer for `texts`, as bge-m3 gives it: `data` rows and their `shape`. */
const embeddings = (texts: readonly string[], dimensions = 1024) => ({
  data: texts.map((_, i) => Array.from({ length: dimensions }, (_, j) => i + j / 1024)),
  shape: [texts.length, dimensions],
  pooling: 'cls',
});

function gate(options: WorldOptions & { ai?: (model: string, inputs: { text: string[] }) => Promise<unknown>; env?: Partial<ModelGateEnv>; models?: GateRuntime['models'] } = {}) {
  const w = world({ dailyBytes: '1000000', ...options });
  const ai = { run: vi.fn(async (model: string, inputs: { text: string[] }, _options?: unknown) => (options.ai ? options.ai(model, inputs) : embeddings(inputs.text))) };
  const env: ModelGateEnv = { ...w.env, MODEL_GATE: 'on', MODEL_BUDGET: w.ns, AI: ai, ...options.env };
  const deferred: (() => Promise<unknown>)[] = [];
  const log = vi.fn();
  let requests = 0;
  const runtime: GateRuntime = {
    defer: (work) => {
      deferred.push(work);
    },
    now: () => NOW,
    requestId: () => `req-${++requests}`,
    log,
    ...(options.models ? { models: options.models } : {}),
  };
  const day = () => w.cell('day') as { spent: number; reserved: number } | undefined;
  return {
    ...w,
    ai,
    env,
    log,
    day,
    embed: (request: unknown, over: { props?: unknown; claim?: unknown } = {}) =>
      embedThroughGate(env, 'props' in over ? over.props : props, 'claim' in over ? over.claim : claim, request, runtime),
    /** Run what the gate left for after its answer, and what the budget objects left running after theirs. */
    settled: async () => {
      while (deferred.length > 0) await deferred.shift()!();
      await w.drain();
    },
  };
}

describe('answered', () => {
  it('answers one float32 vector per text with the model and its dimensions, and its line is written after the answer', async () => {
    const g = gate();
    const answer = await g.embed({ texts: ['alpha', 'beta', 'gåta'] });
    expect(answer).toMatchObject({ ok: true, model: BGE, dimensions: 1024, usage: { texts: 3, bytes: 14, inputTokens: null } });
    if (!answer.ok) throw new Error('answered');
    expect(answer.vectors).toBeInstanceOf(Float32Array);
    expect(answer.vectors.length).toBe(3 * 1024);
    expect(answer.vectors[1024 + 512]).toBeCloseTo(1.5);
    expect(g.ai.run).toHaveBeenCalledWith('@cf/baai/bge-m3', { text: ['alpha', 'beta', 'gåta'], truncate_inputs: false }, {
      gateway: { id: 'default', metadata: expect.any(Object), collectLog: false },
    });
    // Nothing is written while the caller waits.
    expect(g.plane.record).not.toHaveBeenCalled();
    await g.settled();
    expect(g.plane.record).toHaveBeenCalledTimes(1);
    const [line, requestId] = g.plane.record.mock.calls[0]!;
    expect(requestId).toBe('req-1');
    const parsed = modelUsageLine.parse(line);
    expect(Object.keys(parsed.attribution)).toHaveLength(5);
    expect(modelAttribution.parse(parsed.attribution)).toEqual({
      tenant: TENANT,
      scope: SCOPE,
      vertical: APP,
      version: 'store:graph',
      operation: 'store:graph/embed',
    });
    expect(parsed).toMatchObject({
      model: BGE,
      provider: 'cloudflare',
      modelId: '@cf/baai/bge-m3',
      reported: true,
      inputTokens: 0,
      unit: 'text-byte',
      quantity: 14,
      // 14 bytes is 3.5 tokens at 4 bytes a token, $0.0000000413: under $0.000001, so 0 and carried to the pair's next line.
      listUsd: '0',
    });
    // The gateway carries the same five keys the line does.
    expect(g.ai.run.mock.calls[0]![2]).toMatchObject({ gateway: { metadata: parsed.attribution } });
    expect(g.day()).toMatchObject({ spent: 14, reserved: 0 });
  });

  it('prices the bytes sent at the rate the model resolved to', async () => {
    const g = gate({ dailyBytes: '4000000' });
    const text = 'x'.repeat(32 * 1024);
    await g.embed({ texts: Array.from({ length: 100 }, () => text), model: BGE });
    await g.settled();
    const line = modelUsageLine.parse(g.plane.record.mock.calls[0]![0]);
    // 3 276 800 bytes is 819 200 tokens at $0.0118 per 1M: $0.00966656, charged 0.009666 and the rest carried.
    expect(line).toMatchObject({ quantity: 3_276_800, listUsd: '0.009666' });
  });

  it("sums many short calls' lines to what their bytes cost together, though each alone is under $0.000001", async () => {
    const g = gate();
    // 400 calls of one 50-byte text are 20 000 bytes, 5 000 tokens at $0.0118 per 1M: $0.000059.
    for (let i = 0; i < 400; i += 1) await g.embed({ texts: ['x'.repeat(50)] });
    await g.settled();
    const lines = g.plane.record.mock.calls.map(([line]) => modelUsageLine.parse(line));
    expect(lines).toHaveLength(400);
    expect(lines.reduce((sum, line) => addDecimal(sum, line.listUsd ?? '0'), '0')).toBe('0.000059');
  });

  it('makes one budget-object call while the caller waits; the settle comes after the answer', async () => {
    const g = gate();
    await g.embed({ texts: ['a'] });
    expect(g.calls.map((c) => c.path)).toEqual(['/admit']);
    await g.settled();
    expect(g.calls.map((c) => c.path)).toEqual(['/admit', '/settle']);
  });

  it('answers a replaced model by its own name before its sunset, and refuses it after, naming its replacement', async () => {
    const old: EmbeddingCatalogEntry = {
      ...bge,
      id: 'cloudflare:@cf/baai/bge-old',
      status: 'replaced',
      replaced: '2026-12-01',
      sunset: '2027-03-01',
      replacedBy: BGE,
    } as EmbeddingCatalogEntry;
    const models = (id: string | undefined, now: number): EmbeddingModelChoice =>
      id === old.id
        ? now >= Date.UTC(2027, 2, 1)
          ? { ok: false, code: 'model-sunset', detail: `${old.id} was replaced by ${BGE}, and its sunset was 2027-03-01`, replacedBy: BGE }
          : { ok: true, model: old, price: { pricedBy: 'text-byte', rate: bgeRate } }
        : embeddingModel(id, now);
    const g = gate({ models });
    expect(await g.embed({ texts: ['a'], model: old.id })).toMatchObject({ ok: true, model: old.id, dimensions: 1024 });
    expect(g.ai.run.mock.calls[0]![0]).toBe('@cf/baai/bge-old');
    const late = gate({ models });
    const answer = await embedThroughGate(late.env, props, claim, { texts: ['a'], model: old.id }, { defer: () => undefined, models, now: () => Date.UTC(2027, 2, 1) });
    expect(answer).toEqual({ ok: false, status: 410, code: 'model-sunset', detail: expect.stringContaining(BGE), replacedBy: BGE });
    expect(late.ai.run).toHaveBeenCalledTimes(0);
  });
});

describe('refused before the provider is called', () => {
  it('answers 503 not-offered with the switch off, reading and calling nothing', async () => {
    for (const MODEL_GATE of [undefined, 'off', 'ON', '']) {
      const g = gate({ env: { MODEL_GATE } });
      expect(await g.embed({ texts: ['a'] }), String(MODEL_GATE)).toMatchObject({ ok: false, status: 503, code: 'not-offered' });
      expect(g.ai.run).not.toHaveBeenCalled();
      expect(g.calls).toEqual([]);
      expect(g.plane.scope).not.toHaveBeenCalled();
    }
  });

  it.each(['eu', 'us'] as const)('refuses a scope in %s with 403 and the reason the app can show (K-84)', async (jurisdiction) => {
    const g = gate({ scope: async () => ({ ok: true, jurisdiction, heldUntil: null }) });
    expect(await g.embed({ texts: ['a'] })).toEqual({
      ok: false,
      status: 403,
      code: 'jurisdiction',
      detail: `no embedding model the platform offers serves a scope in ${jurisdiction}`,
    });
    expect(g.ai.run).not.toHaveBeenCalled();
  });

  it('refuses a held team with 403 (D-88), and a scope not on record', async () => {
    const held = gate({ scope: async () => ({ ok: true, jurisdiction: 'global', heldUntil: '2027-01-01T00:00:00.000Z' }) });
    expect(await held.embed({ texts: ['a'] })).toMatchObject({ ok: false, status: 403, code: 'held' });
    const gone = gate({ scope: async () => ({ ok: false, detail: 'not on record' }) });
    expect(await gone.embed({ texts: ['a'] })).toMatchObject({ ok: false, status: 403, code: 'not-on-record' });
    expect(held.ai.run).not.toHaveBeenCalled();
    expect(gone.ai.run).not.toHaveBeenCalled();
  });

  it('refuses with 429 and when the budget opens once the day is spent', async () => {
    const g = gate({ dailyBytes: '4' });
    expect(await g.embed({ texts: ['abcde'] })).toMatchObject({ ok: false, status: 429, code: 'budget', retryAfter: 12 * 3600 });
    expect(g.ai.run).not.toHaveBeenCalled();
  });

  it('refuses a claim whose app is not the binding’s, with 403, before the model or the budget', async () => {
    const g = gate();
    expect(await g.embed({ texts: ['a'] }, { claim: { ...claim, app: 'notes' } })).toMatchObject({ ok: false, status: 403, code: 'not-on-record' });
    expect(g.calls).toEqual([]);
  });

  it('refuses an unknown model with 404, a chat model included', async () => {
    const g = gate();
    for (const model of ['cloudflare:@cf/baai/bge-large-en-v1.5', 'anthropic:claude-opus-5']) {
      expect(await g.embed({ texts: ['a'], model }), model).toMatchObject({ ok: false, status: 404, code: 'unknown-model' });
    }
    expect(g.calls).toEqual([]);
  });

  it('refuses a request that is not one with 400, and a binding with no props with 503', async () => {
    const g = gate();
    expect(await g.embed({ texts: Array.from({ length: 101 }, () => 'a') })).toMatchObject({ ok: false, status: 400, code: 'bad-request' });
    expect(await g.embed({ texts: ['a'], tenantId: TENANT })).toMatchObject({ ok: false, status: 400, code: 'bad-request' });
    expect(await g.embed({ texts: ['a'] }, { claim: { tenantId: TENANT } })).toMatchObject({ ok: false, status: 400, code: 'bad-request' });
    expect(await g.embed({ texts: ['a'] }, { props: undefined })).toMatchObject({ ok: false, status: 503, code: 'not-offered' });
    expect(g.calls).toEqual([]);
    expect(g.ai.run).not.toHaveBeenCalled();
  });

  it('refuses a model priced by reported tokens, which the binding never reports, rather than record it unpriced', async () => {
    const tokens = { ...bge, id: 'cloudflare:@cf/baai/bge-tokens', pricedBy: 'tokens', rateCardIndex: 0 } as unknown as EmbeddingCatalogEntry;
    const g = gate({ models: () => ({ ok: true, model: tokens, price: { pricedBy: 'tokens', rate: {} as never } }) });
    expect(await g.embed({ texts: ['a'], model: tokens.id })).toMatchObject({ ok: false, status: 503, code: 'not-offered' });
    expect(g.calls).toEqual([]);
    expect(g.ai.run).not.toHaveBeenCalled();
  });

  it('answers 503 unavailable when the budget object cannot be reached, and calls no provider', async () => {
    const g = gate({ env: { MODEL_BUDGET: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Promise.reject(new Error('gone')) }) } as never } });
    expect(await g.embed({ texts: ['a'] })).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
    expect(g.ai.run).not.toHaveBeenCalled();
  });

  it('answers 503 unavailable, and reserves nothing, when choosing or pricing the model throws', async () => {
    const g = gate({
      models: () => {
        throw new Error('catalog broken');
      },
    });
    expect(await g.embed({ texts: ['a'] })).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
    const priced = gate({ models: () => ({ ok: true, model: bge, price: { pricedBy: 'text-byte', rate: { ...bgeRate, bytesPerToken: 1.5 } } }) });
    expect(await priced.embed({ texts: ['a'] })).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
    expect(g.calls).toEqual([]);
    // The budget object prices the call in the step that reserves it, so a rate it cannot price reserves nothing.
    expect(priced.day()).toBeUndefined();
    expect(g.ai.run).not.toHaveBeenCalled();
    expect(priced.ai.run).not.toHaveBeenCalled();
  });

  it('answers 503 not-offered when switched on without the bindings it needs', async () => {
    for (const missing of ['AI', 'MODEL_BUDGET', 'MODEL_GATE_CALLS'] as const) {
      const g = gate({ env: { [missing]: undefined } });
      expect(await g.embed({ texts: ['a'] }), missing).toMatchObject({ ok: false, status: 503, code: 'not-offered' });
      expect(g.ai.run).not.toHaveBeenCalled();
    }
  });
});

describe('the provider’s answer', () => {
  it.each([
    ['a shape of the wrong width', (texts: string[]) => embeddings(texts, 768)],
    ['a shape that does not match its rows', (texts: string[]) => ({ ...embeddings(texts), shape: [texts.length + 1, 1024] })],
    ['a short row', (texts: string[]) => ({ ...embeddings(texts), data: [[0.1], ...embeddings(texts).data.slice(1)] })],
    ['a number that is not one', (texts: string[]) => ({ ...embeddings(texts), data: embeddings(texts).data.map((row) => row.map(() => Number.NaN)) })],
    ['a number past what a float32 holds', (texts: string[]) => ({ ...embeddings(texts), data: embeddings(texts).data.map((row) => row.map(() => 1e39)) })],
    ['a ranking', () => ({ response: [{ id: 0, score: 0.9 }] })],
    ['an async receipt', () => ({ request_id: 'r1' })],
    ['nothing', () => null],
  ])('refuses %s with 502, gives the reserve back and records nothing', async (_why, answer) => {
    const g = gate({ ai: async (_m, inputs) => answer(inputs.text) });
    expect(await g.embed({ texts: ['a', 'b'] })).toMatchObject({ ok: false, status: 502, code: 'provider' });
    await g.settled();
    expect(g.day()).toMatchObject({ spent: 0, reserved: 0 });
    expect(g.plane.record).not.toHaveBeenCalled();
  });

  it('answers 400, never a 500, when the provider says a text is longer than its context, and gives the reserve back', async () => {
    for (const message of ['AiError: 5006: Input is too long', 'input exceeds the maximum context length of 8192 tokens']) {
      const g = gate({ ai: async () => Promise.reject(new Error(message)) });
      const answer = await g.embed({ texts: ['a'] });
      expect(answer, message).toEqual({ ok: false, status: 400, code: 'bad-request', detail: `a text is longer than ${BGE} takes as one input; send it as shorter texts` });
      await g.settled();
      expect(g.day()).toMatchObject({ spent: 0, reserved: 0 });
    }
  });

  it('answers 502 for any other provider failure with a fixed sentence, logs what the provider said, and gives the reserve back', async () => {
    const g = gate({ ai: async () => Promise.reject(new Error('AiError: 3040: capacity on host 10.0.0.7')) });
    expect(await g.embed({ texts: ['a'] })).toEqual({ ok: false, status: 502, code: 'provider', detail: `${BGE} failed the call; try again` });
    expect(g.log).toHaveBeenCalledWith('model-gate.provider-failed', { requestId: 'req-1', model: BGE, error: 'AiError: 3040: capacity on host 10.0.0.7' });
    await g.settled();
    expect(g.day()).toMatchObject({ spent: 0, reserved: 0 });
    expect(g.plane.record).not.toHaveBeenCalled();
  });
});

describe('the ledger line after the answer', () => {
  it('records through the binding as a stub holds it: one line per answered call, and nothing kept', async () => {
    const g = gate();
    for (let i = 0; i < 3; i++) expect(await g.embed({ texts: ['a'] })).toMatchObject({ ok: true });
    await g.settled();
    expect([...g.ledger.keys()]).toEqual(['req-1', 'req-2', 'req-3']);
    expect(g.keys('line:')).toEqual([]);
    expect(g.log).not.toHaveBeenCalled();
  });

  it('sends a line it could not record with the settle, and the next admit records it: exactly one line', async () => {
    let up = false;
    const g = gate({
      record: async (line, requestId) => {
        if (!up) throw new Error('control plane down');
        const recorded = !g.ledger.has(String(requestId));
        g.ledger.set(String(requestId), line);
        return { ok: true, recorded };
      },
    });
    expect(await g.embed({ texts: ['a'] })).toMatchObject({ ok: true });
    await g.settled();
    expect(g.plane.record).toHaveBeenCalledTimes(1);
    expect(g.keys('line:')).toEqual(['line:req-1']);
    expect(g.calls.map((c) => c.path)).toEqual(['/admit', '/settle']);
    // The deferred line is logged whole, so it can be recorded by hand if nothing ever flushes it.
    expect(g.log).toHaveBeenCalledWith('model-gate.record-deferred', {
      requestId: 'req-1',
      error: 'control plane down',
      line: expect.objectContaining({ unit: 'text-byte', quantity: 1 }),
    });
    up = true;
    expect(await g.embed({ texts: ['b'] })).toMatchObject({ ok: true });
    await g.settled();
    expect([...g.ledger.keys()].sort()).toEqual(['req-1', 'req-2']);
    expect(modelUsageLine.parse(g.ledger.get('req-1'))).toMatchObject({ quantity: 1, unit: 'text-byte' });
    expect(g.keys('line:')).toEqual([]);
    expect(g.log).toHaveBeenCalledTimes(1);
  });

  it('counts a record that hangs as failed after RECORD_TIMEOUT_MS, so the settle still runs and carries the line', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    const g = gate({ record: () => new Promise(() => undefined) });
    expect(await g.embed({ texts: ['a'] })).toMatchObject({ ok: true });
    const settled = g.settled();
    await vi.advanceTimersByTimeAsync(RECORD_TIMEOUT_MS);
    await settled;
    expect(g.day()).toMatchObject({ spent: 1, reserved: 0 });
    expect(g.keys('line:')).toEqual(['line:req-1']);
    expect(g.log).toHaveBeenCalledWith('model-gate.record-deferred', expect.objectContaining({ requestId: 'req-1', error: expect.stringMatching(/within 10000 ms/) }));
  });

  it('logs the whole line under its request id when neither the control plane nor the budget took it, and never fails the answer', async () => {
    const g = gate({ record: async () => Promise.reject(new Error('control plane down')) });
    const { ns } = g;
    g.env.MODEL_BUDGET = {
      idFromName: (n: string) => ns.idFromName(n),
      get: (id: DurableObjectId) => {
        const obj = ns.get(id);
        return { fetch: (url: string, init: RequestInit) => (url.endsWith('/settle') ? Promise.reject(new Error('budget gone')) : obj.fetch(url, init)) };
      },
    } as unknown as DurableObjectNamespace;
    expect(await g.embed({ texts: ['a'] })).toMatchObject({ ok: true });
    await g.settled();
    expect(g.log).toHaveBeenCalledWith('model-gate.record-failed', {
      requestId: 'req-1',
      error: 'control plane down',
      line: expect.objectContaining({ unit: 'text-byte', quantity: 1 }),
    });
  });

  it('logs a refused line once and keeps it nowhere: no retry changes a refusal', async () => {
    const g = gate({ record: async () => ({ ok: false, detail: 'not a scope of todo' }) });
    await g.embed({ texts: ['a'] });
    await g.settled();
    expect(g.plane.record).toHaveBeenCalledTimes(1);
    expect(g.keys('line:')).toEqual([]);
    expect(g.log).toHaveBeenCalledWith('model-gate.record-refused', expect.objectContaining({ requestId: 'req-1', detail: 'not a scope of todo' }));
  });
});
