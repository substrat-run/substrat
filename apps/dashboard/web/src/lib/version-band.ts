import type { LiveSpan } from './log-links';

/**
 * The band over a traffic chart: one box per stretch a version was live, placed on the
 * chart's own clock. Versions too close together to read share a box. Pure, so the
 * grouping is tested without a DOM.
 */
export interface BandBox {
  /** The period the box stands for: its first version's start to its last one's end. */
  from: string;
  to: string;
  spans: LiveSpan[];
  /** Where it is drawn, as fractions of the window. A box narrower than the minimum is
   *  widened into its neighbours, so `from`/`to` are the facts and these the drawing. */
  left: number;
  width: number;
}

type Window = { from: string; to: string };

/**
 * `minShare` is the narrowest box that can be read and pressed, as a fraction of the
 * window. A version that holds that much stands alone. Narrower ones collect until
 * together they are twice it, so a long run of quick releases becomes several boxes
 * spread over time rather than one that says nothing about when.
 */
export function bandBoxes(spans: LiveSpan[], window: Window, minShare: number): BandBox[] {
  const start = Date.parse(window.from);
  const length = Date.parse(window.to) - start;
  if (!(length > 0)) return [];
  const at = (iso: string) => (Date.parse(iso) - start) / length;
  const share = (group: LiveSpan[]) => at(group[group.length - 1]!.to) - at(group[0]!.from);

  const groups: LiveSpan[][] = [];
  let pending: LiveSpan[] = [];
  const flush = () => {
    if (pending.length === 0) return;
    const before = groups[groups.length - 1];
    // A leftover too small for a box of its own joins the group before it.
    if (share(pending) < minShare && before && before.length > 1) before.push(...pending);
    else groups.push(pending);
    pending = [];
  };
  for (const span of spans) {
    if (share([span]) >= minShare) {
      flush();
      groups.push([span]);
      continue;
    }
    pending.push(span);
    if (share(pending) >= 2 * minShare) flush();
  }
  flush();

  const min = Math.min(minShare, 1 / Math.max(1, groups.length));
  const edges = groups.map((g) => ({ a: at(g[0]!.from), b: at(g[g.length - 1]!.to) }));
  // Left to right: nobody starts before its neighbour ends, or is narrower than the minimum.
  let end = 0;
  for (const e of edges) {
    e.a = Math.max(e.a, end);
    e.b = Math.max(e.b, e.a + min);
    end = e.b;
  }
  // And back, for whatever that pushed past the right edge.
  let next = 1;
  for (let i = edges.length - 1; i >= 0; i -= 1) {
    const e = edges[i]!;
    e.b = Math.min(e.b, next);
    e.a = Math.max(0, Math.min(e.a, e.b - min));
    next = e.a;
  }
  return groups.map((g, i) => ({
    from: g[0]!.from,
    to: g[g.length - 1]!.to,
    spans: g,
    left: edges[i]!.a,
    width: edges[i]!.b - edges[i]!.a,
  }));
}

/** The box whose period holds `instant`, or -1. The window's last instant is the last box's. */
export function boxAt(boxes: BandBox[], instant: string | null): number {
  if (instant === null) return -1;
  const t = Date.parse(instant);
  return boxes.findIndex(
    (b, i) => t >= Date.parse(b.from) && (t < Date.parse(b.to) || (i === boxes.length - 1 && t === Date.parse(b.to))),
  );
}

/** How many of `instants` fall in each bucket — the small bars under the band. */
export function countPerBucket(instants: string[], buckets: Array<{ start: string }>, bucketMinutes: number): number[] {
  const times = instants.map((i) => Date.parse(i));
  return buckets.map((b) => {
    const a = Date.parse(b.start);
    const z = a + bucketMinutes * 60_000;
    return times.filter((t) => t >= a && t < z).length;
  });
}

/** True when `iso` is inside [from, to). */
export const within = (iso: string, period: Window): boolean => {
  const t = Date.parse(iso);
  return t >= Date.parse(period.from) && t < Date.parse(period.to);
};

/** The buckets a period touches, and the requests in them. A bucket is not split, so the
 *  count is named together with the bars it was taken from. */
export function requestsTouched(
  buckets: Array<{ start: string; requests: number }>,
  bucketMinutes: number,
  period: Window,
  window: Window,
): { requests: number; from: string; to: string } | null {
  const width = bucketMinutes * 60_000;
  const touched = buckets.filter((b) => {
    const a = Date.parse(b.start);
    return a < Date.parse(period.to) && a + width > Date.parse(period.from);
  });
  const first = touched[0];
  const last = touched[touched.length - 1];
  if (!first || !last) return null;
  return {
    requests: touched.reduce((n, b) => n + b.requests, 0),
    from: new Date(Math.max(Date.parse(first.start), Date.parse(window.from))).toISOString(),
    to: new Date(Math.min(Date.parse(last.start) + width, Date.parse(window.to))).toISOString(),
  };
}
