/**
 * `@substrat-run/vertical-host/model/testing` — a stand-in for the Workers AI binding that answers
 * decision models from a script (#4821).
 *
 * On its own subpath so that a production entry, which imports `@substrat-run/vertical-host/model`,
 * cannot reach it: wiring it in there would answer every decision from a script while the app
 * looked as if it asked a model.
 */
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
