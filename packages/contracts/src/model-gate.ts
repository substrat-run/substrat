import { z } from 'zod';
import { instant, isWellFormedText, scopeId, tenantId, verticalSlug, type TenantId } from './ids.js';
import { storeDriverId, utf8Length } from './deploy.js';
import type { ModelUsageLine } from './model-usage.js';
import { jurisdiction } from './tenancy.js';

// D-101, D-102, D-99: the model gate in the platform's one exit, and what a store driver asks it.
//
// The gate is an entrypoint of the exit worker. A store script reaches it through a service binding
// the upload sets in the entry's reserved space, whose `props` name the app and the driver; only an
// upload can set them. The tenant and the scope come from the object name the store entry verified
// the object's own id against (K-52's check 5), never from the driver, and the gate checks them
// against the directory again. The driver holds neither the binding nor the claim: it calls
// `env.EMBED.embed(texts, model?)`, an object the entry built over both.

/** The exit worker's entrypoint the store script's binding names. */
export const MODEL_GATE_ENTRYPOINT = 'ModelGate';

/**
 * The name the upload binds the gate under in a store script. Inside the entry's reserved
 * `SUBSTRAT_STORE*` space, which the entry strips from the driver's env.
 */
export const STORE_MODELS_BINDING = 'SUBSTRAT_STORE_MODELS';

/** At most this many texts in one call (D-102). */
export const EMBED_MAX_TEXTS = 100;

/** At most this many bytes of UTF-8 in one text (D-102): 32 KiB. */
export const EMBED_MAX_TEXT_BYTES = 32 * 1024;

/**
 * What the upload writes into the binding's `props`: the app the store script serves and the driver
 * it runs. Strict: a field the gate does not read is a mistake in the uploader, not something to carry.
 */
export const modelGateProps = z.object({ app: verticalSlug, driver: storeDriverId }).strict();
export type ModelGateProps = z.infer<typeof modelGateProps>;

/**
 * Whom the call is for, read by the store entry from the object name it verified
 * (`<tenant>/<app>/<scope>/<binding>`). The gate refuses a claim whose app is not the props' app, and
 * a scope the directory does not hold for that app in that tenant.
 */
export const modelGateClaim = z.object({ tenantId, scopeId, app: verticalSlug }).strict();
export type ModelGateClaim = z.infer<typeof modelGateClaim>;

/**
 * One text to embed: non-empty, well-formed Unicode, and at most {@link EMBED_MAX_TEXT_BYTES} of
 * UTF-8. A longer text is refused, never truncated: a truncated text embeds as something it does not
 * say. A lone surrogate is refused because it has no UTF-8 form, so neither the bytes the gate counts
 * nor the text the provider receives would be the text the caller held.
 */
const embedText = z
  .string()
  .min(1)
  .refine(isWellFormedText, { message: 'a text must be well-formed Unicode, with no lone surrogate' })
  // A text holds at least as many bytes as code units, so the length alone refuses most long texts
  // without encoding them.
  .refine((text) => text.length <= EMBED_MAX_TEXT_BYTES && utf8Length(text) <= EMBED_MAX_TEXT_BYTES, {
    message: `a text is at most ${EMBED_MAX_TEXT_BYTES} bytes of UTF-8, and a longer one is refused, not truncated`,
  });

/** The longest catalog id a call may name. */
export const EMBED_MODEL_ID_MAX = 200;

/** The shape of a catalog id: the provider (lower-case), a colon, and the provider's own model id. */
export const EMBED_MODEL_ID_PATTERN = /^[a-z][a-z0-9-]*:\S+$/;

/**
 * One embedding call. `model` is a catalog id (`cloudflare:@cf/baai/bge-m3`: the provider's name, a
 * colon, the provider's own model id), the model the app resolved from its own setting; `null` or
 * absent means none named, and the platform's default answers. The request names what to embed and
 * with which model, never for whom.
 */
export const embedRequest = z
  .object({
    texts: z.array(embedText).min(1).max(EMBED_MAX_TEXTS),
    model: z
      .string()
      .max(EMBED_MODEL_ID_MAX)
      .regex(EMBED_MODEL_ID_PATTERN, { message: 'a model is named by its catalog id, provider:model' })
      .nullish()
      .transform((model) => model ?? undefined),
  })
  .strict();
export type EmbedRequest = z.input<typeof embedRequest>;

/**
 * Each refusal the gate answers, with its status. `jurisdiction` is K-84's (no model serves the
 * scope's jurisdiction, and the detail says so for the app to show); `held` is D-88's serving hold;
 * `not-offered` is the gate switched off, or a model it cannot call and price; `unavailable` is
 * the gate unable to reach what it checks (the budget, the directory), and a call may try again. Both
 * are 503: a driver tells them apart by `code`, never by the status;
 * `bad-request` also covers a text the provider refuses as longer than its context.
 */
export const EMBED_REFUSAL_STATUS = {
  'bad-request': 400,
  'not-on-record': 403,
  jurisdiction: 403,
  held: 403,
  'unknown-model': 404,
  'model-sunset': 410,
  budget: 429,
  provider: 502,
  'not-offered': 503,
  unavailable: 503,
} as const;
export type EmbedRefusalCode = keyof typeof EMBED_REFUSAL_STATUS;

type RefusalOf<C extends EmbedRefusalCode> = {
  readonly ok: false;
  readonly status: (typeof EMBED_REFUSAL_STATUS)[C];
  readonly code: C;
  readonly detail: string;
};
type PlainRefusalCode = Exclude<EmbedRefusalCode, 'budget' | 'model-sunset'>;

/**
 * A refused call. Past the daily budget, `retryAfter` is the seconds until it opens again; past a
 * replaced model's sunset, `replacedBy` is the catalog id of the model that replaced it.
 */
export type EmbedRefusal =
  | { [C in PlainRefusalCode]: RefusalOf<C> }[PlainRefusalCode]
  | (RefusalOf<'budget'> & { readonly retryAfter: number })
  | (RefusalOf<'model-sunset'> & { readonly replacedBy: string });

/** What a call sent and what the provider reported of it. `inputTokens` is null when it reported none. */
export interface EmbedUsage {
  readonly texts: number;
  /** The UTF-8 bytes of the texts sent: what the call is counted against the budget in, and priced from. */
  readonly bytes: number;
  readonly inputTokens: number | null;
}

/**
 * An answered call (D-102). `model` is the catalog id of the model that ran, the string a caller names
 * to keep using it, and `dimensions` its vector length. `vectors` holds one vector per text in the
 * order asked, row-major, `texts × dimensions` float32 values: across a JS RPC a typed array is copied
 * as bytes, and a Python caller reads it with one `to_bytes()`.
 */
export interface EmbedAnswered {
  readonly ok: true;
  readonly model: string;
  readonly dimensions: number;
  readonly vectors: Float32Array;
  readonly usage: EmbedUsage;
}

export type EmbedAnswer = EmbedAnswered | EmbedRefusal;

/** The control plane's entrypoint the exit's `MODEL_GATE_CALLS` binding names. No upload binds it to a script. */
export const MODEL_GATE_CALLS_ENTRYPOINT = 'ModelGateCalls';

/** The bytes of text a `(tenant, app)` may send through the gate in a UTC day when nothing else is set (D-101): 4 GB. */
export const MODEL_GATE_DAILY_BYTES_DEFAULT = 4_000_000_000;

/**
 * The default daily figure where a deployment reads it (D-101): `MODEL_GATE_DAILY_BYTES` when it is a
 * positive whole number of bytes, else {@link MODEL_GATE_DAILY_BYTES_DEFAULT}. The one rule for the
 * exit, which applies it, and the control plane, which shows it beside a pair's own figures: each
 * reads the variable of the same name, so a deployment that sets it sets it on both workers.
 */
export function modelGateDailyBytes(env: { readonly MODEL_GATE_DAILY_BYTES?: string | undefined }): number {
  const raw = env.MODEL_GATE_DAILY_BYTES?.trim();
  const n = Number(raw);
  return raw && Number.isSafeInteger(n) && n > 0 ? n : MODEL_GATE_DAILY_BYTES_DEFAULT;
}

/**
 * What the directory says of the scope a call claims: on record as the claimed app's, in the claimed
 * tenant and active, with its jurisdiction (immutable, K-7) and the end of its payer's serving hold
 * (D-88), or null when it is not held; or not, with why.
 */
export const modelGateScope = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), jurisdiction, heldUntil: instant.nullable() }).strict(),
  z.object({ ok: z.literal(false), detail: z.string().min(1) }).strict(),
]);
export type ModelGateScope = z.infer<typeof modelGateScope>;

const wholeBytesPerDay = z.number().int().positive();

/**
 * A `(tenant, app)`'s daily figures as the control plane holds them (D-101), in whole bytes: the
 * standing figure, null while the default holds ({@link modelGateDailyBytes}), and a temporary raise with its end, or null. Both
 * travel together, so the exit stops applying a raise at its end, however recently it read it, and
 * falls back to the standing figure without asking again.
 */
export const modelBudgetFigure = z
  .object({
    standingBytes: wholeBytesPerDay.nullable(),
    raise: z.object({ bytesPerDay: wholeBytesPerDay, until: instant }).strict().nullable(),
  })
  .strict();
export type ModelBudgetFigure = z.infer<typeof modelBudgetFigure>;

/** How far ahead a raise may end (D-101): seven days. */
export const MODEL_BUDGET_RAISE_MAX_DAYS = 7;
const RAISE_MAX_MS = MODEL_BUDGET_RAISE_MAX_DAYS * 86_400_000;

const modelBudgetRaise = z.object({ bytesPerDay: wholeBytesPerDay, until: instant }).strict();

const modelBudgetFields = { bytesPerDay: wholeBytesPerDay.nullable(), standing: wholeBytesPerDay.nullable(), raise: modelBudgetRaise.nullable() };
const inForce = (v: { bytesPerDay: number | null; standing: number | null; raise: { bytesPerDay: number } | null }): boolean =>
  v.bytesPerDay === (v.raise?.bytesPerDay ?? v.standing);
const IN_FORCE = 'the figure in force is the raise, else the standing figure';

/**
 * A `(tenant, app)`'s model budget as the directory holds it (D-101): `HostAdmin.modelBudget`'s answer,
 * and the admin row's `before` and `after`.
 *
 * - `bytesPerDay`: the figure in force, the raise before its end, else the standing figure; null when
 *   neither is set, and the deployment's default holds ({@link modelGateDailyBytes}).
 * - `standing`: the figure staff set, null for none.
 * - `raise`: the temporary raise and its end, null for none. A raise past its end reads as none.
 */
export const modelBudgetView = z.object(modelBudgetFields).strict().refine(inForce, IN_FORCE);
export type ModelBudgetView = z.infer<typeof modelBudgetView>;

/**
 * What `GET` and `PUT /tenants/:t/apps/:app/model-budget` answer (D-101): the view, and `default`, the
 * deployment's default figure ({@link modelGateDailyBytes}), which holds while `bytesPerDay` is null.
 * The control plane reads it by the exit's own rule, so the baseline a team sees is the one applied.
 */
export const modelBudgetAnswer = z.object({ ...modelBudgetFields, default: wholeBytesPerDay }).strict().refine(inForce, IN_FORCE);
export type ModelBudgetAnswer = z.infer<typeof modelBudgetAnswer>;

/**
 * The body of `PUT /tenants/:t/apps/:app/model-budget` (D-101), one of four writes:
 *
 * - `{ bytesPerDay, until }`: a raise of a whole, positive number of bytes a day until a time at most
 *   {@link MODEL_BUDGET_RAISE_MAX_DAYS} days ahead. It replaces the raise in force.
 * - `{ bytesPerDay, until: null }`: the standing figure, which only staff set.
 * - `{ bytesPerDay: null }`: the raise in force ends now.
 * - `{ bytesPerDay: null, until: null }`: the standing figure is cleared, so the default holds again.
 *   Only staff clear it.
 */
export const modelBudgetWriteBody = z.union([
  z.object({ bytesPerDay: wholeBytesPerDay.max(Number.MAX_SAFE_INTEGER), until: instant.nullable() }).strict(),
  z.object({ bytesPerDay: z.null(), until: z.null() }).strict(),
  z.object({ bytesPerDay: z.null() }).strict(),
]);
export type ModelBudgetWriteBody = z.infer<typeof modelBudgetWriteBody>;

/**
 * Why a raise ending at `until` is refused at `now`, as a sentence for the team, or null when it may
 * end then: in the future, and at most {@link MODEL_BUDGET_RAISE_MAX_DAYS} days ahead. One rule for
 * the control plane, which decides, and for the dashboard's form, which says it before sending.
 */
export function raiseUntilProblem(until: string, now: Date): string | null {
  const end = Date.parse(until);
  if (Number.isNaN(end)) return `a raise ends at a date and time; '${until}' is neither`;
  if (end <= now.getTime()) return `a raise ends in the future, and ${new Date(end).toISOString()} has passed`;
  const latest = now.getTime() + RAISE_MAX_MS;
  if (end > latest) {
    return `a raise ends at most ${MODEL_BUDGET_RAISE_MAX_DAYS} days ahead, by ${new Date(latest).toISOString()}; ${new Date(end).toISOString()} is later`;
  }
  return null;
}

/**
 * What recording one gate call's line came to: recorded, or already recorded under that request id
 * (`recorded: false`); or refused, with why, which no retry changes.
 */
export const modelGateRecordAnswer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), recorded: z.boolean() }).strict(),
  z.object({ ok: z.literal(false), detail: z.string().min(1) }).strict(),
]);
export type ModelGateRecordAnswer = z.infer<typeof modelGateRecordAnswer>;

/**
 * The control plane's door for the gate (`MODEL_GATE_CALLS_ENTRYPOINT`): the directory's word on a
 * scope, the ledger write for a call, and a `(tenant, app)`'s daily figure. A method throws when the
 * control plane could not answer, so the caller can tell a refusal from a failure.
 */
export interface ModelGateCallsBinding {
  scope(claim: ModelGateClaim): Promise<ModelGateScope>;
  record(line: ModelUsageLine, requestId: string): Promise<ModelGateRecordAnswer>;
  budget(tenantId: TenantId, app: string): Promise<ModelBudgetFigure>;
}
