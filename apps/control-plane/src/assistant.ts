import type { StaffAssistant } from '@substrat-run/control-plane-api';
import { modelAttribution } from '@substrat-run/contracts';
import { createModelHost, type ModelHost } from '@substrat-run/vertical-host/model';
import type { MailQuotaDO } from './mail-quota.js';

/**
 * The model behind the console's assistant, its switch and its daily limit. Here rather than in
 * `control-plane-api` so the AI SDK stays out of that package: only a host that offers an assistant
 * carries it. What the assistant may read, and everything else about one question, is
 * `control-plane-api`'s `assistant.ts`.
 */

export interface AssistantEnv {
  /**
   * `on` turns it on; anything else and `POST /api/assistant/ask` answers 501. A setting of its own
   * rather than the gateway's presence, because turning it on sends the fleet's operational records
   * to a model, and a deployment states that.
   */
  AI_ASSISTANT?: string;
  /** The model, as `cloudflare:@cf/…`. Unset: `ASSISTANT_MODEL`. */
  AI_ASSISTANT_MODEL?: string;
  /** The most questions over 24 hours, every member of staff together. Unset: `ASSISTANT_DAILY_LIMIT`. */
  AI_ASSISTANT_DAILY_LIMIT?: string;
  CLOUDFLARE_AI_BASE_URL?: string;
  CLOUDFLARE_AI_API_TOKEN?: string;
  CLOUDFLARE_AI_GATEWAY_ID?: string;
  MAIL_QUOTA?: DurableObjectNamespace<MailQuotaDO>;
}

/** A Workers AI model: cheap, and with room for twelve reads in its context. */
export const ASSISTANT_MODEL = 'cloudflare:@cf/deepseek-ai/deepseek-v4.1-flash-1017';
export const ASSISTANT_DAILY_LIMIT = 200;
/**
 * Where the model may run: Cloudflare's own network, which is what the privacy policy says. An id
 * without `@cf/` is a partner's model behind the same gateway, on the partner's machines. Offering
 * another is a change here and in `apps/docs/privacy.md`.
 */
const MODEL_PREFIX = 'cloudflare:@cf/';
/** The most one model call may write. An answer is cut at 1200 characters; the rest is for tool calls. */
export const ASSISTANT_MAX_OUTPUT_TOKENS = 1_500;

/**
 * The counter's name among the rolling 24-hour counters. The class is the mail quota's, and the object
 * is the assistant's own: one hourly count, which needs no class of its own and so no migration.
 */
const COUNTER = 'assistant';

/**
 * What a line says about a call made for the platform itself. A line names a tenant and a scope
 * because every other model call has one. This one has neither, so it names nobody, and no
 * `record` is given, so no line reaches the ledger to be billed to anyone.
 */
const NOBODY = '00000000000000000000000000';
const ATTRIBUTION = modelAttribution.parse({ tenant: NOBODY, scope: NOBODY, vertical: 'substrat-console', version: 'platform', operation: 'console/ask' });

/** The limit the setting names. Anything but a whole number above 0 is the default, never no limit. */
export function assistantDailyLimit(raw: string | undefined): number {
  const text = raw?.trim() ?? '';
  return /^[1-9]\d{0,5}$/.test(text) ? Number(text) : ASSISTANT_DAILY_LIMIT;
}

/**
 * The assistant, or nothing when this deployment offers none: the switch is off, it has no gateway,
 * or it has no counter to hold the limit with.
 */
export function assistantFor(env: AssistantEnv, modelHost: typeof createModelHost = createModelHost): StaffAssistant | undefined {
  const counters = env.MAIL_QUOTA;
  if (env.AI_ASSISTANT !== 'on' || !counters || !env.CLOUDFLARE_AI_BASE_URL || !env.CLOUDFLARE_AI_API_TOKEN) return undefined;
  const spec = env.AI_ASSISTANT_MODEL?.trim() || ASSISTANT_MODEL;
  if (!spec.startsWith(MODEL_PREFIX)) {
    console.error(`assistant: AI_ASSISTANT_MODEL is not a '${MODEL_PREFIX}…' model, so there is no assistant: '${spec}'`);
    return undefined;
  }
  const host: ModelHost = modelHost({
    // The gateway's settings alone, so the model host sees nothing else the worker holds.
    env: {
      CLOUDFLARE_AI_BASE_URL: env.CLOUDFLARE_AI_BASE_URL,
      CLOUDFLARE_AI_API_TOKEN: env.CLOUDFLARE_AI_API_TOKEN,
      ...(env.CLOUDFLARE_AI_GATEWAY_ID ? { CLOUDFLARE_AI_GATEWAY_ID: env.CLOUDFLARE_AI_GATEWAY_ID } : {}),
    },
    sent: 'the question, and the directory, deploy and failure records it reads, with secrets and contact details removed',
  });
  let model: string;
  try {
    const status = host.status(spec);
    if (!status.configured) return undefined;
    model = status.label;
  } catch {
    console.error(`assistant: AI_ASSISTANT_MODEL refused, so there is no assistant: '${spec}'`);
    return undefined;
  }
  const limit = assistantDailyLimit(env.AI_ASSISTANT_DAILY_LIMIT);
  return {
    model,
    // Not caught: a question that cannot be counted is refused, or the limit is none.
    reserve: async () => (await counters.get(counters.idFromName(COUNTER)).take(limit)) !== null,
    run: async (request) => {
      const run = await host.run({ spec, attribution: ATTRIBUTION, ...request, maxOutputTokens: ASSISTANT_MAX_OUTPUT_TOKENS, temperature: 0.2, maxRetries: 1 });
      const { inputTokens, outputTokens, listUsd } = run.line;
      return { text: run.text, at: run.line.at, steps: run.steps, unfinished: run.finishReason === 'tool-calls', usage: { inputTokens, outputTokens, listUsd: listUsd ?? null } };
    },
  };
}
