import { z } from 'zod';
import { instant, scopeId, tenantId } from './ids.js';

/**
 * A connector sweep or a declared schedule with no success for this long, while it was attempted,
 * is failing and somebody is told.
 */
export const FAILING_SYNC_AFTER_HOURS = 24;

/**
 * One sync that keeps failing: a connection's sweep, or one scope's run of one schedule. Derived at
 * read time from the sweep record, so it is gone on the first success and nothing stores it.
 * The record is retention-bounded: a null `lastSuccessAt` means none is on record, and `since` is
 * then the oldest failure still kept, so the sync may have been failing for longer.
 */
export const failingSync = z.object({
  kind: z.enum(['connector', 'schedule']),
  /** The sweep record's unit: a connection id, or `<scopeId>:<operation>`. */
  unit: z.string().min(1),
  tenantId,
  vertical: z.string().nullable(),
  /** The schedule's scope, or the scope that owns the connection. Null for a connection the tenant shares. */
  scopeId: scopeId.nullable(),
  connectionId: z.string().nullable(),
  provider: z.string().nullable(),
  operation: z.string().nullable(),
  /** The first attempt on record that failed with no success after it. */
  since: instant,
  attempts: z.number().int().positive(),
  lastAttemptAt: instant,
  lastSuccessAt: instant.nullable(),
  /** What the last failed attempt recorded, in the sweep record's own words. */
  reason: z.string().nullable(),
});
export type FailingSync = z.infer<typeof failingSync>;

export const failingSyncReport = z.object({
  entries: z.array(failingSync),
  /** True when a read cap was reached, so a failing sync may be missing from `entries`. */
  truncated: z.boolean(),
});
export type FailingSyncReport = z.infer<typeof failingSyncReport>;
