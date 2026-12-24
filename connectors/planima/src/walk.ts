import { z } from 'zod';

/**
 * How far a plan's read has come, for a plan that does not fit one pass.
 *
 * A plan costs at least `1 + 3 × facilities` requests at ten per ten seconds, so past some two hundred
 * facilities it cannot be read within the ten minutes the platform gives one connection in one pass.
 * A pass therefore stops before that limit and leaves this row, and the next one goes on from it.
 *
 * The row holds a FINGERPRINT of each facility read, never its rows: a plan is megabytes, and a call
 * carries at most 512 KB of state. So a plan that takes several passes is read twice. The first read
 * fingerprints every facility, which gives the content hash and the page count that ride on page 0.
 * The second lands, over the facilities the first read and in as many pages as it announced. What is
 * landed under one `syncId` is therefore every facility of one plan, each whole, however many passes it
 * took, and `final` is sent only once every one of them has landed: a half-read plan never reads as
 * "the rest was deleted". A facility edited while the plan lands lands as it is then, and the cursor
 * records that, so an edit neither starts the landing over nor is missed by the next sync: a plan
 * edited more often than it can be landed still lands.
 */

/** The connector-state key prefix the progress rows live under. Outside the bindings' own. */
export const WALK_PREFIX = 'planima:walk:';
export const walkKey = (scopeId: string): string => `${WALK_PREFIX}${scopeId}`;

/** One facility as read: the hash of everything of it that lands, its pages, and its actions. */
export type FacilityRead = readonly [hash: string, pages: number, actions: number];

const planimaWalk = z.object({
  /** What the plan was read through. A row read through anything else says nothing about this binding. */
  boundAt: z.string(),
  window: z.object({ fromYear: z.number().int(), toYear: z.number().int() }),
  currency: z.string(),
  organizationId: z.number().int().nullable(),
  /** When a pass last worked on it: the binding that waited longest goes first. */
  at: z.string(),
  /** How many facilities the token saw, for a person reading the progress. */
  facilities: z.number().int().nonnegative(),
  read: z.record(z.string(), z.tuple([z.string().min(1), z.number().int().positive(), z.number().int().nonnegative()])),
  /**
   * Set once every facility was read: the sync being landed, and the next facility, in id order. While
   * set, the keys of `read` are the facilities that sync lands, and an entry is what landed of it.
   */
  landing: z
    .object({
      syncId: z.string().min(1),
      next: z.number().int().nonnegative(),
      /**
       * How many facilities, in order, an answer of this landing has carried, landed or not. Those
       * past `next` may be held by the consumer already, so they are sent again only as their `read`
       * entry says. Absent for a landing under a content hash, which is held to its fingerprints
       * whole (and for a row the version before this one wrote).
       */
      sent: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type PlanimaWalk = z.infer<typeof planimaWalk>;

/** The progress a row holds, or `null` when it holds none (no row, a finished walk's, a tombstone). */
export function walkIn(row: unknown): PlanimaWalk | null {
  const parsed = planimaWalk.safeParse(row);
  return parsed.success ? parsed.data : null;
}

/** When a pass last worked on this binding, or `''` for one whose plan has always fit a pass. */
export function walkedAt(row: unknown): string {
  const at = row !== null && typeof row === 'object' ? (row as { at?: unknown }).at : undefined;
  return typeof at === 'string' ? at : '';
}

/** Thrown between two requests when the pass's share is used up: a stop, never a failure of the provider. */
export class PlanimaPassSpent extends Error {
  override readonly name = 'PlanimaPassSpent';
  constructor() {
    super('the pass ended before the plan was read; the next one goes on from here');
  }
}

/** A stop at a share, this connector's or the platform's own (`SweepBudgetSpent`), rather than a failed read. */
export const isPassSpent = (e: unknown): boolean => e instanceof PlanimaPassSpent || (e instanceof Error && e.name === 'SweepBudgetSpent');
