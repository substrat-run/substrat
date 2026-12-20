import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_READS } from '@substrat-run/control-plane-api';
import { ASSISTANT_DAILY_LIMIT, ASSISTANT_MODEL, assistantDailyLimit, assistantFor, type AssistantEnv } from '../src/assistant.js';

/**
 * The model behind the console's assistant, in workerd, through the real model host and AI SDK.
 * Only the gateway is scripted. The route, its guards and what the model is shown are
 * `control-plane-api`'s suite.
 */
const GATEWAY = { CLOUDFLARE_AI_BASE_URL: 'https://gateway.test/v1', CLOUDFLARE_AI_API_TOKEN: 'platform-key' };
const counters = (env as unknown as AssistantEnv).MAIL_QUOTA!;
const ON: AssistantEnv = { AI_ASSISTANT: 'on', ...GATEWAY, MAIL_QUOTA: counters };

afterEach(() => vi.unstubAllGlobals());

describe('assistantFor', () => {
  it('offers nothing unless the switch is on and there is a gateway, a counter and a model that can run', () => {
    expect(assistantFor(ON)?.model).toBe(ASSISTANT_MODEL.replace(':', '/'));
    for (const off of [{ AI_ASSISTANT: 'off' }, { AI_ASSISTANT: '1' }, { CLOUDFLARE_AI_API_TOKEN: undefined }, { MAIL_QUOTA: undefined }, { AI_ASSISTANT_MODEL: 'nobody:nothing' }, { AI_ASSISTANT_MODEL: 'ollama:qwen3-coder' }, { AI_ASSISTANT_MODEL: 'cloudflare:openai/gpt-4.1-mini' }]) {
      expect(assistantFor({ ...ON, ...off } as AssistantEnv)).toBeUndefined();
    }
  });

  it('counts questions for everyone together, and stops at the limit', async () => {
    const two = () => assistantFor({ ...ON, AI_ASSISTANT_DAILY_LIMIT: '2' })!.reserve();
    expect([await two(), await two(), await two()]).toEqual([true, true, false]);
  });

  it('reads a limit that is not a whole number above 0 as the default, never as none', () => {
    expect(ASSISTANT_DAILY_LIMIT).toBe(200);
    expect([undefined, '', '0', '-1', 'many', '1.5', '50'].map(assistantDailyLimit)).toEqual([200, 200, 200, 200, 200, 200, 50]);
  });

  it('runs a tool loop to an answer, taking the arguments a model really sends, and says what it cost', async () => {
    const reply = (message: unknown, finish: string) =>
      Response.json({ id: 'r', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 } });
    const replies = [
      reply({ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_tenants', arguments: '{"limit":"5"}' } }] }, 'tool_calls'),
      reply({ role: 'assistant', content: 'Three tenants.' }, 'stop'),
    ];
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => (sent.push(JSON.parse(String(init.body)) as Record<string, unknown>), replies.shift()!));
    const called: unknown[] = [];
    const request = {
      system: 'Answer.',
      messages: [{ role: 'user' as const, content: 'How many?' }],
      tools: { list_tenants: { ...ASSISTANT_READS.list_tenants, execute: async (input: unknown) => (called.push(input), { entries: [{}, {}, {}] }) } },
      maxSteps: 3,
      abortSignal: new AbortController().signal,
    };
    const run = await assistantFor(ON)!.run(request);

    expect(called).toEqual([{ limit: 5 }]);
    expect(run).toMatchObject({ text: 'Three tenants.', unfinished: false, usage: { inputTokens: 2000, outputTokens: 200, listUsd: '0.00084' } });
    expect(run.steps.flatMap((s) => s.toolResults.map((r) => r.tool))).toEqual(['list_tenants']);
    // One step allowed, and the model spent it on a read: what it said beside it is no answer.
    replies.push(reply({ role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'list_tenants', arguments: '{}' } }] }, 'tool_calls'));
    expect(await assistantFor(ON)!.run({ ...request, maxSteps: 1 })).toMatchObject({ text: 'Let me look.', unfinished: true });
    expect(sent[0]).toMatchObject({ model: ASSISTANT_MODEL.slice('cloudflare:'.length), max_tokens: 1500 });
  });
});
