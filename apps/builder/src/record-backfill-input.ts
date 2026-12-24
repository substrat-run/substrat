/**
 * What the builder's `/internal/record-backfill` takes (#4379, record-retention.ts), apart from the
 * worker so a node test can parse with it.
 */
import { z } from 'zod';
import { BACKFILL_PAGE_MAX, BACKFILL_SCOPES_MAX } from './record-retention.js';

const id = z.string().min(1).max(64);

export const recordBackfillPage = z.object({
	after: id.optional(),
	limit: z.coerce.number().int().min(1).max(BACKFILL_PAGE_MAX).optional(),
}).strict();

/** Staff dropping one project's removal mark (`/internal/record-backfill/keep`). */
export const recordBackfillKeep = z.object({ projectId: id }).strict();

export const recordBackfillBody = z.object({
	/** Anything but an explicit `false` is a dry run. */
	dryRun: z.boolean().default(true),
	projects: z.array(z.object({
		projectId: id,
		tenantId: id,
		/** Null when the control plane could not say: the project is then not judged. */
		scopeIds: z.array(id).max(BACKFILL_SCOPES_MAX + 1).nullable(),
	}).strict()).max(BACKFILL_PAGE_MAX),
}).strict();

/** What a refused backfill body says: the fields it got wrong, never their values. */
export function recordBackfillRefusal(error: z.ZodError): string {
	return `invalid backfill: ${error.issues.map((i) => i.path.join('.') || 'body').join(', ')}`;
}
