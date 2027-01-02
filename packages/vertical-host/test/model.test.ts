/**
 * The model host's promise: one governed call, one honest line, no provider named.
 *
 * The model is the AI SDK's own mock, reached through an injected direct-provider
 * factory — the exact seam a Worker uses for `createAnthropic` — so what is under test
 * is the governance around the call, not any provider's wire format.
 */
import { describe, expect, it } from 'vitest';
import { APICallError } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { REGION_UNAVAILABLE_BINDING, scopeId, tenantId, z, type ModelUsageLine } from '@substrat-run/contracts';
import { foldModelUsage } from '@substrat-run/kernel';
import { listCostOfUnits } from '@substrat-run/model-providers';
import { createModelHost, MODEL_MAX_STEPS, stepTokensOf, type ModelIntent } from '../src/model.js';

const attribution = {
  tenant: tenantId.parse('01ARZ3NDEKTSV4RRFFQ69G5FAV'),
  scope: scopeId.parse('01BX5ZZKBKACTAV9WEVGEMMVRZ'),
  vertical: '@substrat-run/demo-ticket0',
  version: '0.1.0',
  operation: 'ticket0/answer',
};

const mockModel = (usage: Partial<{ input: number; output: number; cacheRead: number }> | null, text = 'Forty-two.') =>
  new MockLanguageModelV3({
    doGenerate: {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: {
          total: usage?.input,
          noCache: usage && usage.input !== undefined ? usage.input - (usage.cacheRead ?? 0) : undefined,
          cacheRead: usage?.cacheRead,
          cacheWrite: undefined,
        },
        outputTokens: { total: usage?.output, text: usage?.output, reasoning: undefined },
      },
      warnings: [],
    } as never,
  });

/** A host whose "anthropic" row is the mock — credentials present, factory injected. */
function hostWith(model: MockLanguageModelV3, extra: Partial<Parameters<typeof createModelHost>[0]> = {}) {
  let tick = 0;
  return createModelHost({
    env: { ANTHROPIC_API_KEY: 'k' },
    factories: { anthropic: () => () => model as never },
    now: () => new Date(1_700_000_000_000 + 250 * tick++),
    ...extra,
  });
}

describe('run', () => {
  it('prices the reported usage from the rate card and hands one line to the ledger', async () => {
    const lines: ModelUsageLine[] = [];
    const host = hostWith(mockModel({ input: 100_000, output: 10_000, cacheRead: 0 }), {
      record: (line) => void lines.push(line),
    });
    const run = await host.run({ spec: 'claude-opus-5', attribution, prompt: 'What is the answer?' });

    expect(run.text).toBe('Forty-two.');
    expect(run.label).toBe('anthropic/claude-opus-5');
    expect(lines).toHaveLength(1);
    expect(run.line).toBe(lines[0]);
    // 100k × $5/1M + 10k × $25/1M = 0.5 + 0.25 — the same list price the card gives the builder.
    expect(run.line).toMatchObject({
      model: 'anthropic:claude-opus-5',
      provider: 'anthropic',
      modelId: 'claude-opus-5',
      reported: true,
      inputTokens: 100_000,
      outputTokens: 10_000,
      listUsd: '0.75',
      attribution,
      elapsedMs: 250,
    });
    expect(run.line.at).toBe(new Date(1_700_000_000_250).toISOString());
  });

  it('never estimates: a provider that reports no usage yields zero tokens, reported:false, no price', async () => {
    const host = hostWith(mockModel(null));
    const run = await host.run({ spec: 'anthropic:claude-opus-5', attribution, prompt: 'hi' });
    expect(run.line).toMatchObject({ reported: false, inputTokens: 0, outputTokens: 0, listUsd: null });
  });

  it('is unpriced, not $0, for a model the card does not know', async () => {
    const host = hostWith(mockModel({ input: 10, output: 10 }));
    const run = await host.run({ spec: 'anthropic:claude-unknown-9', attribution, prompt: 'hi' });
    expect(run.line.listUsd).toBeNull();
    expect(run.line.reported).toBe(true);
  });

  it('consults the guard before the bytes go out, and a refusal runs nothing and records nothing', async () => {
    const model = mockModel({ input: 1, output: 1 });
    const seen: ModelIntent[] = [];
    const lines: ModelUsageLine[] = [];
    const host = hostWith(model, {
      guard: (intent) => {
        seen.push(intent);
        throw new Error('daily budget of $5.00 exhausted for this desk');
      },
      record: (line) => void lines.push(line),
    });
    await expect(host.run({ spec: 'claude-opus-5', attribution, prompt: 'hi' })).rejects.toThrow(/daily budget/);
    // The guard sees the CANONICAL spec, so a policy written against
    // `anthropic:claude-opus-5` cannot be dodged by passing the shorthand.
    expect(seen).toEqual([{ spec: 'anthropic:claude-opus-5', attribution }]);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });

  it('a ledger that cannot write fails the run — a call that was not recorded must not look recorded', async () => {
    const host = hostWith(mockModel({ input: 1, output: 1 }), {
      record: () => {
        throw new Error('ledger unavailable');
      },
    });
    await expect(host.run({ spec: 'claude-opus-5', attribution, prompt: 'hi' })).rejects.toThrow(/ledger unavailable/);
  });

  it('refuses an unconfigured row before the guard, with the platform’s own words', async () => {
    let guarded = 0;
    const host = createModelHost({ env: {}, guard: () => void guarded++ });
    await expect(host.run({ spec: 'scaleway:llama-3.3-70b-instruct', attribution, prompt: 'hi' })).rejects.toThrow(
      /SCALEWAY_API_KEY is not set on the platform/,
    );
    expect(guarded).toBe(0);
  });

  it("a region that offers no AI answers every model call with its own words, before the guard and any provider (#4648)", async () => {
    let guarded = 0;
    const lines: ModelUsageLine[] = [];
    const host = hostWith(mockModel({ input: 1, output: 1 }), {
      env: { ANTHROPIC_API_KEY: 'k', [REGION_UNAVAILABLE_BINDING]: 'ai' },
      guard: () => void guarded++,
      record: (l) => void lines.push(l),
    });
    const refusal = { code: 'unavailable', message: 'This region does not offer an AI model.', extensions: { reason: 'region_does_not_offer_ai' } };
    await expect(host.run({ spec: 'claude-opus-5', attribution, prompt: 'hi' })).rejects.toMatchObject(refusal);
    await expect(host.transcribe({ spec: 'whisper', attribution } as never)).rejects.toMatchObject(refusal);
    await expect(host.decide({ spec: 'claude-opus-5', attribution } as never)).rejects.toMatchObject(refusal);
    expect([guarded, lines.length]).toEqual([0, 0]);
    // a region lacking only mail leaves the model alone
    const other = hostWith(mockModel({ input: 1, output: 1 }), { env: { ANTHROPIC_API_KEY: 'k', [REGION_UNAVAILABLE_BINDING]: 'mail' } });
    await expect(other.run({ spec: 'claude-opus-5', attribution, prompt: 'hi' })).resolves.toBeDefined();
  });

  it('refuses a local row: a hosted runtime cannot dial localhost', async () => {
    const host = createModelHost({ env: {} });
    await expect(host.run({ spec: 'ollama:qwen3-coder', attribution, prompt: 'hi' })).rejects.toThrow(/local-machine/);
  });

  it('a malformed attribution is refused BEFORE the call, so a sixth key costs nothing', async () => {
    const model = mockModel({ input: 1, output: 1 });
    const lines: ModelUsageLine[] = [];
    let guarded = 0;
    const host = hostWith(model, { guard: () => void guarded++, record: (l) => void lines.push(l) });
    await expect(
      host.run({
        spec: 'claude-opus-5',
        attribution: { ...attribution, install: 'x' } as never,
        prompt: 'hi',
      }),
    ).rejects.toThrow();
    // The point of moving the parse to the top: no provider call, no spend, and
    // nothing half-recorded. Validated after the fact, this cost a model call.
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(guarded).toBe(0);
    expect(lines).toHaveLength(0);
  });
});

/**
 * A streamed reply: reasoning, then the text in pieces, then the finish with its usage. `fail`
 * makes the provider fail before any output (`before`) or after part of the text (`partway`).
 */
const streamingModel = (fail?: 'before' | 'partway') =>
  new MockLanguageModelV3({
    doStream: async () => {
      const closed = new APICallError({ message: 'other side closed', url: 'https://gateway.invalid', requestBodyValues: {}, statusCode: 503, isRetryable: true });
      // The HTTP call itself failing: the SDK would otherwise hide it behind `NoOutputGeneratedError`.
      if (fail === 'before') throw closed;
      const chunks: unknown[] = [
        { type: 'stream-start', warnings: [] },
        { type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', delta: 'weighing it' }, { type: 'reasoning-end', id: 'r' },
        { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Forty' },
        ...(fail === 'partway' ? [{ type: 'error', error: closed }] : []),
        { type: 'text-delta', id: 't', delta: '-two.' }, { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { unified: 'length', raw: 'length' }, usage: { inputTokens: { total: 100_000, noCache: 100_000, cacheRead: 0, cacheWrite: undefined }, outputTokens: { total: 10_000, text: 9_000, reasoning: 1_000 } } },
      ];
      return { stream: simulateReadableStream({ chunks }) } as never;
    },
  });

describe('run, streamed (#2365)', () => {
  it('assembles the streamed reply into the same run and line an unstreamed call gives', async () => {
    const lines: ModelUsageLine[] = [];
    const host = hostWith(streamingModel(), { record: (line) => void lines.push(line) });
    const run = await host.run({ spec: 'claude-opus-5', attribution, prompt: 'What is the answer?', stream: true, maxRetries: 0 });

    expect(run.text).toBe('Forty-two.');
    expect(run.finishReason).toBe('length');
    expect(run.steps).toHaveLength(1);
    expect(lines).toEqual([run.line]);
    expect(run.line).toMatchObject({ reported: true, inputTokens: 100_000, outputTokens: 10_000, listUsd: '0.75' });
  });

  it.each(['before', 'partway'] as const)('a stream that fails %s throws the provider’s own error and records nothing', async (fail) => {
    const lines: ModelUsageLine[] = [];
    const host = hostWith(streamingModel(fail), { record: (line) => void lines.push(line) });
    const run = host.run({ spec: 'claude-opus-5', attribution, prompt: 'hi', stream: true, maxRetries: 0 });
    // The provider's error, status and retryability intact, so a caller's retry rule still reads
    // it; never the partial "Forty" read as a reply.
    await expect(run).rejects.toMatchObject({ name: 'AI_APICallError', statusCode: 503, isRetryable: true });
    expect(lines).toHaveLength(0);
  });
});

describe('the Workers AI binding', () => {
  /** A stand-in for `env.AI` — `workers-ai-provider` only needs an object to wrap. */
  const aiBinding = { run: async () => ({ response: 'bound' }) };

  it('makes the cloudflare row runnable with NO credential in the environment', () => {
    const bare = createModelHost({ env: {} });
    expect(bare.status('cloudflare:@cf/meta/llama-3.1-8b-instruct-fast')).toMatchObject({
      configured: false,
      missing: ['CLOUDFLARE_AI_API_TOKEN', 'CLOUDFLARE_AI_BASE_URL'],
    });

    // The binding IS the configuration: nothing is missing, because nothing is needed.
    const bound = createModelHost({ env: {}, aiBinding });
    expect(bound.status('cloudflare:@cf/meta/llama-3.1-8b-instruct-fast')).toMatchObject({
      configured: true,
      missing: [],
    });
  });

  it('does NOT treat a direct row’s factory as credential-free — status must not outrun run()', async () => {
    // `createAnthropic` is the package, not a capability: the row still needs its key.
    // Reported as configured, a settings screen would call this runnable and the call
    // would then fail — status lying about the one thing it exists to answer.
    const host = createModelHost({ env: {}, factories: { anthropic: (() => () => null) as never } });
    expect(host.status('anthropic:claude-opus-5')).toMatchObject({
      configured: false,
      missing: ['ANTHROPIC_API_KEY'],
    });
    // And run() agrees, which is the property that was broken.
    await expect(host.run({ spec: 'anthropic:claude-opus-5', attribution, prompt: 'hi' })).rejects.toThrow(
      /ANTHROPIC_API_KEY/,
    );
  });

  it('routes the call through AI Gateway with the attribution, and keeps no log of it (#3320)', async () => {
    // Without a gateway a binding call is a plain Workers AI call: it carries a model and
    // neurons and nothing that names a tenant, scope or vertical.
    const seen: unknown[] = [];
    const recording = {
      run: async (_model: string, _inputs: unknown, options: unknown) => {
        seen.push(options);
        return { response: 'bound', usage: { prompt_tokens: 9, completion_tokens: 1 } };
      },
    };
    const spec = 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fast';
    const run = await createModelHost({ env: {}, aiBinding: recording }).run({ spec, attribution, prompt: 'hi', maxRetries: 0 });
    expect(run.text).toBe('bound');
    expect(seen).toEqual([
      expect.objectContaining({ gateway: { id: 'default', metadata: { ...attribution }, collectLog: false } }),
    ]);

    // A gateway the platform named is the one the call goes through.
    await createModelHost({ env: { CLOUDFLARE_AI_GATEWAY_ID: 'substrat' }, aiBinding: recording }).run({ spec, attribution, prompt: 'hi', maxRetries: 0 });
    expect(seen[1]).toMatchObject({ gateway: { id: 'substrat' } });
  });

  it('leaves every other row alone — the binding is one row’s transport, not a global', () => {
    const bound = createModelHost({ env: {}, aiBinding });
    expect(bound.status('scaleway:llama-3.3-70b-instruct')).toMatchObject({
      configured: false,
      missing: ['SCALEWAY_API_KEY'],
    });
    expect(bound.status('anthropic:claude-opus-5').configured).toBe(false);
  });
});

describe('status', () => {
  it('says whether the platform holds what the row needs, without running anything', () => {
    const host = createModelHost({ env: { CLOUDFLARE_AI_BASE_URL: 'https://x/ai/v1' } });
    expect(host.status('cloudflare:@cf/meta/llama-3.1-8b-instruct-fast')).toEqual({
      spec: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fast',
      label: 'cloudflare/@cf/meta/llama-3.1-8b-instruct-fast',
      provider: 'cloudflare',
      modelId: '@cf/meta/llama-3.1-8b-instruct-fast',
      configured: false,
      missing: ['CLOUDFLARE_AI_API_TOKEN'],
      hosting: {
        vendor: 'Cloudflare (Workers AI)',
        location: 'global (Cloudflare network) · vendor/model ids partner-served',
        host: 'x',
        // A platform row is never local, whatever its endpoint says.
        local: false,
        dataNote: 'Inputs — sent to this provider.',
      },
    });
    expect(host.status('claude-opus-5').spec).toBe('anthropic:claude-opus-5');
  });
});

describe('stepTokensOf', () => {
  it('maps the AI SDK usage shape onto the rate card’s, cache slices included', () => {
    expect(
      stepTokensOf({
        inputTokens: 1000,
        outputTokens: 50,
        totalTokens: 1050,
        inputTokenDetails: { noCacheTokens: 200, cacheReadTokens: 800, cacheWriteTokens: undefined },
        outputTokenDetails: { textTokens: 50, reasoningTokens: undefined },
      } as never),
    ).toEqual({ reported: true, inputTokens: 1000, outputTokens: 50, cachedInputTokens: 800, cacheWriteTokens: 0 });
  });
});

describe('run with tools (#2283)', () => {
  const usage = (input: number, output: number) => ({
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  });
  /** A model that calls `lookup` once, then answers from what it returned. */
  const toolModel = () => {
    const prompts: unknown[] = [];
    const model = new MockLanguageModelV3({
      doGenerate: async (options: { prompt: unknown }) => {
        prompts.push(options.prompt);
        return (prompts.length === 1
          ? {
              content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: JSON.stringify({ id: 'F1' }) }],
              finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
              usage: usage(1_000, 50),
              warnings: [],
            }
          : {
              content: [{ type: 'text', text: 'F1 failed 3 times.' }],
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: usage(1_200, 20),
              warnings: [],
            }) as never;
      },
    });
    return { model, prompts };
  };
  const lookup = (seen: unknown[]) => ({
    description: 'Look up a finding',
    input: z.object({ id: z.string() }),
    execute: async (input: { id: string }) => {
      seen.push(input);
      return { id: input.id, count: 3 };
    },
  });

  it('runs a tool the model calls, hands its result back, and reports each step', async () => {
    const { model, prompts } = toolModel();
    const seen: unknown[] = [];
    const lines: ModelUsageLine[] = [];
    let guarded = 0;
    const host = hostWith(model, { record: (l) => void lines.push(l), guard: () => void guarded++ });
    const run = await host.run({
      spec: 'claude-opus-5',
      attribution,
      messages: [
        { role: 'user', content: 'What is F1?' },
      ],
      tools: { lookup: lookup(seen) },
    });

    expect(seen).toEqual([{ id: 'F1' }]);
    expect(run.text).toBe('F1 failed 3 times.');
    expect(run.steps).toEqual([
      { text: '', toolCalls: [{ callId: 'c1', tool: 'lookup', input: { id: 'F1' } }], toolResults: [{ callId: 'c1', tool: 'lookup', output: { id: 'F1', count: 3 } }], toolErrors: [] },
      { text: 'F1 failed 3 times.', toolCalls: [], toolResults: [], toolErrors: [] },
    ]);
    // The second model call saw the tool's output.
    expect(JSON.stringify(prompts[1])).toContain('"count":3');
    // One decision to spend, one line, both steps' tokens in it.
    expect(guarded).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ inputTokens: 2_200, outputTokens: 70, reported: true });
    expect(lines[0]!.listUsd).not.toBeNull();
  });

  it('stops at maxSteps, so a model that keeps calling tools cannot run on', async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        calls += 1;
        return {
          content: [{ type: 'tool-call', toolCallId: `c${calls}`, toolName: 'lookup', input: JSON.stringify({ id: 'F1' }) }],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: usage(10, 1),
          warnings: [],
        } as never;
      },
    });
    const run = await hostWith(model).run({ spec: 'claude-opus-5', attribution, prompt: 'loop', tools: { lookup: lookup([]) }, maxSteps: 2 });
    expect(calls).toBe(2);
    expect(run.steps).toHaveLength(2);
  });

  it('refuses a malformed request before the guard, so nothing is spent on it', async () => {
    let guarded = 0;
    const host = hostWith(mockModel({ input: 1, output: 1 }), { guard: () => void guarded++ });
    await expect(host.run({ spec: 'claude-opus-5', attribution })).rejects.toThrow(/exactly one of `prompt` and `messages`/);
    await expect(
      host.run({ spec: 'claude-opus-5', attribution, prompt: 'a', messages: [{ role: 'user', content: 'b' }] }),
    ).rejects.toThrow(/exactly one/);
    await expect(host.run({ spec: 'claude-opus-5', attribution, prompt: 'a', maxSteps: MODEL_MAX_STEPS + 1 })).rejects.toThrow(/maxSteps/);
    expect(guarded).toBe(0);
  });
});

describe('transcribe (#3321)', () => {
  const spec = 'cloudflare:@cf/openai/whisper';
  /** 960 000 bytes: one minute at the card's 16 000 B/s basis, $0.00045 on whisper. */
  const audio = new Uint8Array(960_000);
  /** A stand-in for `env.AI` that answers as `@cf/openai/whisper` does: words, no duration. */
  function binding(seen: unknown[] = []) {
    return {
      run: async (model: string, inputs: { audio: unknown }, options: unknown) => {
        seen.push({ model, options, audioLength: (inputs.audio as unknown[]).length });
        return { text: 'hello there', words: [{ word: 'hello', start: 0, end: 0.4 }, { word: 'there', start: 0.5, end: 0.9 }] };
      },
    };
  }

  it('passes per-word timings through when the model reports them, bounded, and invents none (#4008)', async () => {
    const w = (word: string, start: number) => ({ word, start, end: start + 0.1 });
    const raw = {
      text: 'a b c',
      segments: [
        { text: 'a b', start: 0, end: 1, words: [w('a', 0), w('b', 0.5), { word: 'bad', start: 'x', end: 1 }] },
        { text: 'c', start: 1, end: 2 },
        { text: 'd', start: 2, end: 3, words: [w('d', 2), w('e', 2.5)] },
        { text: 'f', start: 3, end: 4, words: [w('f', 3)] },
      ],
    };
    const host = createModelHost({ env: {}, aiBinding: { run: async () => raw }, maxTranscriptionWords: 2 });
    const out = await host.transcribe({ spec: 'cloudflare:@cf/openai/whisper-large-v3-turbo', attribution, audio, maxRetries: 0 });
    expect(out.segments).toEqual([
      { text: 'a b', startSecond: 0, endSecond: 1, words: [{ text: 'a', startSecond: 0, endSecond: 0.1 }, { text: 'b', startSecond: 0.5, endSecond: 0.6 }] },
      { text: 'c', startSecond: 1, endSecond: 2 },
      { text: 'd', startSecond: 2, endSecond: 3 },
      { text: 'f', startSecond: 3, endSecond: 4 },
    ]);
    // A raw segment whose text is not the adapter's is not trusted for its words.
    const moved = createModelHost({ env: {}, aiBinding: { run: async () => ({ text: 'x', segments: [{ text: 'x', start: 0, end: 1, words: [w('x', 0)] }] }) } });
    const adapterText = (await moved.transcribe({ spec: 'cloudflare:@cf/openai/whisper-large-v3-turbo', attribution, audio, maxRetries: 0 })).segments[0]!;
    expect(adapterText.words).toHaveLength(1);
    const mismatched = createModelHost({ env: {}, aiBinding: { run: async () => ({ text: 'x', segments: [{ text: 'x', start: 0, end: 1, words: [w('x', 0)] }, { start: 1, end: 2, words: [w('y', 1)] }] }) } });
    const m = await mismatched.transcribe({ spec: 'cloudflare:@cf/openai/whisper-large-v3-turbo', attribution, audio, maxRetries: 0 });
    expect(m.segments[1]).toEqual({ text: '', startSecond: 1, endSecond: 2, words: [{ text: 'y', startSecond: 1, endSecond: 1.1 }] });
    expect('words' in out.segments[1]!).toBe(false);
  });

  it('counts the bytes it sent, prices them from the unit card, and records one line through the gateway', async () => {
    const seen: unknown[] = [];
    const lines: ModelUsageLine[] = [];
    let tick = 0;
    const host = createModelHost({
      env: {},
      aiBinding: binding(seen),
      now: () => new Date(1_700_000_000_000 + 250 * tick++),
      record: (line) => void lines.push(line),
    });
    const out = await host.transcribe({ spec, attribution, audio, maxRetries: 0 });

    expect(out.text).toBe('hello there');
    expect(out.segments).toEqual([
      { text: 'hello', startSecond: 0, endSecond: 0.4 },
      { text: 'there', startSecond: 0.5, endSecond: 0.9 },
    ]);
    expect(out.durationInSeconds).toBeUndefined();
    expect(out.label).toBe('cloudflare/@cf/openai/whisper');
    expect(lines).toEqual([out.line]);
    expect(out.line).toMatchObject({
      model: spec,
      reported: true,
      inputTokens: 0,
      outputTokens: 0,
      unit: 'audio-byte',
      quantity: 960_000,
      listUsd: '0.00045',
      attribution,
      elapsedMs: 250,
    });
    expect(seen).toEqual([
      {
        model: '@cf/openai/whisper',
        audioLength: 960_000,
        options: expect.objectContaining({ gateway: { id: 'default', metadata: { ...attribution }, collectLog: false } }),
      },
    ]);
  });

  it.each([
    [1_000, 48, '0.000023'], // each clip alone rounds to $0
    [3_200, 20, '0.00003'], // each clip alone rounds up to $0.000002, a third too much
  ])('sums clips of %i bytes to the list price of all their audio (#4724)', async (bytes, clips, price) => {
    const lines: ModelUsageLine[] = [];
    const host = createModelHost({ env: {}, aiBinding: binding(), record: (l) => void lines.push(l) });
    for (let i = 0; i < clips; i++) await host.transcribe({ spec, attribution, audio: new Uint8Array(bytes), maxRetries: 0 });
    const entries = lines.map((l, i) => ({ ...l, id: String(i), requestId: String(i) }));
    const at = lines[0]!.at;
    const { totals, rows } = foldModelUsage(entries, { readAt: at, since: at, until: at, marginPercent: 0 });
    expect(listCostOfUnits(spec, 'audio-byte', bytes * clips)).toBe(price);
    expect(totals).toMatchObject({ calls: clips, listUsd: price, billedUsd: price });
    expect(rows[0]).toMatchObject({ listUsd: price, billedUsd: price });
  });

  it('records a model the unit card does not list as unpriced, never as $0', async () => {
    const host = createModelHost({ env: {}, aiBinding: binding() });
    const out = await host.transcribe({ spec: 'cloudflare:@cf/openai/whisper-tiny-en', attribution, audio, maxRetries: 0 });
    expect(out.line).toMatchObject({ reported: true, unit: 'audio-byte', quantity: 960_000, listUsd: null });
  });

  it('refuses what cannot run before the guard, and a guard refusal sends nothing and records nothing', async () => {
    let guarded = 0;
    const seen: unknown[] = [];
    const lines: ModelUsageLine[] = [];
    const host = createModelHost({ env: {}, aiBinding: binding(seen), guard: () => void guarded++, record: (l) => void lines.push(l) });
    await expect(host.transcribe({ spec: 'anthropic:claude-opus-5', attribution, audio })).rejects.toThrow(/Workers AI binding/);
    await expect(createModelHost({ env: {} }).transcribe({ spec, attribution, audio })).rejects.toThrow(/has none/);
    await expect(host.transcribe({ spec, attribution, audio: new Uint8Array(0) })).rejects.toThrow(TypeError);
    await expect(host.transcribe({ spec, attribution: { ...attribution, extra: 'x' } as never, audio })).rejects.toThrow();
    expect(guarded).toBe(0);

    const refusing = createModelHost({
      env: {},
      aiBinding: binding(seen),
      guard: () => {
        throw new Error('over budget');
      },
      record: (l) => void lines.push(l),
    });
    await expect(refusing.transcribe({ spec, attribution, audio })).rejects.toThrow('over budget');
    expect(seen).toEqual([]);
    expect(lines).toEqual([]);
  });
});
