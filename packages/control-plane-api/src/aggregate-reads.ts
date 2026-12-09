/**
 * The aggregate reads, computed ONCE from cubes (#1877) — the request histogram, the
 * facet counts, the log patterns and the Lines counts (#2762), whatever source produced the cubes.
 *
 * Pure, so the semantics the routes promise are held here and nowhere else, and the
 * contract suite can drive them over any `AggregateSource`:
 *
 * - **the tenant, and the scope when one is named, are applied first** — a cube carries
 *   every tenant of its service, and no other tenant's row may reach an answer;
 * - a facet is counted with every OTHER filter applied and its own left out;
 * - a line with no `level` is `unrecorded`, counted and never dropped;
 * - a pattern's share is of every matching `ctx.log` line, not only the listed ones;
 * - `estimated` is carried through from any sampled part of a cube.
 */
import { splitEntityTypes } from '@substrat-run/contracts';
import { grainFor, type AggregateSource, type Cube, type CubeQuery, type EgressCubeRow, type PatternCubeRow, type RequestCubeRow } from './aggregate-source.js';
import {
  PUBLIC_READ_ROWS_MAX,
  type PublicReadRow,
  LINE_FACET_KEYS,
  type LineFacetKey,
  type LineFacets,
  type LineVolume,
  type LineVolumeBucket,
  type TenantLineScope,
  LOG_PATTERN_TOP,
  REQUEST_FACET_KEYS,
  facetTop,
  type LogPattern,
  type LogPatternLevel,
  type LogPatterns,
  type RequestFacetKey,
  type RequestFacetValue,
  type RequestFacets,
  type RequestVolume,
  type RequestVolumeBucket,
  type RequestWhere,
  type ObservabilityReader,
  invocationKindOf,
} from './observability.js';

/** Who and what a read is about — the tenant is the narrowing, never widened. */
export interface AggregateScope {
  tenantId: string;
  scopeId?: string | undefined;
  where?: RequestWhere | undefined;
}

/** The caller's rows: its tenant, and its scope when it named one. Applied before anything else. */
function own<R extends { tenantId: string; scopeId: string | null }>(rows: readonly R[], scope: AggregateScope): R[] {
  return rows.filter((r) => r.tenantId === scope.tenantId && (!scope.scopeId || r.scopeId === scope.scopeId));
}

/**
 * A request row's values for a facet, as a filter compares them (status as text). One value
 * or none for every key but the two sets: `entity`, whose row stands for each type the request
 * touched, and `state`, for each state it moved one to.
 */
function facetValues(r: RequestCubeRow, key: RequestFacetKey): string[] {
  // #1901: a row with no kind is a request's.
  if (key === 'kind') return [invocationKindOf(r.kind)];
  if (key === 'entity' || key === 'state') return splitEntityTypes(r[key]);
  const v = r[key];
  return v === null || v === undefined || v === '' ? [] : [String(v)];
}

/** How a facet set reads a row: its keys, and a row's values under one. */
interface FacetReading<R, K extends string> {
  keys: readonly K[];
  values(r: R, key: K): string[];
}

const requestReading: FacetReading<RequestCubeRow, RequestFacetKey> = { keys: REQUEST_FACET_KEYS, values: facetValues };

/** Does a row pass every facet filter — except `omit`'s, when counting that facet? */
function passesOn<R, K extends string>(
  reading: FacetReading<R, K>,
  r: R,
  where: Partial<Record<K, readonly string[]>> | undefined,
  omit?: K,
): boolean {
  for (const key of reading.keys) {
    if (key === omit) continue;
    const values = where?.[key];
    if (!values || values.length === 0) continue;
    if (!reading.values(r, key).some((v) => values.includes(v))) return false;
  }
  return true;
}

const passes = (r: RequestCubeRow, where: RequestWhere | undefined): boolean => passesOn(requestReading, r, where);

/**
 * Facet counts: the total matching every filter, and each asked facet's top values with
 * every OTHER filter applied and its own left out.
 */
function countFacets<R extends { count: number }, K extends string>(
  reading: FacetReading<R, K>,
  rows: readonly R[],
  where: Partial<Record<K, readonly string[]>> | undefined,
  asked: readonly K[],
): { total: number; facets: Record<K, RequestFacetValue[]> } {
  const total = rows.filter((r) => passesOn(reading, r, where)).reduce((n, r) => n + r.count, 0);
  const facets = Object.fromEntries(reading.keys.map((k) => [k, [] as RequestFacetValue[]])) as Record<K, RequestFacetValue[]>;
  for (const key of asked) {
    const counts = new Map<string, number>();
    for (const r of rows) {
      if (!passesOn(reading, r, where, key)) continue;
      // A line with no value for this key is not a value anybody can filter on; the total
      // above still counts it. A request touching two entity types counts under both, so the
      // `entity` counts may sum past the total (#2762).
      for (const v of reading.values(r, key)) counts.set(v, (counts.get(v) ?? 0) + r.count);
    }
    facets[key] = [...counts.entries()]
      .map(([v, count]) => ({ value: key === 'status' ? Number(v) : v, count }))
      .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)))
      .slice(0, facetTop(key));
  }
  return { total, facets };
}

/**
 * The width a histogram's bars are drawn at: the asked-for count over the window, never
 * finer than the cube's grain, and a whole number of grains so no grain is split.
 */
export function barWidth(span: number, buckets: number, grainMs: number): number {
  return Math.max(grainMs, Math.ceil(span / Math.max(1, buckets) / grainMs) * grainMs);
}

const levelOf = (v: string | null): keyof Omit<RequestVolumeBucket, 'start'> =>
  v === 'info' || v === 'warn' || v === 'error' ? v : 'unrecorded';

/** The request histogram: per-level counts per bar, bars with no requests left out. */
export function volumeFrom(
  cube: Cube<RequestCubeRow>,
  scope: AggregateScope & { from: number; to: number; buckets: number; grainMs: number },
): RequestVolume {
  const width = barWidth(scope.to - scope.from, scope.buckets, scope.grainMs);
  const bars = new Map<number, RequestVolumeBucket>();
  for (const r of own(cube.rows, scope)) {
    if (!passes(r, scope.where)) continue;
    const start = scope.from + Math.floor((r.bucket - scope.from) / width) * width;
    const bar = bars.get(start) ?? { start: new Date(start).toISOString(), info: 0, warn: 0, error: 0, unrecorded: 0 };
    bar[levelOf(r.level)] += r.count;
    bars.set(start, bar);
  }
  return {
    bucketMs: width,
    buckets: [...bars.entries()].sort(([a], [b]) => a - b).map(([, b]) => b),
    estimated: cube.estimated,
  };
}

/** Facet counts: each facet with every other filter applied and its own left out. */
export function facetsFrom(
  cube: Cube<RequestCubeRow>,
  scope: AggregateScope & { keys?: readonly RequestFacetKey[] | undefined },
): RequestFacets {
  const { total, facets } = countFacets(requestReading, own(cube.rows, scope), scope.where, scope.keys ?? REQUEST_FACET_KEYS);
  return { total, facets, estimated: cube.estimated };
}

/**
 * #2762: one line the Lines counts see — a request's own line or a `ctx.log` line. Both carry
 * their tenant; a vertical's `console.log` does not, and is in no cube.
 */
interface LineRow {
  bucket: number;
  tenantId: string;
  scopeId: string | null;
  level: string | null;
  operation: string | null;
  principalKind: string | null;
  count: number;
}

const lineReading: FacetReading<LineRow, LineFacetKey> = {
  keys: LINE_FACET_KEYS,
  values: (r, key) => (r[key] === null || r[key] === '' ? [] : [r[key]!]),
};

/**
 * #2762: the lines a Lines count reads — every request line and every `ctx.log` line, or, with a
 * template, that pattern's `ctx.log` lines alone (a request line has no template). A request
 * row is ONE line whatever its other dimensions, so its counts carry over as they are.
 */
function linesOf(
  requests: Cube<RequestCubeRow>,
  patterns: Cube<PatternCubeRow>,
  template?: string | undefined,
): Cube<LineRow> {
  const line = (r: RequestCubeRow | PatternCubeRow): LineRow => ({
    bucket: r.bucket,
    tenantId: r.tenantId,
    scopeId: r.scopeId,
    level: r.level,
    operation: r.operation,
    principalKind: r.principalKind,
    count: r.count,
  });
  const logged = patterns.rows.filter((r) => template === undefined || r.template === template).map(line);
  return {
    rows: template === undefined ? [...requests.rows.map(line), ...logged] : logged,
    estimated: patterns.estimated || (template === undefined && requests.estimated),
  };
}

const lineLevelOf = (v: string | null): keyof Omit<LineVolumeBucket, 'start'> =>
  v === 'debug' || v === 'info' || v === 'warn' || v === 'error' ? v : 'unrecorded';

/** #2762: the Lines histogram — per-level counts per bar, as `volumeFrom` is for requests. */
export function lineVolumeFrom(
  cube: Cube<LineRow>,
  scope: TenantLineScope & { buckets: number; grainMs: number },
): LineVolume {
  const width = barWidth(scope.to - scope.from, scope.buckets, scope.grainMs);
  const bars = new Map<number, LineVolumeBucket>();
  for (const r of own(cube.rows, scope)) {
    if (!passesOn(lineReading, r, scope.where)) continue;
    const start = scope.from + Math.floor((r.bucket - scope.from) / width) * width;
    const bar = bars.get(start) ?? { start: new Date(start).toISOString(), debug: 0, info: 0, warn: 0, error: 0, unrecorded: 0 };
    bar[lineLevelOf(r.level)] += r.count;
    bars.set(start, bar);
  }
  return {
    bucketMs: width,
    buckets: [...bars.entries()].sort(([a], [b]) => a - b).map(([, b]) => b),
    estimated: cube.estimated,
  };
}

/** #2762: the Lines facet counts, as `facetsFrom` is for requests. */
export function lineFacetsFrom(cube: Cube<LineRow>, scope: TenantLineScope): LineFacets {
  const { total, facets } = countFacets(lineReading, own(cube.rows, scope), scope.where, LINE_FACET_KEYS);
  return { total, facets, estimated: cube.estimated };
}

const patternLevel = (v: string | null): LogPatternLevel =>
  v === 'debug' || v === 'warn' || v === 'error' ? v : 'info';

/** `ctx.log` lines grouped by template: count, share, level split, and a small histogram. */
export function patternsFrom(
  cube: Cube<PatternCubeRow>,
  scope: {
    tenantId: string;
    scopeId?: string | undefined;
    from: number;
    to: number;
    buckets: number;
    grainMs: number;
    level?: readonly string[] | undefined;
    operation?: readonly string[] | undefined;
  },
): LogPatterns {
  const width = barWidth(scope.to - scope.from, scope.buckets, scope.grainMs);
  const rows = own(cube.rows, scope).filter(
    (r) =>
      (!scope.level?.length || scope.level.includes(patternLevel(r.level))) &&
      (!scope.operation?.length || (r.operation !== null && scope.operation.includes(r.operation))),
  );
  const total = rows.reduce((n, r) => n + r.count, 0);
  const byTemplate = new Map<string, { levels: Record<LogPatternLevel, number>; bars: Map<number, number> }>();
  for (const r of rows) {
    if (r.template === '') continue;
    let e = byTemplate.get(r.template);
    if (!e) {
      e = { levels: { debug: 0, info: 0, warn: 0, error: 0 }, bars: new Map() };
      byTemplate.set(r.template, e);
    }
    e.levels[patternLevel(r.level)] += r.count;
    const start = scope.from + Math.floor((r.bucket - scope.from) / width) * width;
    e.bars.set(start, (e.bars.get(start) ?? 0) + r.count);
  }
  const patterns: LogPattern[] = [...byTemplate.entries()]
    .map(([template, e]) => {
      const count = e.levels.debug + e.levels.info + e.levels.warn + e.levels.error;
      const dominant = (['error', 'warn', 'info', 'debug'] as const).reduce((best, l) =>
        e.levels[l] > e.levels[best] ? l : best,
      );
      return {
        template,
        count,
        share: total > 0 ? count / total : 0,
        levels: e.levels,
        dominant,
        buckets: [...e.bars.entries()].sort(([a], [b]) => a - b).map(([t, n]) => ({ start: new Date(t).toISOString(), count: n })),
      };
    })
    .sort((a, b) => b.count - a.count || a.template.localeCompare(b.template));
  return {
    total,
    bucketMs: width,
    patterns: patterns.slice(0, LOG_PATTERN_TOP),
    truncated: patterns.length > LOG_PATTERN_TOP,
    estimated: cube.estimated,
  };
}

/** Cubes for several services, as one — a tenant's app can be served by more than one. */
export function mergeCubes<R>(cubes: readonly Cube<R>[]): Cube<R> {
  return { rows: cubes.flatMap((c) => c.rows), estimated: cubes.some((c) => c.estimated) };
}

/** The window aligned outward to whole grains, so no grain is half in and half out. */
export function alignWindow(from: number, to: number, grainMs: number): { from: number; to: number } {
  return { from: Math.floor(from / grainMs) * grainMs, to: Math.ceil(to / grainMs) * grainMs };
}

/**
 * The scripts an aggregate read counts over — REQUIRED. A cube is counted per script family,
 * so there is no tenant-only fallback, and answering an absent list with empty counts would
 * read as "no traffic". The routes always resolve it; this refuses a caller that did not.
 */
function scriptsOf(services: readonly string[] | undefined): readonly string[] {
  if (services === undefined) {
    throw new Error("aggregate log reads need the app's script families (`services`) — a cube is counted per family");
  }
  return services;
}

/**
 * The three aggregate reads of `ObservabilityReader`, over any source (#1877). An adapter
 * binds its reads to this rather than computing them itself, so every source — the
 * telemetry query, a cache of it, a future store — answers with the same semantics, and
 * the contract suite holds one implementation to them.
 *
 * The histogram and the facet panel ask for the same cube (same window, same grain), so a
 * cached source answers a page's two reads from one block of counts.
 */
export function aggregateReads(
  source: AggregateSource,
): Required<
  Pick<ObservabilityReader, 'tenantRequestVolume' | 'tenantRequestFacets' | 'tenantLogPatterns' | 'tenantLogVolume' | 'tenantLogFacets'>
> {
  /** Every service's cube over the window, cut at the window's grain. */
  type Span = { tenantId: string; services?: readonly string[] | undefined; from: number; to: number };
  const read = async <Row>(input: Span, count: (q: CubeQuery) => Promise<Cube<Row>>) => {
    const grainMs = grainFor(input.to - input.from);
    const window = alignWindow(input.from, input.to, grainMs);
    const cube = mergeCubes(await Promise.all(scriptsOf(input.services).map((service) => count({ service, ...window, grainMs }))));
    return { grainMs, window, cube };
  };
  const requestCube = (input: Span) => read(input, (q) => source.requests({ ...q, tenantId: input.tenantId }));
  const patternCube = (input: Span) => read(input, (q) => source.patterns(q));
  // #2762: a template names `ctx.log` lines alone, so the request cube is not asked for.
  const lineCube = async (input: TenantLineScope) => {
    const [requests, patterns] = await Promise.all([
      input.template === undefined ? requestCube(input).then((r) => r.cube) : { rows: [], estimated: false },
      patternCube(input),
    ]);
    return { ...patterns, cube: linesOf(requests, patterns.cube, input.template) };
  };
  return {
    async tenantRequestVolume(input) {
      const { grainMs, window, cube } = await requestCube(input);
      return volumeFrom(cube, { ...input, ...window, buckets: input.buckets, grainMs });
    },
    async tenantRequestFacets(input) {
      const { cube } = await requestCube(input);
      return facetsFrom(cube, input);
    },
    async tenantLogPatterns(input) {
      const { grainMs, window, cube } = await patternCube(input);
      return patternsFrom(cube, { ...input, ...window, grainMs });
    },
    async tenantLogVolume(input) {
      const { grainMs, window, cube } = await lineCube(input);
      return lineVolumeFrom(cube, { ...input, ...window, grainMs });
    },
    async tenantLogFacets(input) {
      const { cube } = await lineCube(input);
      return lineFacetsFrom(cube, input);
    },
  };
}

/** An app as the public-read view names it, and the script family its container's lines are in. */
export interface PublicReadApp {
  /** The app's slug, the name the egress meter's rows carry. */
  app: string;
  /** Its script family, the service its pass box writes `egress` lines from. */
  service: string;
}

/**
 * D-86: one tenant's container reads, per app and host, from the egress cube: the `egress` lines
 * its apps' pass boxes wrote. A `public-read` or `capped` line is a read that left, with the bytes
 * it carried; `refused`, `unbudgeted` and `failed` lines are not reads. A `budget` line is a read
 * refused for its `(tenant, app)`'s daily budget (D-86, owner decision 2026-12-09), counted as
 * `overBudget` as the worker's meter counts its own. The cube carries every tenant the script served, so the tenant is applied
 * before anything is counted. A source with no egress cube answers no rows.
 */
export async function containerPublicReads(
  source: AggregateSource,
  input: { tenantId: string; apps: readonly PublicReadApp[]; from: number; to: number },
  /**
   * Where a part of the window narrower than one grain is counted over its exact bounds: the
   * uncached source. The window's whole grains come from `source`'s cube; a grain the window only
   * partly covers would bring in reads from outside it, which the egress meter's rows never do.
   */
  exact: AggregateSource = source,
): Promise<PublicReadRow[]> {
  const egress = source.egress?.bind(source);
  const edge = exact.egress?.bind(exact);
  if (!egress || !edge) return [];
  const grainMs = grainFor(input.to - input.from);
  const lo = Math.ceil(input.from / grainMs) * grainMs;
  const hi = Math.floor(input.to / grainMs) * grainMs;
  // A span at most one grain wide is counted as one bucket over its own bounds, never cached.
  const exactly = (service: string, from: number, to: number) =>
    edge({ service, from, to, grainMs: to - from, tenantId: input.tenantId });
  const countService = async (service: string): Promise<Cube<EgressCubeRow>> => {
    if (lo >= hi) return exactly(service, input.from, input.to);
    const parts = await Promise.all([
      egress({ service, from: lo, to: hi, grainMs, tenantId: input.tenantId }),
      ...(input.from < lo ? [exactly(service, input.from, lo)] : []),
      ...(hi < input.to ? [exactly(service, hi, input.to)] : []),
    ]);
    return mergeCubes(parts);
  };
  const byService = new Map(input.apps.map((a) => [a.service, a.app]));
  const cubes = await Promise.all([...byService].map(async ([service, app]) => ({ app, cube: await countService(service) })));
  const rows = new Map<string, PublicReadRow>();
  for (const { app, cube } of cubes) {
    for (const r of cube.rows) {
      if (r.tenantId !== input.tenantId || (r.verdict !== 'public-read' && r.verdict !== 'capped' && r.verdict !== 'budget')) continue;
      const key = JSON.stringify([app, r.host]);
      const row = rows.get(key) ?? { app, host: r.host, reads: 0, bytes: 0, capped: 0, overBudget: 0 };
      rows.set(key, row);
      if (r.verdict === 'budget') {
        row.overBudget += r.count;
        continue;
      }
      row.reads += r.count;
      row.bytes += r.bytes;
      if (r.verdict === 'capped') row.capped += r.count;
    }
  }
  return [...rows.values()].map((r) => ({
    ...r,
    reads: Math.round(r.reads),
    bytes: Math.round(r.bytes),
    capped: Math.round(r.capped),
    overBudget: Math.round(r.overBudget),
  }));
}

/** Two sets of public-read rows as one, summed per (app, host), busiest first and bounded. */
export function mergePublicReads(a: readonly PublicReadRow[], b: readonly PublicReadRow[]): PublicReadRow[] {
  const rows = new Map<string, PublicReadRow>();
  for (const r of [...a, ...b]) {
    const key = JSON.stringify([r.app, r.host]);
    const was = rows.get(key);
    rows.set(
      key,
      was
        ? { ...was, reads: was.reads + r.reads, bytes: was.bytes + r.bytes, capped: was.capped + r.capped, overBudget: was.overBudget + r.overBudget }
        : { ...r },
    );
  }
  // The meter's own ranking, so the rows it kept are the ones this keeps: reads, then budget
  // refusals, then the pair itself for a stable order.
  const byName = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return [...rows.values()]
    .sort((x, y) => y.reads - x.reads || y.overBudget - x.overBudget || byName(x.app, y.app) || byName(x.host, y.host))
    .slice(0, PUBLIC_READ_ROWS_MAX);
}
