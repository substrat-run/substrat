/**
 * `decide` (#4821): a decision model's probabilities, governed like `run` and `transcribe`.
 *
 * The money surface is the point: every call the provider answered is one line, recorded once,
 * and a call that never reached the provider is none. The binding is a stand-in for `env.AI`
 * answering in the shape of Clef's published `schema-output.json`.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { scopeId, tenantId, type ModelUsageLine } from '@substrat-run/contracts';
import { listCostOfUnits } from '@substrat-run/model-providers';
import * as modelEntry from '../src/model.js';
import { createModelHost, DecisionReplyError, type DecisionQuestions } from '../src/model.js';
import { scriptedDecisionBinding } from '../src/model-testing.js';

const attribution = {
  tenant: tenantId.parse('01ARZ3NDEKTSV4RRFFQ69G5FAV'),
  scope: scopeId.parse('01BX5ZZKBKACTAV9WEVGEMMVRZ'),
  vertical: '@substrat-run/demo-ticket0',
  version: '0.1.0',
  operation: 'ticket0/triage',
};
const spec = 'cloudflare:@cf/cloudflare/clef-2';

const questions = {
  spam: { type: 'yesNo', instructions: 'Is this message unsolicited bulk mail?' },
  team: { type: 'choice', instructions: 'Which team should handle it?', options: { billing: 'Payments and refunds', support: 'Everything else' } },
  severity: { type: 'score', instructions: 'How urgent is it?', levels: ['can wait', 'this week', 'today'] },
} as const satisfies DecisionQuestions;

/** What Clef answers for `questions`, as its output schema shapes it. */
const clefReply = (inputTokens: number | null = 1_000) => ({
  model: 'clef-2',
  answers: {
    spam: { type: 'noul', noul: 0.08 },
    team: { type: 'choice', choice: 'billing', probabilities: { billing: 0.9, support: 0.1 }, confidence: 0.7 },
    severity: { type: 'score', score: 1.2, legend: { '0': 'can wait', '1': 'this week', '2': 'today' }, probabilities: { '0': 0.1, '1': 0.6, '2': 0.3 }, confidence: 0.4 },
  },
  usage: inputTokens === null ? {} : { input_tokens: inputTokens, output_tokens: 12 },
});

function binding(reply: () => unknown, seen: unknown[] = []) {
  return {
    run: async (model: string, input: unknown, options: unknown) => {
      seen.push({ model, input, options });
      return reply();
    },
  };
}

function hostWith(aiBinding: unknown, lines: ModelUsageLine[] = [], extra: Partial<Parameters<typeof createModelHost>[0]> = {}) {
  let tick = 0;
  return createModelHost({
    env: {},
    aiBinding,
    now: () => new Date(1_700_000_000_000 + 250 * tick++),
    record: (line) => void lines.push(line),
    ...extra,
  });
}

describe('decide (#4821)', () => {
  it('sends the provider’s wire shape through the gateway, answers in neutral names, and records one priced line', async () => {
    const seen: unknown[] = [];
    const lines: ModelUsageLine[] = [];
    const host = hostWith(binding(() => clefReply(), seen), lines);
    const out = await host.decide({ spec, attribution, state: { subject: 'Invoice 42', body: 'Refund please' }, questions });

    expect(out.answers).toEqual({
      spam: { probability: 0.08 },
      team: { option: 'billing', probabilities: { billing: 0.9, support: 0.1 }, confidence: 0.7 },
      severity: { value: 1.2, probabilities: [0.1, 0.6, 0.3], confidence: 0.4 },
    });
    expect(out.label).toBe('cloudflare/@cf/cloudflare/clef-2');
    expect(out.mayBeTruncated).toBe(false);
    // One line, the one returned; input priced at $0.24/1M, output free.
    expect(lines).toEqual([out.line]);
    expect(out.line).toMatchObject({ model: spec, reported: true, inputTokens: 1_000, outputTokens: 12, listUsd: '0.00024', attribution, elapsedMs: 250 });
    expect(out.line.unit ?? null).toBeNull();
    expect(seen).toEqual([
      {
        model: '@cf/cloudflare/clef-2',
        input: {
          model: 'clef-2',
          state: { subject: 'Invoice 42', body: 'Refund please' },
          questions: {
            spam: { type: 'noul', instructions: 'Is this message unsolicited bulk mail?' },
            team: { type: 'choice', instructions: 'Which team should handle it?', criteria: { billing: 'Payments and refunds', support: 'Everything else' } },
            severity: { type: 'score', instructions: 'How urgent is it?', criteria: ['can wait', 'this week', 'today'] },
          },
        },
        options: { gateway: { id: 'default', metadata: { ...attribution }, collectLog: false } },
      },
    ]);
  });

  it('types each answer from its question, so a choice names only its own options', async () => {
    const host = hostWith(binding(() => clefReply()));
    const out = await host.decide({ spec, attribution, state: 'x', questions });
    expectTypeOf(out.answers.spam).toEqualTypeOf<{ readonly probability: number }>();
    expectTypeOf(out.answers.team.option).toEqualTypeOf<'billing' | 'support'>();
    expectTypeOf(out.answers.team.probabilities).toEqualTypeOf<{ readonly billing: number; readonly support: number }>();
    expectTypeOf(out.answers.severity.probabilities).toEqualTypeOf<readonly number[]>();
    // @ts-expect-error — no question was asked under this id
    void out.answers.other;
  });

  it('a reply the provider answered but the host cannot read is recorded once, and the error carries the line', async () => {
    const malformed = [
      () => ({ ...clefReply(), answers: { ...clefReply().answers, team: { ...clefReply().answers.team, choice: 'sales' } } }),
      () => ({ ...clefReply(), answers: { spam: clefReply().answers.spam, team: clefReply().answers.team } }),
      () => ({ ...clefReply(), answers: { ...clefReply().answers, spam: { type: 'noul', noul: 1.5 } } }),
      () => ({ ...clefReply(), answers: { ...clefReply().answers, extra: { type: 'noul', noul: 0.5 } } }),
      () => ({ ...clefReply(), answers: { ...clefReply().answers, severity: { ...clefReply().answers.severity, probabilities: { '0': 0.5, '1': 0.5 } } } }),
      () => 'not json',
    ];
    for (const reply of malformed) {
      const lines: ModelUsageLine[] = [];
      const error = await hostWith(binding(reply), lines).decide({ spec, attribution, state: 'x', questions }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DecisionReplyError);
      expect(lines).toHaveLength(1);
      expect((error as DecisionReplyError).line).toBe(lines[0]);
    }
  });

  it('a reply with no usage is not free: it is a unit line of the request bytes sent, priced as an estimate', async () => {
    const seen: Array<{ input: unknown }> = [];
    const lines: ModelUsageLine[] = [];
    const out = await hostWith(binding(() => clefReply(null), seen), lines).decide({ spec, attribution, state: 'x'.repeat(4_000), questions });
    const bytes = new TextEncoder().encode(JSON.stringify(seen[0]!.input)).byteLength;
    expect(lines).toEqual([out.line]);
    // Token counts stay what the provider reported: none. The bytes are the host's own count.
    expect(out.line).toMatchObject({ reported: true, inputTokens: 0, outputTokens: 0, unit: 'request-byte', quantity: bytes, listUsdPer1TUnits: '60000' });
    expect(out.line.listUsd).toBe(listCostOfUnits(spec, 'request-byte', bytes));
    expect(Number(out.line.listUsd)).toBeGreaterThan(0);
    expect(out.mayBeTruncated).toBe(false);
  });

  it('caps the estimate at the context window, since the provider reads no more than that', async () => {
    const flash = 'cloudflare:@cf/cloudflare/clef-flash';
    const out = await hostWith(binding(() => clefReply(null))).decide({ spec: flash, attribution, state: 'x'.repeat(200_000), questions });
    // 24 576 tokens × 4 bytes a token.
    expect(out.line).toMatchObject({ unit: 'request-byte', quantity: 98_304 });
    expect(out.line.listUsd).toBe(listCostOfUnits(flash, 'request-byte', 98_304));
    expect(out.mayBeTruncated).toBe(true);
  });

  it('says when the input filled the context window, where the provider cuts a text state', async () => {
    const full = await hostWith(binding(() => clefReply(65_000))).decide({ spec, attribution, state: 'long', questions });
    expect(full.mayBeTruncated).toBe(true);
    const short = await hostWith(binding(() => clefReply(60_000))).decide({ spec, attribution, state: 'long', questions });
    expect(short.mayBeTruncated).toBe(false);
  });

  it('refuses what cannot run before the guard, and a guard refusal sends nothing and records nothing', async () => {
    let guarded = 0;
    const seen: unknown[] = [];
    const lines: ModelUsageLine[] = [];
    const host = hostWith(binding(() => clefReply(), seen), lines, { guard: () => void guarded++ });
    const refused: Array<[Parameters<typeof host.decide>[0], RegExp]> = [
      [{ spec: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8', attribution, state: 'x', questions }, /not a decision model/],
      [{ spec: 'anthropic:claude-opus-5', attribution, state: 'x', questions }, /Workers AI binding/],
      [{ spec, attribution: { ...attribution, extra: 'x' } as never, state: 'x', questions }, /./],
      [{ spec, attribution, state: '', questions }, /state/],
      [{ spec, attribution, state: 'x', questions: {} }, /1 to 64/],
      [{ spec, attribution, state: 'x', questions: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`q${i}`, questions.spam])) }, /1 to 64/],
      [{ spec, attribution, state: 'x', questions: { 'bad id!': questions.spam } }, /question id/],
      [{ spec, attribution, state: 'x', questions: { q: { type: 'choice', instructions: 'x', options: { only: 'one' } } } }, /2 to 255/],
      [{ spec, attribution, state: 'x', questions: { q: { type: 'score', instructions: 'x', levels: ['a'] } } }, /2 to 10/],
      [{ spec, attribution, state: 'x', questions: { q: { type: 'yesNo', instructions: '' } } }, /instructions/],
    ];
    for (const [request, message] of refused) await expect(host.decide(request)).rejects.toThrow(message);
    await expect(createModelHost({ env: {} }).decide({ spec, attribution, state: 'x', questions })).rejects.toThrow(/has none/);
    expect(guarded).toBe(0);
    expect(seen).toEqual([]);

    const refusing = hostWith(binding(() => clefReply(), seen), lines, {
      guard: () => {
        throw new Error('over budget');
      },
    });
    await expect(refusing.decide({ spec, attribution, state: 'x', questions })).rejects.toThrow('over budget');
    expect(seen).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('`run` and `transcribe` refuse a decision model before the guard', async () => {
    let guarded = 0;
    const host = hostWith(binding(() => clefReply()), [], { guard: () => void guarded++ });
    await expect(host.run({ spec, attribution, prompt: 'hi' })).rejects.toThrow(/decision model/);
    await expect(host.transcribe({ spec, attribution, audio: new Uint8Array(4) })).rejects.toThrow(/decision model/);
    expect(guarded).toBe(0);
  });

  it('an abort before the call sends nothing; one during it records nothing', async () => {
    const seen: unknown[] = [];
    const lines: ModelUsageLine[] = [];
    let guarded = 0;
    const host = hostWith(binding(() => clefReply(), seen), lines, { guard: () => void guarded++ });
    await expect(host.decide({ spec, attribution, state: 'x', questions, abortSignal: AbortSignal.abort(new Error('gone')) })).rejects.toThrow('gone');
    expect([guarded, seen.length, lines.length]).toEqual([0, 0, 0]);

    // An abort while the guard decides: nothing is sent.
    const during = new AbortController();
    const guardedHost = hostWith(binding(() => clefReply(), seen), lines, { guard: () => during.abort(new Error('left')) });
    await expect(guardedHost.decide({ spec, attribution, state: 'x', questions, abortSignal: during.signal })).rejects.toThrow('left');
    expect([seen.length, lines.length]).toEqual([0, 0]);

    const controller = new AbortController();
    const hanging = {
      run: (_m: string, _i: unknown, options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(options.signal?.reason))),
    };
    let sent = 0;
    const pending = hostWith({ run: (...a: Parameters<typeof hanging.run>) => (sent++, hanging.run(...a)) }, lines).decide({
      spec,
      attribution,
      state: 'x',
      questions,
      abortSignal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toBe(1);
    controller.abort(new Error('deadline'));
    await expect(pending).rejects.toThrow('deadline');
    expect(lines).toEqual([]);
  });

  it('a ledger that cannot write fails the call', async () => {
    const host = hostWith(binding(() => clefReply()), [], {
      record: () => {
        throw new Error('ledger down');
      },
    });
    await expect(host.decide({ spec, attribution, state: 'x', questions })).rejects.toThrow('ledger down');
  });
});

describe('scriptedDecisionBinding', () => {
  it('is only on the testing subpath, so a production entry cannot wire it in by mistake', () => {
    expect('scriptedDecisionBinding' in modelEntry).toBe(false);
  });

  it('answers scripted probabilities through the real host, so a threshold is tested with its line and guard', async () => {
    const fake = scriptedDecisionBinding(({ state }) => ({
      spam: { probability: String(state).includes('WIN') ? 0.97 : 0.02 },
      team: { option: 'support' },
      severity: { probabilities: [0, 0.25, 0.75] },
    }));
    const lines: ModelUsageLine[] = [];
    const host = hostWith(fake, lines);
    const out = await host.decide({ spec, attribution, state: 'WIN A PRIZE', questions });
    expect(out.answers).toEqual({
      spam: { probability: 0.97 },
      team: { option: 'support', probabilities: { billing: 0, support: 1 }, confidence: 1 },
      severity: { value: 1.75, probabilities: [0, 0.25, 0.75], confidence: 0.75 },
    });
    expect(lines).toEqual([out.line]);
    expect(out.line).toMatchObject({ reported: true, outputTokens: 0 });
    expect(fake.calls).toHaveLength(1);
    await expect(host.run({ spec: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8', attribution, prompt: 'hi', maxRetries: 0 })).rejects.toThrow(/decision models only/);
  });

  it('passes a script’s mistake through, so the host refuses it as it would the provider’s', async () => {
    const host = hostWith(scriptedDecisionBinding({ spam: { probability: 0.5 }, team: { option: 'sales' }, severity: { probabilities: [1, 0, 0] } }));
    await expect(host.decide({ spec, attribution, state: 'x', questions })).rejects.toBeInstanceOf(DecisionReplyError);
  });
});
