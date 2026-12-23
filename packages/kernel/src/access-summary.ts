import type { PlatformActorId, ScopeId, TenantId } from '@substrat-run/contracts';

declare const console: { error(...args: unknown[]): void };

/**
 * K-73 (amends K-24; #3326): the platform's own bookkeeping reads, recorded as ONE access-log row
 * per pass instead of one per read.
 *
 * The scheduled pass reads the directory through the audited `HostAdmin` seam as its sweep actor,
 * about 720 times a pass on the hosted fleet (#3326): scope records, tenants, undrained events,
 * versions. K-24 recorded each of them, so the access log was ~95% the platform talking to itself,
 * at ~7 directory row writes per row. A host that is summarizing an actor folds that actor's reads
 * into this instead, and writes one row when the summary is flushed: which methods were read how
 * often, how many distinct tenants and scopes they named, the total result count, and the window.
 * That a piece of code read tenant records stays on the record; the per-read detail does not.
 *
 * Only the actor a summary was opened for is folded in. A person's read in the same isolate, or a
 * delegated one, is recorded exactly as before. Opening nests (`depth`): the hosted scheduled
 * handler opens one around the whole pass and `runPlatformSweep` opens one around itself, and the
 * row is written when the outermost closes.
 */
export const ACCESS_SUMMARY_METHOD = 'summarizedReads';

/** The params column's cap for a summary row: one row a pass, so wider than a read's 500. */
const SUMMARY_PARAMS_MAX = 4_000;

/**
 * How far an open summary may run ahead of its kept copy: this many reads, or this long at a read.
 * What a pass that dies loses from its record is at most this, and never that the pass read.
 */
export const ACCESS_SUMMARY_KEEP_READS = 100;
export const ACCESS_SUMMARY_KEEP_MS = 5_000;

/** An open summary as its keeper holds it: what its row would say if the pass ended here. */
export interface KeptAccessSummary {
  id: string;
  actor: PlatformActorId;
  since: string;
  params: string;
  resultCount: number;
}

/**
 * Where an open summary is kept outside the process that runs the pass. The summary lives in memory
 * until its row is written, so a pass whose process is killed would leave no trace of what it read.
 * With a keeper, the next pass finds the copy and writes the row for it, marked `unfinished`.
 */
export interface AccessSummaryKeeper {
  keep(summary: KeptAccessSummary): Promise<void>;
  /** The row is written: forget the copy. */
  drop(id: string): Promise<void>;
  /** Copies whose pass can no longer be running. Never one that may still write its own row. */
  unfinished(): Promise<KeptAccessSummary[]>;
}

/**
 * Where a host keeps the summary it has open. One per host by default. A pass that builds several
 * hosts gives each the same slot (`CloudflareScopeHostOptions.accessSummary`), so every read the
 * pass makes as its actor lands in the pass's one row, whichever host made it.
 */
export class AccessSummarySlot {
  current: AccessSummary | null = null;
  private keeping: Promise<void> | null = null;

  constructor(readonly keeper?: AccessSummaryKeeper) {}

  /** The open summary a read by `actor` belongs to. A read made for a person is never the pass's own. */
  for(actor: PlatformActorId, onBehalfOf: unknown): AccessSummary | null {
    return onBehalfOf === null && this.current?.actor === actor ? this.current : null;
  }

  /**
   * Bring the kept copy up to date when it is behind by more than the bounds above. One write at a
   * time. A write that fails is said and not thrown: the reads are still in the open summary.
   */
  async keep(now: number, force = false): Promise<void> {
    const open = this.current;
    if (!this.keeper || !open || this.keeping || !(force || open.keepDue(now))) return;
    open.kept(now);
    this.keeping = this.keeper
      .keep({ id: open.id, actor: open.actor, since: open.since, params: open.params(new Date(now).toISOString(), true), resultCount: open.result().resultCount })
      .catch((err: unknown) => console.error('access summary: the copy was not kept', err))
      .finally(() => {
        this.keeping = null;
      });
    await this.keeping;
  }

  /** Forget the copy, after any write of it still under way, which would otherwise bring it back. */
  async drop(id: string): Promise<void> {
    await this.keeping;
    await this.keeper?.drop(id).catch((err: unknown) => console.error('access summary: the copy was not dropped', err));
  }
}

/** What a flush wrote, for the caller's own log line. */
export interface AccessSummaryResult {
  reads: number;
  methods: number;
  tenants: number;
  scopes: number;
  resultCount: number;
}

export class AccessSummary {
  depth = 1;
  private readonly reads = new Map<string, number>();
  private readonly tenants = new Set<string>();
  private readonly scopes = new Set<string>();
  private results = 0;
  private unkept = 0;
  private keptAt = 0;

  constructor(
    readonly actor: PlatformActorId,
    readonly since: string,
    /** Names the kept copy; a summary with no keeper needs none. */
    readonly id: string = '',
  ) {}

  add(method: string, target: { tenantId?: TenantId | null; scopeId?: ScopeId | null }, resultCount: number): void {
    this.reads.set(method, (this.reads.get(method) ?? 0) + 1);
    if (target.tenantId) this.tenants.add(target.tenantId);
    if (target.scopeId) this.scopes.add(target.scopeId);
    this.results += Number.isFinite(resultCount) ? resultCount : 0;
    this.unkept += 1;
  }

  keepDue(now: number): boolean {
    return this.unkept >= ACCESS_SUMMARY_KEEP_READS || (this.unkept > 0 && now - this.keptAt >= ACCESS_SUMMARY_KEEP_MS);
  }

  kept(now: number): void {
    this.unkept = 0;
    this.keptAt = now;
  }

  get empty(): boolean {
    return this.reads.size === 0;
  }

  result(): AccessSummaryResult {
    let reads = 0;
    for (const n of this.reads.values()) reads += n;
    return { reads, methods: this.reads.size, tenants: this.tenants.size, scopes: this.scopes.size, resultCount: this.results };
  }

  /**
   * The row's params: the window, counts per method (most read first), and the distinct tenants
   * and scopes. Methods that would not fit the cap are counted in `otherMethods` rather than cut
   * mid-JSON, so the column always parses. `unfinished` marks the row of a pass that died: `until`
   * is then the last instant its reads were kept, and the counts are at least what it read.
   */
  params(until: string, unfinished = false): string {
    const sorted = [...this.reads.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const base = { since: this.since, until, tenants: this.tenants.size, scopes: this.scopes.size, ...(unfinished ? { unfinished } : {}) };
    const reads: Record<string, number> = {};
    let other = 0;
    for (const [method, n] of sorted) {
      reads[method] = n;
      if (JSON.stringify({ ...base, reads }).length > SUMMARY_PARAMS_MAX - 40) {
        delete reads[method];
        other += n;
      }
    }
    return JSON.stringify({ ...base, reads, ...(other > 0 ? { otherMethods: other } : {}) });
  }
}

/**
 * Open (or nest) a summary for `actor` on a host's slot. A host summarizes one actor at a time: a
 * second actor is refused rather than folded in, so nobody's reads land under another's name.
 */
export function openAccessSummary(current: AccessSummary | null, actor: PlatformActorId, now: string, id?: string): AccessSummary {
  if (current === null) return new AccessSummary(actor, now, id);
  if (current.actor !== actor) {
    throw new Error(`access summary: already summarizing ${current.actor}; refusing to fold ${actor}'s reads into it`);
  }
  current.depth += 1;
  return current;
}
