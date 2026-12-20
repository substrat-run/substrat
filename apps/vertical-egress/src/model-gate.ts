/**
 * D-101, D-102, K-84, D-88: the model gate in the platform's one exit. A store script reaches it over the
 * `ModelGate` entrypoint (`model-gate-entry.ts`) with the app and driver in the binding's props, which
 * only an upload sets, and the tenant and scope as the store entry's claim from the verified object
 * name. The gate calls Workers AI over the exit's `ai` binding (not a credential, D-91), so the caller
 * waits for the provider's answer, and it observes each call's usage itself: one ledger line per call.
 *
 * In order, with nothing read past the first refusal:
 *
 * 1. the switch: `MODEL_GATE` must be `on`, else `503 not-offered`;
 * 2. the caller: props, claim and request parse, and the claim's app is the props' app;
 * 3. the model: `embeddingModel` (unknown, replaced past its sunset); the gate calls only Workers AI
 *    models priced by the bytes sent, so a model priced by reported tokens is `503 not-offered`
 *    rather than a line recorded unpriced (D-88 counts an unpriced line as free); choosing the model
 *    or attributing the call failing is `503 unavailable`, before anything is reserved;
 * 4. the budget object for `(tenant, app)`, one call: scope on record, jurisdiction, hold, the day's
 *    bytes (`model-budget.ts`); it reserves the call's bytes and prices them, carrying what is under
 *    $0.000001 to the pair's next line, so many small calls cost what their bytes cost together;
 * 5. the provider: `{ text, truncate_inputs: false }` through the gateway with the five attribution
 *    keys; only a plain embedding answer of `texts × dimensions` numbers finite as float32 is taken.
 *    What a failing provider said is logged under the request id, never answered: the answer is the
 *    code and a fixed sentence;
 * 6. the answer: one `Float32Array`, the model's catalog id and its dimensions.
 *
 * After the answer (`defer`, the entrypoint's `waitUntil`), one protocol for the line: the gate
 * offers it to the control plane once, under the call's request id and for at most
 * `RECORD_TIMEOUT_MS` (so the settle still runs inside `waitUntil`'s time), then settles the hold (all
 * bytes spent, or none for a refused or failed call). A line the control plane did not take is logged
 * whole (`model-gate.record-deferred`) and rides in that settle; the budget object keeps it until an
 * admit or its alarm records it (`model-budget.ts`), and the request id makes every later try write
 * nothing twice. A line the settle did not take either is logged again as `model-gate.record-failed`.
 * Either log is enough to record the call by hand; the daily reconciliation against the provider's own
 * counts sees it either way. A line the control plane refuses is logged once and kept nowhere: no
 * retry changes a refusal.
 *
 * Plain functions over the env, so the node suites reach them without the workers runtime.
 */
import {
  embedRequest,
  EMBED_REFUSAL_STATUS,
  modelAttribution,
  modelGateClaim,
  modelGateProps,
  modelGateRecordAnswer,
  utf8Length,
  type EmbedAnswer,
  type EmbedRefusal,
  type EmbedRefusalCode,
  type ModelGateCallsBinding,
  type ModelUsageLine,
} from '@substrat-run/contracts';
import { bindingGatewayFor, embeddingModel, type EmbeddingModelChoice } from '@substrat-run/model-providers';
import { admitEmbed, recordWithin, settleEmbed, type ModelBudgetEnv } from './model-budget.js';

/** The provider whose models the gate calls, over the exit's `ai` binding. */
const WORKERS_AI = 'cloudflare';

/** The part of Workers AI's binding the gate uses. */
export interface WorkersAi {
  run(model: string, inputs: unknown, options?: unknown): Promise<unknown>;
}

export interface ModelGateEnv extends ModelBudgetEnv {
  /** `on` offers the gate; anything else answers `503 not-offered` and calls nothing. */
  MODEL_GATE?: string;
  MODEL_BUDGET?: DurableObjectNamespace;
  AI?: WorkersAi;
  CLOUDFLARE_AI_GATEWAY_ID?: string;
}

/** What the entrypoint lends a call; the rest is the suites'. */
export interface GateRuntime {
  /** Work for after the answer, started by whoever lends it (the entrypoint's `waitUntil`), never by the gate. */
  defer(work: () => Promise<unknown>): void;
  now?(): number;
  requestId?(): string;
  log?(event: string, detail: Record<string, unknown>): void;
  models?(id: string | undefined, now: number): EmbeddingModelChoice;
}

type PlainCode = Exclude<EmbedRefusalCode, 'budget' | 'model-sunset'>;
type Log = (event: string, detail: Record<string, unknown>) => void;
const refuse = <C extends PlainCode>(code: C, detail: string): EmbedRefusal =>
  ({ ok: false, status: EMBED_REFUSAL_STATUS[code], code, detail }) as EmbedRefusal;

const consoleLog: Log = (event, detail) => {
  console.error(JSON.stringify({ event, ...detail }));
};

/** What a provider says when an input is longer than the model takes. */
const TOO_LONG = /too long|exceeds?\b.*\b(context|length|tokens?|limit)|maximum (context|input|sequence)/i;

/**
 * The vectors of a plain embedding answer: `data` rows of `dimensions` numbers, finite as float32, one
 * per text, and a `shape` that says so. Any other answer (a ranking, an async receipt, a short or wide
 * row, a number past float32's range) is null: never a short vector.
 */
export function vectorsOf(answer: unknown, texts: number, dimensions: number): Float32Array | null {
  if (typeof answer !== 'object' || answer === null) return null;
  const { data, shape } = answer as { data?: unknown; shape?: unknown };
  if (!Array.isArray(shape) || shape.length !== 2 || shape[0] !== texts || shape[1] !== dimensions) return null;
  if (!Array.isArray(data) || data.length !== texts) return null;
  const vectors = new Float32Array(texts * dimensions);
  for (let i = 0; i < texts; i++) {
    const row: unknown = data[i];
    if (!Array.isArray(row) || row.length !== dimensions) return null;
    for (let j = 0; j < dimensions; j++) {
      const value: unknown = row[j];
      if (typeof value !== 'number') return null;
      vectors[i * dimensions + j] = value;
      if (!Number.isFinite(vectors[i * dimensions + j])) return null;
    }
  }
  return vectors;
}

/** One embedding call through the gate. Never throws: every failure is an answer. */
export async function embedThroughGate(
  env: ModelGateEnv,
  rawProps: unknown,
  rawClaim: unknown,
  rawRequest: unknown,
  runtime: GateRuntime,
): Promise<EmbedAnswer> {
  if (env.MODEL_GATE !== 'on') return refuse('not-offered', 'embeddings through the platform are not offered in this environment (D-101)');
  const props = modelGateProps.safeParse(rawProps);
  if (!props.success) return refuse('not-offered', 'this binding names no app and driver an upload set, so no call can be counted or made (D-101)');
  const claim = modelGateClaim.safeParse(rawClaim);
  if (!claim.success) return refuse('bad-request', 'a call is made for a tenant, a scope and an app, as the store entry names them');
  const request = embedRequest.safeParse(rawRequest);
  if (!request.success) return refuse('bad-request', request.error.issues.map((issue) => issue.message).join('; '));
  const { app, driver } = props.data;
  const { tenantId, scopeId } = claim.data;
  if (claim.data.app !== app) return refuse('not-on-record', `the call is claimed for '${claim.data.app}', and this binding serves '${app}'`);

  const now = runtime.now?.() ?? Date.now();
  const log = runtime.log ?? consoleLog;
  const requestId = runtime.requestId?.() ?? crypto.randomUUID();
  const { AI: ai, MODEL_BUDGET: budgets, MODEL_GATE_CALLS: calls } = env;
  if (!ai || !budgets || !calls) return refuse('not-offered', 'the gate is switched on without the bindings it calls, so it makes no call (D-101)');
  const { texts } = request.data;
  let prepared;
  try {
    const choice = (runtime.models ?? embeddingModel)(request.data.model, now);
    if (!choice.ok) {
      return choice.code === 'model-sunset'
        ? { ok: false, status: EMBED_REFUSAL_STATUS['model-sunset'], code: 'model-sunset', detail: choice.detail, replacedBy: choice.replacedBy }
        : refuse('unknown-model', choice.detail);
    }
    const { model, price } = choice;
    const colon = model.id.indexOf(':');
    const provider = model.id.slice(0, colon);
    if (provider !== WORKERS_AI || price.pricedBy !== 'text-byte') {
      return refuse('not-offered', `the gate calls Workers AI models priced by the bytes sent, and ${model.id} is not one yet (D-101)`);
    }
    const bytes = texts.reduce((sum, text) => sum + utf8Length(text), 0);
    const attribution = modelAttribution.parse({
      tenant: tenantId,
      scope: scopeId,
      vertical: app,
      version: `store:${driver}`,
      operation: `store:${driver}/embed`,
    });
    const gateway = bindingGatewayFor(WORKERS_AI, {
      attribution,
      env: env.CLOUDFLARE_AI_GATEWAY_ID ? { CLOUDFLARE_AI_GATEWAY_ID: env.CLOUDFLARE_AI_GATEWAY_ID } : {},
    });
    prepared = { model, rate: price.rate, provider, modelId: model.id.slice(colon + 1), bytes, attribution, gateway };
  } catch (e) {
    log('model-gate.prepare-failed', { requestId, error: e instanceof Error ? e.message : String(e) });
    return refuse('unavailable', 'the gate could not prepare the call, so no call is made; try again (D-101)');
  }
  const { model, rate, provider, modelId, bytes, attribution, gateway } = prepared;

  const admitted = await admitEmbed(budgets, { tenantId, app, scopeId, model, rate, reserve: bytes });
  if (!admitted.ok) return admitted;
  const settle = (spent: number) => runtime.defer(() => settleEmbed(budgets, tenantId, app, admitted.hold, spent));

  const started = runtime.now?.() ?? Date.now();
  let answer: unknown;
  try {
    answer = await ai.run(modelId, { text: texts, truncate_inputs: false }, gateway ? { gateway } : undefined);
  } catch (e) {
    settle(0);
    const said = e instanceof Error ? e.message : String(e);
    log('model-gate.provider-failed', { requestId, model: model.id, error: said });
    if (TOO_LONG.test(said)) return refuse('bad-request', `a text is longer than ${model.id} takes as one input; send it as shorter texts`);
    return refuse('provider', `${model.id} failed the call; try again`);
  }
  const vectors = vectorsOf(answer, texts.length, model.dimensions);
  if (vectors === null) {
    settle(0);
    return refuse('provider', `${model.id} answered something other than ${texts.length} vectors of ${model.dimensions} numbers`);
  }
  const finished = runtime.now?.() ?? Date.now();
  const line: ModelUsageLine = {
    attribution,
    model: model.id,
    provider,
    modelId,
    reported: true,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    unit: 'text-byte',
    quantity: bytes,
    listUsd: admitted.listUsd,
    at: new Date(finished).toISOString() as ModelUsageLine['at'],
    elapsedMs: Math.max(0, finished - started),
  };
  runtime.defer(async () => {
    const failed = await recordLine(calls, line, requestId, log);
    if (failed !== null) log('model-gate.record-deferred', { requestId, error: failed, line });
    const taken = await settleEmbed(budgets, tenantId, app, admitted.hold, bytes, failed === null ? undefined : { requestId, line });
    if (failed !== null && !taken) log('model-gate.record-failed', { requestId, error: failed, line });
  });
  return { ok: true, model: model.id, dimensions: model.dimensions, vectors, usage: { texts: texts.length, bytes, inputTokens: null } };
}

/**
 * Offer the line to the control plane once, within `RECORD_TIMEOUT_MS`. Null when it was recorded, or
 * refused (logged: no retry changes a refusal); else why it failed or ran late, and the line goes to
 * the budget object with the settle.
 */
async function recordLine(
  calls: ModelGateCallsBinding,
  line: ModelUsageLine,
  requestId: string,
  log: Log,
): Promise<string | null> {
  try {
    const answer = modelGateRecordAnswer.parse(await recordWithin(calls, line, requestId));
    if (!answer.ok) log('model-gate.record-refused', { requestId, detail: answer.detail, line });
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
