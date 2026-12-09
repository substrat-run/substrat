import { z } from 'zod';
import { scopeId, tenantId, verticalSlug } from './ids.js';

// D-86, owner decision 2026-12-09 (option b): how a container pass's public reads are counted against
// the daily budget per (tenant, app) the egress worker holds (`PublicReadBudget`).
//
// The pass box runs in the app's own script, and a Durable Object's outbound call never passes the
// dispatch namespace's outbound worker, so it carries no dispatch parameters naming its caller. The
// uploader gives a script that carries the pass box a SERVICE BINDING to the egress worker's
// `PassPublicReads` entrypoint and writes the calling app into that binding's `props`. The runtime
// hands `props` to the entrypoint as `ctx.props`, and only someone who may upload the script can set
// them: whatever the box passes as arguments, it cannot name another app.
//
// `props` prove the APP, and only the app. One upload serves every tenant that installed it, so the
// tenant and the scope are the box's claim, taken from the run it was launched for. Until RFC §6.4
// holds (broker-and-tenant-isolation.md), code the app wrote shares the script's isolate with the box,
// so it could name another tenant of the SAME app; it can never charge another app's budget. The same
// limit `supervisor-relay.ts` records for the broker relay.

/** The name the uploader binds the egress worker's entrypoint under, in a script carrying the pass box. */
export const PASS_PUBLIC_READS_BINDING = 'SUBSTRAT_PUBLIC_READS';

/** The egress worker's entrypoint the binding names. */
export const PASS_PUBLIC_READS_ENTRYPOINT = 'PassPublicReads';

/**
 * What the uploader writes into the binding's `props`, from the upload's own reserved app binding,
 * never anything the bundle declared. Strict: a field the egress worker does not read is a mistake in
 * the uploader, not something to carry.
 */
export const passPublicReadsProps = z.object({ app: verticalSlug }).strict();
export type PassPublicReadsProps = z.infer<typeof passPublicReadsProps>;

/**
 * Who the box says is reading: the tenant and scope of the run it was launched for. A claim, read
 * only to key the budget beside `props.app`. Strict, so a claim that names an app is refused rather
 * than read past.
 */
export const passPublicReadClaim = z.object({ tenantId, scopeId }).strict();
export type PassPublicReadClaim = z.infer<typeof passPublicReadClaim>;

/** One hop the box asks to send: the most bytes it may carry (the job's declared maximum). */
export const passPublicReadAdmit = z.object({ maxBytes: z.number().int().positive() }).strict();
export type PassPublicReadAdmit = z.infer<typeof passPublicReadAdmit>;

/**
 * An admitted hop's hold on the budget, as `admit` answered it, and the bytes the hop carried. The
 * hold is a one-shot id the budget stored with what it reserved: a settle gives back at most that,
 * once, and an id it never handed out gives back nothing. The caller never says what was reserved.
 */
export const passPublicReadSettle = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    hold: z.string().min(1).max(64),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
export type PassPublicReadSettle = z.infer<typeof passPublicReadSettle>;

/**
 * What `admit` answers. Admitted: the UTC day it was counted on, the bytes it reserved, which is also
 * where the box cuts the read off, and the hold it is settled by. Refused: `429` past the day's budget, with the seconds until
 * it opens again; `503` when no budget could count it; `400` for a call the entrypoint cannot read.
 */
export type PassPublicReadAdmission =
  | { readonly ok: true; readonly day: string; readonly reserved: number; readonly hold: string }
  | { readonly ok: false; readonly status: 400 | 429 | 503; readonly detail: string; readonly retryAfter?: number };
