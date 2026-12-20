import { WorkerEntrypoint } from 'cloudflare:workers';
import type { EmbedAnswer } from '@substrat-run/contracts';
import { embedThroughGate, type ModelGateEnv } from './model-gate.js';

/**
 * D-101: the exit's model gate, the entrypoint a store script's `SUBSTRAT_STORE_MODELS` binding names
 * (`MODEL_GATE_ENTRYPOINT`). The app and driver are `this.ctx.props`, which only the binding's
 * configuration sets, never an argument. Everything it decides is `model-gate.ts`, which the node suites
 * reach without the workers runtime; the settle and the ledger line run after the answer, under
 * `waitUntil`.
 */
export class ModelGate extends WorkerEntrypoint<ModelGateEnv> {
  embed(claim: unknown, request: unknown): Promise<EmbedAnswer> {
    return embedThroughGate(this.env, this.ctx.props, claim, request, {
      defer: (work) => this.ctx.waitUntil(work()),
    });
  }
}
