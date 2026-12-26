/**
 * The platform's model host — governance around a model call, provider-neutral.
 *
 * D-18 splits the AI capability in two: the model is an adapter (any row of
 * `@substrat-run/model-providers`), the governance is the kernel's. This is the
 * governance, at the host layer, wrapped around one call:
 *
 *   1. resolve `provider:model` against PLATFORM-held credentials (the worker's own
 *      bindings — never a per-install token, that is what made ticket0's assistant
 *      bring-your-own-account, #1054);
 *   2. ask the host's `guard` whether this call may run at all (a tenant budget, a
 *      plan that does not include this model) — policy, enforced before the bytes go out;
 *   3. run it;
 *   4. turn the AI SDK's usage into one `ModelUsageLine`, priced from the rate card on
 *      OUR side, attributed with the five fixed keys, and hand it to `record`.
 *
 * It lives HERE, around operations, and not on `OperationContext`: a model call is a
 * multi-second network round-trip, and holding a scope's transaction open across it
 * would be exactly the "no network in module code" rule broken from the inside. A
 * vertical calls this from its harness — the way ticket0's assistant already runs —
 * and records the result through its own operations.
 *
 * Nothing in `run` names a provider. Cloudflare's gateway extras (per-request
 * metadata, spend limits) are layered on that row by the provider package when the
 * host asks for them; the line this produces is the same for every row. `transcribe`
 * (#3321) and `decide` (#4821) run on the Workers AI binding only, the one transport they have today.
 */
import {
  transcribe as transcribeAudio,
  generateText,
  stepCountIs,
  streamText,
  tool,
  zodSchema,
  type LanguageModelUsage,
  type ToolSet,
} from 'ai';
import {
  createModel,
  credentialsFrom,
  hostingInfo,
  providerRow,
  listCostOfSteps,
  listCostOfUnits,
  listRateOfUnits,
  normalizeModelSpec,
  parseModelSpec,
  ProviderError,
  bindingGatewayFor,
  DECISION_BYTES_PER_TOKEN,
  decisionModelFor,
  requestHeadersFor,
  type CredentialEnv,
  type DirectFactories,
  type HostingInfo,
  type StepTokens,
} from '@substrat-run/model-providers';
import { createWorkersAI } from 'workers-ai-provider';
import { modelAttribution, modelUsageLine, regionGuard, type ModelAttribution, type ModelUsageLine, type z } from '@substrat-run/contracts';
import {
  checkDecisionRequest,
  clefQuestionsOf,
  DecisionReplyError,
  readClefAnswers,
  type DecisionAnswers,
  type DecisionQuestions,
  type DecisionState,
} from './decision.js';

export type { HostingInfo, ModelAttribution, ModelUsageLine };
export { ProviderError };
export {
  DecisionReplyError,
  MAX_DECISION_QUESTIONS,
  type ChoiceQuestion,
  type DecisionAnswer,
  type DecisionAnswers,
  type DecisionQuestion,
  type DecisionQuestions,
  type DecisionState,
  type ScoreQuestion,
  type YesNoQuestion,
} from './decision.js';

/** What the guard sees before anything is sent: which model, on whose behalf. */
export interface ModelIntent {
  readonly spec: string;
  readonly attribution: ModelAttribution;
}

/** One turn of a conversation the caller keeps: what was said, by whom. */
export interface ModelMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

/**
 * A tool the model may call, provider-neutral. `input` is the schema the model's arguments are
 * parsed with before `execute` sees them; `execute` is the caller's code, which runs with the
 * caller's own authority, so whatever it checks is what the tool checks. Its result goes back to
 * the model as the tool's output.
 */
export interface ModelTool<I = unknown> {
  readonly description: string;
  readonly input: z.ZodType<I>;
  readonly execute: (input: I) => Promise<unknown>;
}

export interface ModelRequest extends ModelIntent {
  readonly system?: string;
  /** One question. Exactly one of `prompt` and `messages`. */
  readonly prompt?: string;
  /** A conversation, oldest first, ending with the user's turn. Exactly one of `prompt` and `messages`. */
  readonly messages?: readonly ModelMessage[];
  /**
   * Tools the model may call. A call to one runs its `execute` and hands the result back, and
   * the model goes on, up to `maxSteps` model calls in all. The guard runs ONCE, before the
   * first: a request with tools is one decision to spend, however many steps it takes.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool narrows its own input
  readonly tools?: Readonly<Record<string, ModelTool<any>>>;
  /** The most model calls one request may make when tools are given. Default 4, at most 8. */
  readonly maxSteps?: number;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  /**
   * Aborts the call. A host with a deadline passes one so a late answer is never received. An
   * aborted call records nothing; what the provider consumed before the abort may still be billed.
   */
  readonly abortSignal?: AbortSignal;
  /** Retries the AI SDK makes on its own after a retryable failure. Default 2; 0 makes one request one HTTP call. */
  readonly maxRetries?: number;
  /**
   * Stream the reply and assemble it before returning: the run, its line and its steps are what an
   * unstreamed call gives. An upstream that closes an unstreamed call it has waited on too long
   * keeps a streamed one open while tokens flow — the gateway closed the review reader's
   * unstreamed reads at about 60 s (#2365). A stream that fails partway throws its own error and
   * records nothing; its partial text is never returned as a reply.
   */
  readonly stream?: boolean;
}

/** One model call inside a run, and the tool calls it made: what a turn record shows. */
export interface ModelRunStep {
  readonly text: string;
  readonly toolCalls: ReadonlyArray<{ readonly callId: string; readonly tool: string; readonly input: unknown }>;
  readonly toolResults: ReadonlyArray<{ readonly callId: string; readonly tool: string; readonly output: unknown }>;
  /** A call whose `execute` threw, or whose arguments did not parse: the model is shown the error and goes on. */
  readonly toolErrors: ReadonlyArray<{ readonly callId: string; readonly tool: string; readonly message: string }>;
}

/** The ceiling on `maxSteps`: a run that needs more is a loop the host should be driving. */
export const MODEL_MAX_STEPS = 8;

export interface ModelRun {
  readonly text: string;
  readonly finishReason: string;
  /** `provider/modelId` — what a turn record shows. */
  readonly label: string;
  /** The one governance fact this call produced; already handed to `record`. */
  readonly line: ModelUsageLine;
  /** Each model call the run made, in order. One step when no tools were given. */
  readonly steps: readonly ModelRunStep[];
}

/**
 * Speech to text, governed like `run` (#3321): one call, one line, priced on our side.
 *
 * The line counts the bytes of audio sent (`unit: 'audio-byte'`), not tokens. Not every model
 * reports the duration its provider bills for (`@cf/openai/whisper` reports none), so the price
 * is an estimate of the duration from the bytes at the rate card's stated basis.
 */
export interface TranscriptionRequest extends ModelIntent {
  /** The audio, whole. A URL is not taken: the host sends what it can count. */
  readonly audio: Uint8Array;
  /** An ISO-639-1 hint (`'sv'`); the model detects the language when absent. */
  readonly language?: string;
  /** As `ModelRequest.abortSignal`: an aborted call records nothing, and may still be billed. */
  readonly abortSignal?: AbortSignal;
  /** As `ModelRequest.maxRetries`. Default 2; 0 makes one request one call. */
  readonly maxRetries?: number;
}

export interface TranscriptionWord {
  readonly text: string;
  readonly startSecond: number;
  readonly endSecond: number;
}

/** The default bound on the words of one transcription (#4008): about nine hours of speech. */
export const MAX_TRANSCRIPTION_WORDS = 50_000;

export interface Transcription {
  readonly text: string;
  readonly segments: ReadonlyArray<{
    readonly text: string;
    readonly startSecond: number;
    readonly endSecond: number;
    /**
     * Per-word times, present only when the model reports them for this segment. Never
     * estimated: a model without word timings gives none (#4008).
     */
    readonly words?: ReadonlyArray<TranscriptionWord>;
  }>;
  /** The language the model reports, when it reports one. */
  readonly language?: string;
  /** The duration the model reports, when it reports one. The line does not depend on it. */
  readonly durationInSeconds?: number;
  /** `provider/modelId`. */
  readonly label: string;
  /** The one governance fact this call produced; already handed to `record`. */
  readonly line: ModelUsageLine;
}

/**
 * A decision (#4821): a state and typed questions in, a probability per allowed answer out,
 * governed like `run`. The line counts the input tokens the provider reports; output is free. A
 * reply that reports none is a `request-byte` line: the bytes sent, priced as an estimate.
 */
export interface DecisionRequest<Q extends DecisionQuestions = DecisionQuestions> extends ModelIntent {
  readonly state: DecisionState;
  readonly questions: Q;
  /** As `ModelRequest.abortSignal`: an aborted call records nothing, and may still be billed. */
  readonly abortSignal?: AbortSignal;
}

export interface Decision<Q extends DecisionQuestions = DecisionQuestions> {
  readonly answers: DecisionAnswers<Q>;
  /**
   * The input filled the model's context window, which is when the provider cuts a long text
   * state to fit without saying so: the answers may be about part of it.
   */
  readonly mayBeTruncated: boolean;
  /** `provider/modelId`. */
  readonly label: string;
  /** The one governance fact this call produced; already handed to `record`. */
  readonly line: ModelUsageLine;
}

/** Input at or past this share of the context window is reported as possibly truncated. */
const TRUNCATION_SHARE = 0.98;

/** What a settings screen shows for a spec before anyone runs it. */
export interface ModelStatus {
  readonly spec: string;
  readonly label: string;
  readonly provider: string;
  readonly modelId: string;
  /** The platform holds what this row needs. */
  readonly configured: boolean;
  /** The env vars it is missing, when not. */
  readonly missing: readonly string[];
  /** Where inference runs and what is sent there — the disclosure a settings screen shows. */
  readonly hosting: HostingInfo;
}

export interface ModelHostOptions {
  /** Platform-held credentials — the worker's own bindings. Only the row's own variables are read. */
  readonly env: CredentialEnv;
  /**
   * Provider factories this bundle statically carries (`{ anthropic: createAnthropic }`),
   * and — for a row that declares a binding transport — the binding itself, already
   * wrapped. `aiBinding` below is the sanctioned way to supply the Workers AI one.
   */
  readonly factories?: DirectFactories;
  /**
   * The Workers AI binding (`env.AI`), when the runtime has one.
   *
   * This is the transport we WANT for Cloudflare models: the runtime grants a capability,
   * the account that owns the script is billed, and no credential exists on the script to
   * be read, leaked or rotated. Supplying it makes the `cloudflare` row runnable with no
   * `CLOUDFLARE_AI_*` set at all.
   *
   * Typed `unknown` on purpose — `@substrat-run/vertical-host` must not depend on
   * `@cloudflare/workers-types` to describe an optional binding, and `workers-ai-provider`
   * validates what it is handed.
   */
  readonly aiBinding?: unknown;
  /**
   * The most per-word timings one `transcribe` call returns, over all its segments (#4008).
   * Default {@link MAX_TRANSCRIPTION_WORDS}. A segment whose words would pass it comes back
   * without `words`, as does every segment after it: a cut list is never returned.
   */
  readonly maxTranscriptionWords?: number;
  /**
   * The host's clock — stamped on every line.
   *
   * NOT `ctx.now()`, and it cannot be: a model call runs OUTSIDE any operation (D-59 —
   * no scope transaction may span a multi-second round-trip), so there is no `ctx` in
   * scope when this fires. The line's `at` is when the provider answered; the meter
   * entry the vertical writes afterwards carries `ctx.now()`, and the two are different
   * facts about different moments rather than one fact from two clocks. Injectable so a
   * scenario can freeze it — which is what R6 is really protecting.
   */
  readonly now?: () => Date;
  /** What this host sends to a model, for the disclosure: 'Customer messages and the excerpts they match'. */
  readonly sent?: string;
  /**
   * Policy, before the call. Throw to refuse: the model never runs, nothing is
   * recorded, and the caller sees the throw. A budget lives here.
   */
  readonly guard?: (intent: ModelIntent) => void | Promise<void>;
  /**
   * The ledger writes, after every successful call. A throw here fails the run —
   * a call that cannot be recorded must not look like one that was.
   */
  readonly record?: (line: ModelUsageLine) => void | Promise<void>;
}

export interface ModelHost {
  status(spec: string): ModelStatus;
  run(request: ModelRequest): Promise<ModelRun>;
  /**
   * Speech to text (#3321). Runs on the Workers AI binding only — the transport a vertical
   * already holds, and the one a call made around this host would take — and refuses any other
   * row before the guard, so nothing is spent on a call that could not have run.
   */
  transcribe(request: TranscriptionRequest): Promise<Transcription>;
  /**
   * A decision model's probabilities (#4821). Runs on the Workers AI binding only, and refuses a
   * spec that is not a decision model, a malformed question and an aborted signal before the guard.
   * A reply it cannot read throws `DecisionReplyError` after the line is recorded, carrying it.
   */
  decide<const Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<Decision<Q>>;
}

const DESCRIBE_MISSING = (envVar: string) => `${envVar} is not set on the platform`;

/** The row `aiBinding` is the transport of: the one whose `binding` is `workers-ai`. */
const WORKERS_AI = 'cloudflare';

/** A decision model answers `decide` only: refused before the guard anywhere else. */
function refuseDecisionModel(spec: string): void {
  const model = normalizeModelSpec(spec);
  if (decisionModelFor(model)) throw new TypeError(`'${model}' is a decision model: ask it with decide`);
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** The AI SDK's usage shape → the rate card's, with "reported" kept honest. */
export interface ReportedTokens extends StepTokens {
  readonly reported: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens: number;
}

export function stepTokensOf(usage: LanguageModelUsage | undefined): ReportedTokens {
  const input = usage?.inputTokens;
  const output = usage?.outputTokens;
  return {
    reported: typeof input === 'number' || typeof output === 'number',
    inputTokens: input ?? 0,
    outputTokens: output ?? 0,
    cachedInputTokens: usage?.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWriteTokens: usage?.inputTokenDetails?.cacheWriteTokens ?? 0,
  };
}

export function createModelHost(options: ModelHostOptions): ModelHost {
  const now = options.now ?? (() => new Date());
  // One place decides which providers this host can build. The binding, when present,
  // joins the same `factories` map the direct rows use — so `createModel` reaches it
  // through the seam it already had rather than a Cloudflare-shaped special case.
  //
  // Built per call, because the binding's gateway is per call: the attribution rides on
  // `gateway.metadata`, where the HTTP transport carries it as a header. Without a gateway
  // the binding call passes none, and nothing outside the vertical can attribute it (#3320).
  const factoriesFor = (attribution: ModelAttribution | undefined): DirectFactories => ({
    ...(options.factories ?? {}),
    ...(options.aiBinding
      ? {
          [WORKERS_AI]: () => (modelId: string) => {
            const gateway = attribution ? bindingGatewayFor(WORKERS_AI, { attribution, env: options.env }) : undefined;
            return createWorkersAI({ binding: options.aiBinding as never, ...(gateway ? { gateway } : {}) })(modelId);
          },
        }
      : {}),
  });
  const factories = factoriesFor(undefined);

  const status = (spec: string): ModelStatus => {
    const { provider, modelId } = parseModelSpec(spec);
    const creds = credentialsFrom(provider, options.env);
    // Exactly `createModel`'s rule, not a looser one. Only a row that DECLARES a binding
    // transport is credential-free; a `direct` row's factory (`createAnthropic`) is just
    // the package, and it still needs its key. Reported any looser, a settings screen
    // would call an Anthropic row 'configured' with no key set and the call would then
    // fail — the status lying about the thing it exists to answer.
    const row = providerRow(provider);
    const bound = Boolean(row?.kind === 'compatible' && row.binding && factories[provider]);
    return {
      spec: normalizeModelSpec(spec),
      label: `${provider}/${modelId}`,
      provider,
      modelId,
      configured: bound || creds.missing.length === 0,
      missing: bound ? [] : creds.missing,
      hosting: hostingInfo(provider, options.env, options.sent ? { sent: options.sent } : {}),
    };
  };

  const run = async (request: ModelRequest): Promise<ModelRun> => {
    // A region with no model to reach says so before anything is parsed, guarded or charged.
    regionGuard(options.env, 'ai');
    // Parse the attribution FIRST — before the guard, and long before anything
    // billable. It used to be validated only when the line was built, which is after
    // `generateText` has returned: a sixth key therefore bought a model call and then
    // threw, spending money that no ledger line accounted for. Parse, don't trust
    // (and the five-key limit is the whole reason this schema is `.strict()`).
    const attribution = modelAttribution.parse(request.attribution);
    // The shape of the request, checked before anything billable too.
    refuseDecisionModel(request.spec);
    if ((request.prompt === undefined) === (request.messages === undefined)) {
      throw new TypeError('a model request takes exactly one of `prompt` and `messages`');
    }
    const maxSteps = request.maxSteps ?? 4;
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MODEL_MAX_STEPS) {
      throw new RangeError(`maxSteps must be an integer from 1 to ${MODEL_MAX_STEPS}`);
    }

    // Then resolve: an unknown provider or an unconfigured row is refused before the
    // guard is consulted, so a budget is never charged for a call that could not have
    // happened.
    const resolved = createModel(request.spec, options.env, {
      factories: factoriesFor(attribution),
      hosted: true,
      describeMissing: DESCRIBE_MISSING,
    });
    // The guard sees the CANONICAL spec, never the caller's shorthand. `claude-opus-5`
    // and `anthropic:claude-opus-5` resolve to one model, so a policy written against
    // the canonical form would otherwise be bypassed by typing the short one.
    const model = normalizeModelSpec(request.spec);
    await options.guard?.({ spec: model, attribution });

    // The row's per-request extras — for Cloudflare's gateway, the attribution as
    // metadata and payload retention off; for every other row, nothing. The host does
    // not know which.
    const headers = requestHeadersFor(resolved.provider, { attribution: request.attribution, env: options.env });
    const tools: ToolSet | undefined = request.tools
      ? Object.fromEntries(
          Object.entries(request.tools).map(([name, t]) => [
            name,
            // The SDK's `zodSchema` names zod's input type parameter more narrowly than ours: the same
            // zod v4 schema at run time, so the cast changes a type, not a value.
            tool({ description: t.description, inputSchema: zodSchema(t.input as unknown as Parameters<typeof zodSchema>[0]), execute: (input: unknown) => t.execute(input) }),
          ]),
        )
      : undefined;
    const started = now();
    const call = {
      model: resolved.model,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(request.system ? { system: request.system } : {}),
      ...(request.messages ? { messages: request.messages.map((m) => ({ role: m.role, content: m.content })) } : { prompt: request.prompt! }),
      ...(tools ? { tools, stopWhen: stepCountIs(maxSteps) } : {}),
      ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.abortSignal ? { abortSignal: request.abortSignal } : {}),
      ...(request.maxRetries !== undefined ? { maxRetries: request.maxRetries } : {}),
    };
    const result = request.stream ? await streamed(call) : await generateText(call);
    const finished = now();

    const tokens = stepTokensOf(result.totalUsage);
    // Priced per step, since a rate card with tiers or cache rates prices each call on its own.
    const stepTokens = result.steps.length > 0 ? result.steps.map((st) => stepTokensOf(st.usage)) : [tokens];
    const line = modelUsageLine.parse({
      attribution,
      model,
      provider: resolved.provider,
      modelId: resolved.modelId,
      reported: tokens.reported,
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      cachedInputTokens: tokens.cachedInputTokens,
      cacheWriteTokens: tokens.cacheWriteTokens,
      listUsd: tokens.reported ? listCostOfSteps(model, stepTokens) : null,
      at: finished.toISOString(),
      elapsedMs: Math.max(0, finished.getTime() - started.getTime()),
    });
    await options.record?.(line);

    const steps: ModelRunStep[] = result.steps.map((st) => ({
      text: st.text,
      toolCalls: st.toolCalls.map((c) => ({ callId: c.toolCallId, tool: c.toolName, input: c.input })),
      toolResults: st.toolResults.map((r) => ({ callId: r.toolCallId, tool: r.toolName, output: r.output })),
      toolErrors: st.content
        .filter((c): c is Extract<typeof c, { type: 'tool-error' }> => c.type === 'tool-error')
        .map((c) => ({ callId: c.toolCallId, tool: c.toolName, message: c.error instanceof Error ? c.error.message : String(c.error) })),
    }));
    return { text: result.text, finishReason: result.finishReason, label: resolved.label, line, steps };
  };

  const transcribe = async (request: TranscriptionRequest): Promise<Transcription> => {
    regionGuard(options.env, 'ai');
    // The same order as `run`: everything that can be refused for free is refused before the guard.
    const attribution = modelAttribution.parse(request.attribution);
    if (!(request.audio instanceof Uint8Array) || request.audio.byteLength === 0) {
      throw new TypeError('a transcription request takes the audio as a non-empty Uint8Array');
    }
    const { provider, modelId } = parseModelSpec(request.spec);
    if (provider !== WORKERS_AI || !options.aiBinding) {
      throw new TypeError(
        `transcription runs on the Workers AI binding, and ${options.aiBinding ? `'${provider}' is not that row` : 'this host has none'}`,
      );
    }
    refuseDecisionModel(request.spec);
    const model = normalizeModelSpec(request.spec);
    await options.guard?.({ spec: model, attribution });

    // The binding's own transcription model, through the gateway `run` uses (#3320), so the call
    // carries the five keys into the gateway's analytics and leaves no log there.
    const gateway = bindingGatewayFor(WORKERS_AI, { attribution, env: options.env });
    // The adapter keeps a segment's text and times and drops the `words` a model such as
    // whisper-large-v3-turbo nests in it (#4008), so the raw answer is read on its way past.
    const rawAnswers: unknown[] = [];
    const inner = options.aiBinding as { run: (...a: unknown[]) => Promise<unknown> };
    const tapped = {
      ...inner,
      run: async (...a: unknown[]) => {
        const answer = await inner.run(...a);
        rawAnswers.push(answer);
        return answer;
      },
    };
    const transcriber = createWorkersAI({ binding: tapped as never, ...(gateway ? { gateway } : {}) }).transcription(
      modelId,
      request.language ? { language: request.language } : {},
    );
    const bytes = request.audio.byteLength;
    const started = now();
    const result = await transcribeAudio({
      model: transcriber,
      audio: request.audio,
      ...(request.abortSignal ? { abortSignal: request.abortSignal } : {}),
      ...(request.maxRetries !== undefined ? { maxRetries: request.maxRetries } : {}),
    });
    const finished = now();

    // The bytes are the host's own count of what it sent, so the line is reported whether or not
    // the model reports anything. The price is the estimate, and the card states its basis.
    const line = modelUsageLine.parse({
      attribution,
      model,
      provider,
      modelId,
      reported: true,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      unit: 'audio-byte',
      quantity: bytes,
      listUsd: listCostOfUnits(model, 'audio-byte', bytes),
      listUsdPer1TUnits: listRateOfUnits(model, 'audio-byte'),
      at: finished.toISOString(),
      elapsedMs: Math.max(0, finished.getTime() - started.getTime()),
    });
    await options.record?.(line);

    return {
      text: result.text,
      segments: withWords(
        result.segments,
        rawAnswers[rawAnswers.length - 1],
        options.maxTranscriptionWords ?? MAX_TRANSCRIPTION_WORDS,
      ),
      ...(result.language !== undefined ? { language: result.language } : {}),
      ...(result.durationInSeconds !== undefined ? { durationInSeconds: result.durationInSeconds } : {}),
      label: `${provider}/${modelId}`,
      line,
    };
  };

  const decide = async <const Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<Decision<Q>> => {
    regionGuard(options.env, 'ai');
    // The same order as `run`: everything that can be refused for free is refused before the guard.
    const attribution = modelAttribution.parse(request.attribution);
    checkDecisionRequest(request.state, request.questions);
    const { provider, modelId } = parseModelSpec(request.spec);
    if (provider !== WORKERS_AI || !options.aiBinding) {
      throw new TypeError(
        `decisions run on the Workers AI binding, and ${options.aiBinding ? `'${provider}' is not that row` : 'this host has none'}`,
      );
    }
    const model = normalizeModelSpec(request.spec);
    const decision = decisionModelFor(model);
    if (!decision) throw new TypeError(`'${model}' is not a decision model`);
    request.abortSignal?.throwIfAborted();
    await options.guard?.({ spec: model, attribution });
    request.abortSignal?.throwIfAborted();

    // Through the gateway `run` uses (#3320): the five keys reach its analytics, and it keeps no log.
    const gateway = bindingGatewayFor(WORKERS_AI, { attribution, env: options.env });
    const binding = options.aiBinding as { run: (model: string, input: unknown, options: unknown) => Promise<unknown> };
    const started = now();
    // One request is one call: a retry could bill twice for one recorded line.
    const input = { model: decision.wireModel, state: request.state, questions: clefQuestionsOf(request.questions) };
    const reply = await binding.run(
      modelId,
      input,
      { ...(gateway ? { gateway } : {}), ...(request.abortSignal ? { signal: request.abortSignal } : {}) },
    );
    const finished = now();

    // The provider answered, so the call is spent: the line is recorded before the reply is read,
    // and a reply the host cannot read still leaves exactly one line behind.
    const usage = reply && typeof reply === 'object' ? (reply as { usage?: { input_tokens?: unknown; output_tokens?: unknown } }).usage : undefined;
    const reported = isCount(usage?.input_tokens);
    const inputTokens = reported ? (usage!.input_tokens as number) : 0;
    const outputTokens = reported && isCount(usage?.output_tokens) ? usage!.output_tokens : 0;
    // A reply that reports no tokens is still a call the provider billed. Its line counts the bytes
    // of the request the host sent instead, as `transcribe` counts audio: an exact count, priced as
    // an estimate at the basis the decision models' table states. Never free, never invented tokens.
    // Capped at the context window at the same basis: the provider reads no more than that, so a
    // longer request is never billed past what one call can cost.
    const sent = reported ? 0 : new TextEncoder().encode(JSON.stringify(input)).byteLength;
    const ceiling = decision.contextTokens * DECISION_BYTES_PER_TOKEN;
    const bytes = Math.min(sent, ceiling);
    const line = modelUsageLine.parse({
      attribution,
      model,
      provider,
      modelId,
      reported: true,
      inputTokens,
      outputTokens,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      ...(reported
        ? { listUsd: listCostOfSteps(model, [{ inputTokens, outputTokens }]) }
        : {
            unit: 'request-byte',
            quantity: bytes,
            listUsd: listCostOfUnits(model, 'request-byte', bytes),
            listUsdPer1TUnits: listRateOfUnits(model, 'request-byte'),
          }),
      at: finished.toISOString(),
      elapsedMs: Math.max(0, finished.getTime() - started.getTime()),
    });
    await options.record?.(line);

    const read = readClefAnswers(request.questions, reply);
    if ('problem' in read) throw new DecisionReplyError(read.problem, line);
    return {
      answers: read.answers,
      mayBeTruncated: reported ? inputTokens >= decision.contextTokens * TRUNCATION_SHARE : sent >= ceiling,
      label: `${provider}/${modelId}`,
      line,
    };
  };

  return { status, run, transcribe, decide };
}

/**
 * A streamed call, assembled into what `generateText` returns. The AI SDK reports a stream's
 * failure only to `onError`: a stream that fails partway still RESOLVES with the text it had,
 * and one that fails before any output rejects with `NoOutputGeneratedError`, which hides the
 * provider's own error (its status, whether it is retryable). So the first error the stream
 * reports is kept and thrown in both cases, and an abort throws the signal's reason.
 */
async function streamed(call: Parameters<typeof streamText>[0]) {
  let failure: { readonly error: unknown } | undefined;
  const result = streamText({ ...call, onError: ({ error }) => { failure ??= { error }; } });
  let assembled;
  try {
    const [text, finishReason, totalUsage, steps] = await Promise.all([result.text, result.finishReason, result.totalUsage, result.steps]);
    assembled = { text, finishReason, totalUsage, steps };
  } catch (error) {
    throw failure ? failure.error : error;
  }
  if (failure) throw failure.error;
  return assembled;
}

/**
 * The adapter's segments, each with the words the model's own answer carries for it (#4008).
 * Matched by position, and only when the answer's `segments` and the adapter's agree in
 * count and, segment by segment, in text; a word that is not `{ word: string, start: number, end: number }` is left out;
 * the running total never passes `cap`.
 */
function withWords(
  segments: ReadonlyArray<{ text: string; startSecond: number; endSecond: number }>,
  raw: unknown,
  cap: number,
): Transcription['segments'] {
  const rawSegments = (raw as { segments?: unknown } | null | undefined)?.segments;
  const aligned = Array.isArray(rawSegments) && rawSegments.length === segments.length ? rawSegments : undefined;
  let total = 0;
  let over = false;
  return segments.map((sg, i) => {
    const base = { text: sg.text, startSecond: sg.startSecond, endSecond: sg.endSecond };
    const rawSegment = aligned?.[i] as { text?: unknown; words?: unknown } | undefined;
    // Words are taken only from the raw segment that is this one: same position, same text.
    if (over || !rawSegment || (rawSegment.text ?? '') !== sg.text) return base;
    const reported = rawSegment.words;
    if (!Array.isArray(reported)) return base;
    const words: TranscriptionWord[] = [];
    for (const w of reported as Array<{ word?: unknown; start?: unknown; end?: unknown }>) {
      if (typeof w?.word === 'string' && typeof w.start === 'number' && typeof w.end === 'number' && Number.isFinite(w.start) && Number.isFinite(w.end)) {
        words.push({ text: w.word, startSecond: w.start, endSecond: w.end });
      }
    }
    if (words.length === 0) return base;
    // The first segment past the cap ends the words: every later one goes without, however small.
    if (total + words.length > cap) {
      over = true;
      return base;
    }
    total += words.length;
    return { ...base, words };
  });
}
