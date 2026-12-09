import { WorkerEntrypoint } from 'cloudflare:workers';
import type { PassPublicReadAdmission } from '@substrat-run/contracts';
import { admitPassRead, settlePassRead, type PassPublicReadsEnv } from './pass-public-reads.js';

/**
 * D-86 (owner decision 2026-12-09, option b): the egress worker's end of the binding the uploader
 * gives a script that carries the pass box (`PASS_PUBLIC_READS_BINDING`). The calling app is
 * `this.ctx.props`, which only the binding's configuration sets, never an argument. Everything it
 * decides is `pass-public-reads.ts`, which the node suites reach without the workers runtime.
 */
export class PassPublicReads extends WorkerEntrypoint<PassPublicReadsEnv> {
  /** Admit one hop of a container's public read against its `(tenant, app)`'s budget for today. */
  admit(claim: unknown, request: unknown): Promise<PassPublicReadAdmission> {
    return admitPassRead(this.env, this.ctx.props, claim, request);
  }

  /** Settle a hop `admit` admitted, giving back what it reserved and did not carry. */
  settle(claim: unknown, settle: unknown): Promise<boolean> {
    return settlePassRead(this.env, this.ctx.props, claim, settle);
  }
}
