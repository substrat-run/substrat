/**
 * Decisions (#4821): the provider-neutral half of `ModelHost.decide` — the questions an app asks,
 * the answers it gets back typed from them, the checks made before anything is sent, the reading
 * of a provider's reply, and a scripted stand-in for tests.
 *
 * The names here are ours. A provider's wire words (`noul`, `criteria`) appear only where a
 * request is written and a reply is read, so another row with another wire shape is a second
 * reader, not a second vocabulary.
 *
 * Probabilities only, never a verdict: where the line between "spam" and "not spam" falls is a
 * property of the app's own labelled examples, so a threshold is the app's to keep.
 */
import type { ModelUsageLine } from '@substrat-run/contracts';

/** A proposition the model gives the probability of. `yes` and `no` describe each side, when that helps. */
export interface YesNoQuestion {
  readonly type: 'yesNo';
  readonly instructions: string;
  readonly yes?: string;
  readonly no?: string;
}

/** One of 2 to 255 unordered options, each named by its key and described by its value. */
export interface ChoiceQuestion {
  readonly type: 'choice';
  readonly instructions: string;
  readonly options: Readonly<Record<string, string>>;
}

/** A level on an ordered scale of 2 to 10, lowest first. */
export interface ScoreQuestion {
  readonly type: 'score';
  readonly instructions: string;
  readonly levels: readonly string[];
}

export type DecisionQuestion = YesNoQuestion | ChoiceQuestion | ScoreQuestion;

/** 1 to 64 questions, keyed by an id of letters, digits, `_`, `.` and `-` (at most 100). */
export type DecisionQuestions = Readonly<Record<string, DecisionQuestion>>;

/** What the model decides about: text, or structured data sent as JSON. */
export type DecisionState = string | number | boolean | null | readonly DecisionState[] | { readonly [key: string]: DecisionState };

/** The answer to one question, typed from it: a choice returns only its own options. */
export type DecisionAnswer<Q extends DecisionQuestion> = Q extends YesNoQuestion
  ? { readonly probability: number }
  : Q extends { readonly type: 'choice'; readonly options: infer O }
    ? {
        /** The most probable option. */
        readonly option: Extract<keyof O, string>;
        readonly probabilities: { readonly [K in Extract<keyof O, string>]: number };
        /** From the shape of the distribution, not an independent check. */
        readonly confidence: number;
      }
    : Q extends ScoreQuestion
      ? {
          /** The probability-weighted level, 0 the lowest: it can fall between levels. */
          readonly value: number;
          /** One per level, lowest first. */
          readonly probabilities: readonly number[];
          readonly confidence: number;
        }
      : never;

export type DecisionAnswers<Q extends DecisionQuestions> = { readonly [K in keyof Q]: DecisionAnswer<Q[K]> };

/**
 * A provider answered, so the call is spent and its line recorded, but the reply is not one the
 * host can read: an option not offered, a missing or extra answer, a probability out of range.
 * The line rides on the error, because the app must still send it to the platform.
 */
export class DecisionReplyError extends Error {
  readonly line: ModelUsageLine;
  constructor(message: string, line: ModelUsageLine) {
    super(message);
    this.name = 'DecisionReplyError';
    this.line = line;
  }
}

export const MAX_DECISION_QUESTIONS = 64;
const QUESTION_ID = /^[A-Za-z0-9_.-]{1,100}$/;

/** Everything about a request that can be refused for free, refused before the guard. */
export function checkDecisionRequest(state: unknown, questions: DecisionQuestions): void {
  if (typeof state === 'string' ? state.length === 0 : state === undefined || JSON.stringify(state) === undefined) {
    throw new TypeError('a decision takes a non-empty text state, or JSON');
  }
  const ids = questions && typeof questions === 'object' ? Object.keys(questions) : [];
  if (ids.length < 1 || ids.length > MAX_DECISION_QUESTIONS) {
    throw new RangeError(`a decision takes 1 to ${MAX_DECISION_QUESTIONS} questions, got ${ids.length}`);
  }
  for (const id of ids) {
    if (!QUESTION_ID.test(id)) throw new TypeError(`question id '${id}' is not 1 to 100 letters, digits, '_', '.' or '-'`);
    const q = questions[id]!;
    if (typeof q.instructions !== 'string' || q.instructions.trim() === '') throw new TypeError(`question '${id}' has no instructions`);
    switch (q.type) {
      case 'yesNo':
        break;
      case 'choice': {
        const options = q.options && typeof q.options === 'object' ? Object.keys(q.options) : [];
        if (options.length < 2 || options.length > 255) throw new RangeError(`question '${id}': a choice takes 2 to 255 options`);
        if (options.some((o) => o === '')) throw new TypeError(`question '${id}': an option is named by a non-empty string`);
        break;
      }
      case 'score':
        if (!Array.isArray(q.levels) || q.levels.length < 2 || q.levels.length > 10) throw new RangeError(`question '${id}': a score takes 2 to 10 levels`);
        break;
      default:
        throw new TypeError(`question '${id}' has an unknown type`);
    }
  }
}

/** The questions as Clef's input takes them. */
export function clefQuestionsOf(questions: DecisionQuestions): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(questions).map(([id, q]) => {
      switch (q.type) {
        case 'yesNo': {
          const criteria = { ...(q.yes !== undefined ? { true: q.yes } : {}), ...(q.no !== undefined ? { false: q.no } : {}) };
          return [id, { type: 'noul', instructions: q.instructions, ...(Object.keys(criteria).length ? { criteria } : {}) }];
        }
        case 'choice':
          return [id, { type: 'choice', instructions: q.instructions, criteria: { ...q.options } }];
        case 'score':
          return [id, { type: 'score', instructions: q.instructions, criteria: [...q.levels] }];
      }
    }),
  );
}

const isProbability = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;

/** `probabilities` with exactly `keys`, each a probability; undefined otherwise. */
function distribution(value: unknown, keys: readonly string[]): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const got = Object.keys(value);
  if (got.length !== keys.length || !keys.every((k) => Object.hasOwn(value, k))) return undefined;
  return keys.every((k) => isProbability((value as Record<string, unknown>)[k])) ? (value as Record<string, number>) : undefined;
}

/**
 * A Clef reply (`schema-output.json`) read into neutral answers, or the reason it cannot be.
 * Strict: every question answered, nothing else answered, every option and level one that was
 * offered, every probability in [0, 1].
 */
export function readClefAnswers<Q extends DecisionQuestions>(
  questions: Q,
  reply: unknown,
): { readonly answers: DecisionAnswers<Q> } | { readonly problem: string } {
  const answers = (reply as { answers?: unknown } | null | undefined)?.answers;
  if (!reply || typeof reply !== 'object' || !answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return { problem: 'the decision model’s reply carries no answers' };
  }
  for (const id of Object.keys(answers)) if (!Object.hasOwn(questions, id)) return { problem: `the reply answers '${id}', which was not asked` };
  const out: Record<string, unknown> = {};
  for (const [id, q] of Object.entries(questions)) {
    const a = (answers as Record<string, Record<string, unknown> | undefined>)[id];
    if (!a || typeof a !== 'object') return { problem: `the reply has no answer to '${id}'` };
    const bad = { problem: `the reply’s answer to '${id}' is not a ${q.type} answer the host can read` };
    switch (q.type) {
      case 'yesNo':
        if (a.type !== 'noul' || !isProbability(a.noul)) return bad;
        out[id] = { probability: a.noul };
        break;
      case 'choice': {
        const options = Object.keys(q.options);
        const probabilities = distribution(a.probabilities, options);
        if (a.type !== 'choice' || typeof a.choice !== 'string' || !options.includes(a.choice) || !probabilities || !isProbability(a.confidence)) return bad;
        out[id] = { option: a.choice, probabilities: { ...probabilities }, confidence: a.confidence };
        break;
      }
      case 'score': {
        const keys = q.levels.map((_, i) => String(i));
        const probabilities = distribution(a.probabilities, keys);
        const value = a.score;
        if (a.type !== 'score' || !probabilities || typeof value !== 'number' || !(value >= 0 && value <= q.levels.length - 1) || !isProbability(a.confidence)) return bad;
        out[id] = { value, probabilities: keys.map((k) => probabilities[k]!), confidence: a.confidence };
        break;
      }
    }
  }
  return { answers: out as DecisionAnswers<Q> };
}

/** What a script answers for one question, in the host's names; the binding writes the wire shape. */
export type ScriptedAnswer =
  | { readonly probability: number }
  /** `probabilities` defaults to 1 on `option` and 0 elsewhere; `confidence` to the highest probability. */
  | { readonly option: string; readonly probabilities?: Readonly<Record<string, number>>; readonly confidence?: number }
  /** `value` defaults to the probability-weighted level; `confidence` to the highest probability. */
  | { readonly probabilities: readonly number[]; readonly value?: number; readonly confidence?: number };

export type DecisionScript =
  | Readonly<Record<string, ScriptedAnswer>>
  | ((call: { readonly model: string; readonly state: unknown; readonly questions: readonly string[] }) => Readonly<Record<string, ScriptedAnswer>>);

export interface ScriptedDecisionBinding {
  /** Each call it answered, in order: the model id and the input as the host wrote it. */
  readonly calls: ReadonlyArray<{ readonly model: string; readonly input: unknown }>;
  run(model: string, input: unknown, options?: { readonly signal?: AbortSignal }): Promise<unknown>;
}

/**
 * A stand-in for the Workers AI binding that answers decision models from a script, for tests and
 * for a local server with no `env.AI`: `createModelHost({ env, aiBinding: scriptedDecisionBinding(…) })`.
 * The host around it is the real one, so the guard runs, a line is recorded and priced, and a
 * script that answers an option not offered is refused just as a provider's reply would be.
 *
 * It reports `inputTokens` (default: a quarter of the input's JSON length, rounded up) and no
 * output. It answers nothing else: a `run` or `transcribe` through it throws.
 */
export function scriptedDecisionBinding(script: DecisionScript, options: { readonly inputTokens?: number } = {}): ScriptedDecisionBinding {
  const calls: Array<{ model: string; input: unknown }> = [];
  return {
    calls,
    async run(model, input, runOptions) {
      runOptions?.signal?.throwIfAborted();
      const asked = (input as { questions?: unknown; state?: unknown } | null)?.questions;
      if (!asked || typeof asked !== 'object') throw new Error('the scripted binding answers decision models only');
      calls.push({ model, input });
      const wire = asked as Record<string, { criteria?: unknown }>;
      const scripted = typeof script === 'function' ? script({ model, state: (input as { state?: unknown }).state, questions: Object.keys(wire) }) : script;
      const answers = Object.fromEntries(
        Object.entries(scripted).map(([id, a]) => {
          if ('probability' in a) return [id, { type: 'noul', noul: a.probability }];
          if ('option' in a) {
            const offered = wire[id]?.criteria && typeof wire[id]!.criteria === 'object' ? Object.keys(wire[id]!.criteria as object) : [a.option];
            const probabilities = a.probabilities ?? Object.fromEntries(offered.map((o) => [o, o === a.option ? 1 : 0]));
            return [id, { type: 'choice', choice: a.option, probabilities, confidence: a.confidence ?? Math.max(...Object.values(probabilities)) }];
          }
          const levels = Array.isArray(wire[id]?.criteria) ? (wire[id]!.criteria as unknown[]) : a.probabilities;
          return [
            id,
            {
              type: 'score',
              score: a.value ?? a.probabilities.reduce((sum, p, i) => sum + p * i, 0),
              legend: Object.fromEntries(levels.map((l, i) => [String(i), l])),
              probabilities: Object.fromEntries(a.probabilities.map((p, i) => [String(i), p])),
              confidence: a.confidence ?? Math.max(...a.probabilities),
            },
          ];
        }),
      );
      const inputTokens = options.inputTokens ?? Math.ceil(JSON.stringify(input).length / 4);
      return { model: 'scripted', answers, usage: { input_tokens: inputTokens, output_tokens: 0 } };
    },
  };
}
